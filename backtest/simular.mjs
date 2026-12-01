// Simulação "realista" das carteiras do backtest: custos de negociação, IR sobre ganho de capital e frequência de rebalanceamento.
// uso (módulo): simular(ctx, { pesosSeg, freq, custos, ir, capital })  ·  CLI: node backtest/simular.mjs  (roda os cenários padrão)
//
// Premissas (estimativas, para comparação entre cenários; não são orientação tributária):
//  - custos: emolumentos + liquidação B3 ~0,03% por operação + metade do spread estimado por classe; fundos sem custo de negociação
//  - IR: ações/units 15% sobre ganho líquido do mês, ISENTO se as vendas de ações no mês somarem até R$ 20 mil;
//    ETFs 15% (sem isenção); FIIs 20% sobre ganho na venda (rendimentos isentos); prejuízos compensados dentro da mesma categoria
//  - renda fixa (Tesouro e fundos): tabela regressiva no resgate pelo tempo médio de aplicação (22,5% até 6 meses, 20% até 1 ano,
//    17,5% até 2 anos, 15% depois); fundos com come-cotas de 15% no fim de maio e de novembro (abatido no resgate);
//    Tesouro já vem líquido da custódia da B3 (0,20% a.a., motor/tesouro.mjs)
//  - proventos reinvestidos no próprio ativo; JCP com IR retido na fonte de 15% (17,5% desde 2026, LC 224/2025);
//    dividendos isentos (a retenção de 10% acima de R$ 50 mil por mês por empresa, de 2026, não se aplica a estes valores)
import fs from "node:fs";
import { precoEm, retornoTotal, somaProventos } from "../motor/pit.mjs";
import { metricas } from "../motor/metricas.mjs";
import { retornoBdr, rendaBdr } from "./bdr_em.mjs";

const CUSTO = { acoes: 0.0003 + 0.0005, bancos: 0.0003 + 0.0005, small: 0.0003 + 0.0015, fiis: 0.0003 + 0.0010, intl: 0.0003 + 0.0005, bdrs: 0.0003 + 0.0010, fundos: 0 };
// BDR: 15% sobre o ganho, sem a isenção de R$ 20 mil (como ETF); dividendos já líquidos dos 30% retidos nos EUA
const CATEGORIA_IR = { acoes: "acoes", bancos: "acoes", small: "acoes", intl: "etf", bdrs: "etf", fiis: "fii", fundos: "fundo" };
const ALIQ = { acoes: 0.15, etf: 0.15, fii: 0.20, fundo: 0.15 };
export const aliquotaJcp = (dataCom) => (dataCom >= "2026-01-01" ? 0.175 : 0.15);
export const tabelaRegressiva = (meses) => (meses <= 6 ? 0.225 : meses <= 12 ? 0.20 : meses <= 24 ? 0.175 : 0.15);
const diaAntes = (d) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
// IR retido sobre o JCP com data com no período (mesma janela do retorno total), por R$ de preço inicial
export const irJcp = (lista, D, F, p0) => (p0 > 0 ? (lista || []).reduce((s, [d, v, jcp]) => (jcp && d > diaAntes(D) && d <= diaAntes(F) ? s + v * aliquotaJcp(d) : s), 0) / p0 : 0);
// IR de renda fixa no resgate de uma fração: alíquota regressiva sobre o ganho econômico, menos o come-cotas já pago
const irRendaFixa = (p, frac, meses) => Math.max(0, tabelaRegressiva(meses) * frac * (p.valor + p.ccPago - p.base) - frac * p.ccPago);

// pesos de um perfil com BDRs: o exterior é dividido ao meio entre ETFs e BDRs (mesma regra de motor/carteira.mjs)
export const pesosComBdrs = (p, meses) => (p && p.bdrs == null && meses.some((m) => m.cart.segmentos.bdrs) ? { ...p, intl: (p.intl || 0) / 2, bdrs: (p.intl || 0) / 2 } : p);
export function carregarCarteiras(dir = "historico/backtest", arq = "historico/backtest.json") {
  const bt = JSON.parse(fs.readFileSync(arq, "utf8"));
  return bt.meses.map((m) => ({ ...m, cart: JSON.parse(fs.readFileSync(`${dir}/carteira_${m.mes}.json`, "utf8")) }));
}

// aporte: R$ por mês (a partir do 2º mês). modo "rebalancear": na revisão, compra e vende até os pesos-alvo;
// modo "aportes" (estilo AUVP): só vende o que saiu da carteira; o dinheiro novo vai para o que está mais abaixo da meta.
export function simular(ctx, meses, { pesosSeg = null, freq = 1, custos = true, ir = true, capital = 100000, deps, aporte = 0, modo = "rebalancear" } = {}) {
  const { dyFiiNoMes, cotaFundoEm } = deps;
  const ret = (k, id, D, F) => {
    if (k === "fundos") { if (!id.startsWith("TD:") && deps.ultimaCotaFundo && deps.ultimaCotaFundo(ctx, id) < F.slice(0, 8) + "01") return NaN;
      const a = cotaFundoEm(ctx, id, D), b = cotaFundoEm(ctx, id, F); return a > 0 && b > 0 ? b / a - 1 : NaN; }
    const p0 = precoEm(ctx.painel[id], D), p1 = precoEm(ctx.painel[id], F);
    if (k === "fiis") return p0 > 0 && p1 > 0 ? p1 / p0 - 1 + dyFiiNoMes(ctx, id, D.slice(0, 7), p0) : NaN;
    if (k === "bdrs") return retornoBdr(ctx, id, D, F);
    return retornoTotal(p0, p1, ctx.prov[id], D, F);
  };
  // renda do período (proventos que caem no caixa, em fração do valor no início): ações (dividendos e JCP líquido), FIIs (rendimento),
  // BDRs (dividendos líquidos da retenção dos EUA). Fundos, Tesouro e ETFs não distribuem (o rendimento fica na cota).
  const renda = (k, id, D, F) => {
    if (k === "fundos" || k === "intl") return 0;
    const p0 = precoEm(ctx.painel[id], D); if (!(p0 > 0)) return 0;
    if (k === "fiis") return dyFiiNoMes(ctx, id, D.slice(0, 7), p0);
    if (k === "bdrs") return rendaBdr(ctx, id, D, F);
    return somaProventos(ctx.prov[id], diaAntes(D), diaAntes(F)) / p0 - (ir ? irJcp(ctx.prov[id], D, F, p0) : 0);
  };
  let pos = {};                      // id -> {k, valor, base}
  let caixa = capital;
  const prejuizo = { acoes: 0, etf: 0, fii: 0, fundo: 0 };
  const serie = []; let somaValor = 0, custoTot = 0, irTot = 0, giroTot = 0, aportado = capital, alvoPesos = null;
  const valorTotal = () => caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0);
  let iAtual = 0;                    // mês corrente (para o tempo médio de aplicação da renda fixa)
  const comprar = (id, k, v) => { const c = custos ? v * CUSTO[k] : 0, liq = Math.min(v, caixa) - c; if (liq <= 0) return;
    const p = (pos[id] ||= { k, valor: 0, base: 0, t0: iAtual, ccPago: 0, ccTaxado: 0 });
    p.t0 = (p.t0 * p.valor + iAtual * liq) / (p.valor + liq);
    p.valor += liq; p.base += liq + c; caixa -= liq + c; custoTot += c; giroTot += liq; };
  // distribui o caixa pelos ativos que estão abaixo da meta (proporcional ao que falta); sobra vai pelos pesos-alvo
  const alocarPorDeficit = () => {
    if (!alvoPesos || caixa < 1) return;
    const tot = valorTotal(), def = Object.entries(alvoPesos).map(([id, a]) => [id, a.k, Math.max(0, tot * a.w - (pos[id]?.valor ?? 0))]);
    const soma = def.reduce((s, d) => s + d[2], 0), disp = caixa;
    if (soma > 0) for (const [id, k, d] of def) comprar(id, k, d * Math.min(1, disp / soma));
    if (caixa > 1) { const resto = caixa; for (const [id, a] of Object.entries(alvoPesos)) comprar(id, a.k, resto * a.w); }
  };
  for (let i = 0; i < meses.length; i++) {
    const m = meses[i]; iAtual = i;
    if (i > 0 && aporte > 0) { caixa += aporte; aportado += aporte; }
    const vAntes = caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0) || capital;   // valor antes de operar (custos e IR entram no mês)
    // 1) rebalanceia no início do período (D) se for mês de revisão
    // mês sem BDRs na carteira (antes de nov/2020 ou sem BDR elegível): a parte dos BDRs volta para os ETFs, como em motor/carteira.mjs
    const pesoPerfil = (k, seg) => pesosSeg._semEtf ? pesosSeg[k] ?? 0 : k === "intl" && !seg.bdrs?.ativos.length ? (pesosSeg.intl ?? 0) + (pesosSeg.bdrs ?? 0) : pesosSeg[k] ?? 0;
    if (i % freq === 0) {
      const total = caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0);
      const seg = m.cart.segmentos;
      const somaPesos = Object.keys(seg).reduce((s, k) => s + (seg[k].ativos.length ? (pesosSeg ? pesoPerfil(k, seg) : seg[k].peso) : 0), 0) || 1;
      const alvo = {};
      alvoPesos = {};
      for (const [k, s] of Object.entries(seg)) { const ws = (pesosSeg ? pesoPerfil(k, seg) : s.peso) / somaPesos;
        for (const a of s.ativos) { alvo[a.id] = { k, valor: total * ws / s.ativos.length }; alvoPesos[a.id] = { k, w: ws / s.ativos.length }; } }
      const venda = (id, p) => (modo === "aportes" ? (alvo[id] ? 0 : p.valor) : p.valor - (alvo[id]?.valor ?? 0));
      const vendasAcoes = Object.entries(pos).filter(([, p]) => CATEGORIA_IR[p.k] === "acoes").reduce((s, [id, p]) => s + Math.max(0, venda(id, p)), 0);
      const ganhoMes = { acoes: 0, etf: 0, fii: 0, fundo: 0 };
      // vendas (inclusive zerar o que saiu)
      for (const [id, p] of Object.entries(pos)) {
        const v = venda(id, p); if (v <= 1e-9) continue;
        const frac = v / p.valor, baseVend = p.base * frac;
        if (CATEGORIA_IR[p.k] === "fundo") {      // renda fixa: IR retido no resgate, sem compensação entre aplicações
          if (ir) { const t = irRendaFixa(p, frac, i - p.t0); caixa -= t; irTot += t; }
          p.ccPago *= 1 - frac; p.ccTaxado *= 1 - frac;
        } else ganhoMes[CATEGORIA_IR[p.k]] += v - baseVend;
        const c = custos ? v * CUSTO[p.k] : 0;
        caixa += v - c; custoTot += c; giroTot += v;
        p.valor -= v; p.base -= baseVend;
        if (p.valor < 1e-6) delete pos[id];
      }
      // IR do mês por categoria, com compensação de prejuízos e isenção de R$ 20 mil em vendas de ações
      if (ir) for (const cat of Object.keys(ganhoMes)) {
        let g = ganhoMes[cat];
        if (cat === "acoes" && vendasAcoes <= 20000) { if (g < 0) prejuizo[cat] += -g; continue; }   // isenção: vendas de ações até R$ 20 mil no mês
        g -= prejuizo[cat]; prejuizo[cat] = Math.max(0, -g);
        if (g > 0) { const t = g * ALIQ[cat]; caixa -= t; irTot += t; }
      }
      // compras
      if (modo === "aportes") alocarPorDeficit();
      else for (const [id, a] of Object.entries(alvo)) { const v = a.valor - (pos[id]?.valor ?? 0); if (v > 1e-9) comprar(id, a.k, v); }
    } else alocarPorDeficit();        // meses sem revisão: o aporte vai para o que está abaixo da meta (nos dois modos)
    // 2) rende até F
    const v0 = caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0);
    somaValor += v0;
    let rendaMes = 0;
    // ativo sem dado no período (ex.: cotas de fundos ainda não publicadas pela CVM): rende o CDI do mês
    for (const [id, p] of Object.entries(pos)) {
      const r = ret(p.k, id, m.de, m.ate), v0p = p.valor;
      if (Number.isFinite(r)) rendaMes += v0p * renda(p.k, id, m.de, m.ate);
      p.valor *= 1 + (Number.isFinite(r) ? r : m.cdi || 0);
      // JCP: o retorno total usa o valor bruto; o IR retido na fonte sai do valor reinvestido
      if (ir && Number.isFinite(r) && CATEGORIA_IR[p.k] === "acoes") {
        const t = v0p * irJcp(ctx.prov[id], m.de, m.ate, precoEm(ctx.painel[id], m.de)); p.valor -= t; irTot += t; }
    }
    // come-cotas (fundos, não Tesouro): 15% do ganho ainda não tributado, no fim de maio e de novembro
    if (ir && /-(05|11)$/.test(m.mes)) for (const [id, p] of Object.entries(pos)) {
      if (CATEGORIA_IR[p.k] !== "fundo" || id.startsWith("TD:")) continue;
      const g = p.valor + p.ccPago - p.base - p.ccTaxado; if (g <= 0) continue;
      const t = 0.15 * g; p.valor -= t; p.ccPago += t; p.ccTaxado += g; irTot += t;
    }
    caixa *= 1 + (m.cdi || 0);                         // sobra de caixa rende CDI
    const v1 = caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0);
    serie.push({ mes: m.mes, renda: rendaMes, renda_pct: rendaMes / v0, carteira: v1 / vAntes - 1, cdi: m.cdi, ibov_bova11: m.ibov_bova11, ifix_xfix11: m.ifix_xfix11, referencia: m.referencia });
  }
  const final = caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0);
  // valor líquido se resgatasse tudo no fim (IR sobre ganhos não realizados, sem isenção)
  let irLatente = 0;
  if (ir) for (const p of Object.values(pos)) {
    if (CATEGORIA_IR[p.k] === "fundo") { irLatente += irRendaFixa(p, 1, meses.length - p.t0); continue; }
    const g = p.valor - p.base; if (g > 0) irLatente += g * ALIQ[CATEGORIA_IR[p.k]]; }
  return { serie, metricas: metricas(serie), final, final_liquido: final - irLatente, custos: custoTot, ir_pago: irTot, ir_latente: irLatente,
    // giro anual: metade de (compras + vendas) sobre o patrimônio médio, por ano (cada real trocado conta uma vez)
    aportado, giro_anual: giroTot / 2 / (somaValor / meses.length) / (meses.length / 12) };
}

if (process.argv[1]?.endsWith("simular.mjs")) {
  const de = await import("./dados_em.mjs");
  const ctx = await de.contexto();
  const meses = carregarCarteiras();
  const deps = { dyFiiNoMes: de.dyFiiNoMes, cotaFundoEm: de.cotaFundoEm, ultimaCotaFundo: de.ultimaCotaFundo };
  const perfis = fs.existsSync("config/perfis.json") ? JSON.parse(fs.readFileSync("config/perfis.json", "utf8")).perfis : {};
  const cenarios = [
    ["Sem custos e sem IR · mensal (como o backtest)", { custos: false, ir: false, freq: 1 }],
    ["Com custos e IR · rebalanceamento mensal", { freq: 1 }],
    ["Com custos e IR · trimestral", { freq: 3 }],
    ["Com custos e IR · semestral", { freq: 6 }],
    ...Object.entries(perfis).map(([k, p]) => [`Perfil ${p.nome} · trimestral, com custos e IR`, { freq: 3, pesosSeg: pesosComBdrs(p.pesos_segmento, meses) }]),
  ];
  const out = [];
  for (const [nome, op] of cenarios) {
    const r = simular(ctx, meses, { ...op, deps });
    out.push({ nome, ...op, acumulado: r.metricas.carteira.acumulado, volatilidade: r.metricas.carteira.volatilidade, maior_queda: r.metricas.carteira.maior_queda,
      sharpe: r.metricas.carteira.sharpe, custos: r.custos, ir_pago: r.ir_pago, ir_latente: r.ir_latente, giro_anual: r.giro_anual, final: r.final, final_liquido: r.final_liquido, serie: r.serie });
    const p = (x) => ((x * 100).toFixed(1) + "%").padStart(7);
    console.log(`${nome.padEnd(52)} acum ${p(r.metricas.carteira.acumulado)} | líquido de IR latente ${p(r.final_liquido / 100000 - 1)} | custos R$ ${r.custos.toFixed(0).padStart(5)} | IR pago R$ ${r.ir_pago.toFixed(0).padStart(5)} | giro ${(r.giro_anual * 100).toFixed(0)}%/ano`);
  }
  fs.writeFileSync("historico/simulacoes.json", JSON.stringify({ gerado_em: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), capital: 100000, cenarios: out }, null, 1));
}
