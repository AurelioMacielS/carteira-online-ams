// Robustez do sistema (avaliação independente, 01/12/2026). Três testes com regras fixadas antes de rodar:
//  1) carteiras aleatórias: sorteia os ativos de cada segmento entre os MESMOS elegíveis do ranking (mesmos filtros, limites de
//     diversificação, pesos, revisão trimestral e custos). Se a carteira do sistema não ficar bem acima da mediana dos sorteios,
//     a nota não está agregando: o resultado viria da estrutura (divisão entre classes, peso igual), não da escolha dos ativos.
//  2) faixa de tolerância: o ativo entra no top 10 mas só sai abaixo do top N (N = 10, 20, 30) e revisão semestral; mede o giro
//     e o resultado depois de custos. Regra de adoção definida antes: adota a opção de MENOR giro entre as que, com custos e IR,
//     renderem pelo menos o mesmo que a regra atual.
//  3) carteira preguiçosa: mesma divisão do perfil Moderado só com ETFs e CDI (BOVA11, SMAL11, IFIX, IVVB11, Tesouro/CDI),
//     revisão trimestral, com custos e IR: é o adversário real de qualquer seleção ativa.
// uso: node --max-old-space-size=14000 backtest/robustez.mjs   [N_SORTEIOS=300]   -> historico/robustez.json
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as de from "./dados_em.mjs";
import { simular, carregarCarteiras, pesosComBdrs } from "./simular.mjs";
import { metricas } from "../motor/metricas.mjs";
import { precoEm } from "../motor/pit.mjs";

const N = Number(process.env.N_SORTEIOS) || 300;
const ctx = await de.contexto();
const deps = { dyFiiNoMes: de.dyFiiNoMes, cotaFundoEm: de.cotaFundoEm, ultimaCotaFundo: de.ultimaCotaFundo };
const oficial = carregarCarteiras();
const perfis = JSON.parse(fs.readFileSync("config/perfis.json", "utf8")).perfis;
const modBase = perfis.moderado.pesos_segmento, mod = pesosComBdrs(modBase, oficial);
const out = { gerado_em: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), periodo: [oficial[0].mes, oficial.at(-1).mes] };
const resumoSim = (s) => ({ acumulado: s.metricas.carteira.acumulado, anualizado: s.metricas.carteira.anualizado, volatilidade: s.metricas.carteira.volatilidade,
  maior_queda: s.metricas.carteira.maior_queda, final_liquido: s.final_liquido, giro_anual: s.giro_anual, custos: s.custos, ir_pago: s.ir_pago });
const pct = (x) => ((x >= 0 ? "+" : "") + (x * 100).toFixed(1) + "%").padStart(8);

// ---------------------------------------------------------------- 1) carteiras aleatórias
// rankings oficiais de cada mês (as variantes regravam saida/backtest/<data>/resultado.json; este arquivo é só do oficial)
for (const m of oficial) {
  const dir = path.join("saida", "backtest", m.de), arq = path.join(dir, "resultado_oficial.json");
  if (!fs.existsSync(arq)) execFileSync(process.execPath, ["motor/ranking_v2.mjs", dir, arq, path.join(dir, "smll.txt")],
    { env: { ...process.env, FILTRO_RENDA: "", FILTRO_BAZIN: "", FILTRO_SARDINHA: "", PESOS: "" }, stdio: ["ignore", "ignore", "inherit"] });
}
const listas = oficial.map((m) => {
  const dir = path.join("saida", "backtest", m.de);
  const R = JSON.parse(fs.readFileSync(path.join(dir, "resultado_oficial.json"), "utf8")), E = JSON.parse(fs.readFileSync(path.join(dir, "etf.json"), "utf8"));
  const fam = (i) => (/S&P ?500/i.test(i) ? "S&P 500" : /Nasdaq-100/i.test(i) ? "Nasdaq-100" : /FTSE (Global|All-World)|World/i.test(i) ? "Global" : i);
  return {
    acoes: { lista: R.acoes.lista || [], id: (r) => r.papel, g: (r) => r.setor, max: 1 },
    bancos: { lista: R.acoes.lista_fin || [], id: (r) => r.papel, g: (r) => r.setor, max: 3 },
    small: { lista: R.small.lista || [], id: (r) => r.papel, g: (r) => r.setor, max: 1 },
    fiis: { lista: R.fiis.lista || [], id: (r) => r.papel, g: (r) => r.segmento, max: 2 },
    intl: { lista: E["ações exterior"]?.top || [], id: (r) => r.ticker, g: (r) => fam(r.indice), max: 1 },
    bdrs: { lista: R.bdrs?.lista || [], id: (r) => r.papel, g: (r) => r.setor, max: 2 },
  };
});
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const REVISAO = [1, 4, 7, 10];
function carteirasAleatorias(seed) {
  const r = rng(seed), res = []; let ant = null;
  oficial.forEach((m, i) => {
    const L = listas[i], usados = new Set(), seg = {}, revisao = !ant || REVISAO.includes(Number(m.mes.slice(5)));
    for (const [k, s] of Object.entries(m.cart.segmentos)) {
      const n = s.ativos.length;
      if (k === "fundos" || !L[k] || !n) { seg[k] = { nome: s.nome, peso: s.peso, ativos: s.ativos.map((a) => ({ id: a.id, peso: a.peso })) }; s.ativos.forEach((a) => usados.add(a.id)); continue; }
      const { lista, id, g, max } = L[k];
      const elegiveis = lista.filter((x) => (x.alertas || []).length <= 1 && !usados.has(id(x)));
      const cont = {}, esc = [];
      const add = (x) => { esc.push(x); usados.add(id(x)); cont[g(x)] = (cont[g(x)] || 0) + 1; };
      // fora dos meses de revisão, mantém o sorteio anterior enquanto continuar elegível (como a carteira oficial)
      if (!revisao) for (const a of ant[k] || []) { const x = elegiveis.find((y) => id(y) === a); if (x && (cont[g(x)] || 0) < max) add(x); }
      const pool = elegiveis.filter((x) => !esc.includes(x));
      for (let j = pool.length - 1; j > 0; j--) { const q = Math.floor(r() * (j + 1)); [pool[j], pool[q]] = [pool[q], pool[j]]; }
      for (const x of pool) { if (esc.length >= n) break; if ((cont[g(x)] || 0) < max) add(x); }
      seg[k] = { nome: s.nome, peso: s.peso, ativos: esc.map((x) => ({ id: id(x), peso: s.peso / Math.max(1, esc.length) })) };
    }
    ant = Object.fromEntries(Object.entries(seg).map(([k, s]) => [k, s.ativos.map((a) => a.id)]));
    res.push({ ...m, cart: { segmentos: seg } });
  });
  return res;
}
const oSem = simular(ctx, oficial, { freq: 1, custos: false, ir: false, deps }), oCom = simular(ctx, oficial, { freq: 3, pesosSeg: mod, deps });
const sem = [], com = [];
for (let s = 1; s <= N; s++) {
  const c = carteirasAleatorias(s);
  sem.push(simular(ctx, c, { freq: 1, custos: false, ir: false, deps }).metricas.carteira.acumulado);
  com.push(simular(ctx, c, { freq: 3, pesosSeg: mod, deps }).metricas.carteira.acumulado);
  if (s % 50 === 0) process.stdout.write(`${s} `);
}
console.log();
const quantis = (v) => { const o = [...v].sort((a, b) => a - b), q = (p) => o[Math.min(o.length - 1, Math.floor(p * o.length))];
  return { p5: q(0.05), p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95), media: v.reduce((a, b) => a + b, 0) / v.length }; };
const percentil = (v, x) => v.filter((y) => y < x).length / v.length;
out.aleatorias = { n: N, regra: "mesmos elegíveis, filtros, limites de diversificação, pesos e revisão trimestral; só a escolha dentro de cada segmento é sorteada",
  sem_custos: { oficial: oSem.metricas.carteira.acumulado, ...quantis(sem), percentil: percentil(sem, oSem.metricas.carteira.acumulado) },
  com_custos: { oficial: oCom.metricas.carteira.acumulado, ...quantis(com), percentil: percentil(com, oCom.metricas.carteira.acumulado) } };
const A = out.aleatorias;
console.log(`ALEATÓRIAS (${N}) sem custos: oficial ${pct(A.sem_custos.oficial)} | mediana ${pct(A.sem_custos.p50)} | 5%–95% ${pct(A.sem_custos.p5)} a ${pct(A.sem_custos.p95)} | percentil ${(A.sem_custos.percentil * 100).toFixed(0)}`);
console.log(`ALEATÓRIAS (${N}) com custos: oficial ${pct(A.com_custos.oficial)} | mediana ${pct(A.com_custos.p50)} | 5%–95% ${pct(A.com_custos.p5)} a ${pct(A.com_custos.p95)} | percentil ${(A.com_custos.percentil * 100).toFixed(0)}`);

// ---------------------------------------------------------------- 2) faixa de tolerância (giro)
const ZONAS = [["z10", "Sai abaixo do top 10, revisão trimestral (regra anterior)", { ZONA: "10" }, 3],
  ["z20", "Sai só abaixo do top 20, revisão trimestral", { ZONA: "20" }, 3],
  ["z30", "Sai só abaixo do top 30, revisão trimestral", { ZONA: "30" }, 3],
  ["z20s", "Sai só abaixo do top 20, revisão semestral (jan/jul)", { ZONA: "20", REVISAO_MESES: "1,7" }, 6]];
out.zonas = [];
for (const [id, nome, env, freq] of ZONAS) {
  let meses = oficial;
  {
    const dirV = `saida/var_${id}`, arqV = `saida/var_${id}.json`;
    console.log("rodando", id, "…");
    execFileSync(process.execPath, ["--max-old-space-size=14336", "backtest/rodar.mjs", oficial[0].mes],
      { env: { ...process.env, ...env, REUSAR: "1", BT_DIR: dirV, BT_JSON: arqV, FILTRO_RENDA: "", CARTEIRA: "" }, stdio: ["ignore", "ignore", "inherit"] });
    meses = carregarCarteiras(dirV, arqV);
  }
  const s = simular(ctx, meses, { freq, pesosSeg: mod, deps }), s0 = simular(ctx, meses, { freq: 1, custos: false, ir: false, deps });
  out.zonas.push({ id, nome, sem_custos: s0.metricas.carteira.acumulado, ...resumoSim(s) });
}
const base = out.zonas[0], aceitas = out.zonas.filter((z) => z.acumulado >= base.acumulado - 1e-9).sort((a, b) => a.giro_anual - b.giro_anual);
out.zona_escolhida = aceitas[0].id;
for (const z of out.zonas) console.log(`${z.nome.padEnd(54)} sem custos ${pct(z.sem_custos)} | com custos e IR ${pct(z.acumulado)} | giro ${(z.giro_anual * 100).toFixed(0)}%/ano | custos R$ ${z.custos.toFixed(0)} | IR R$ ${z.ir_pago.toFixed(0)}`);
console.log("escolhida pela regra:", out.zona_escolhida);

// ---------------------------------------------------------------- 3) carteira preguiçosa (ETFs + CDI), com custos e IR
const TAXA_IFIX = 0.003;                                  // índice IFIX não é investível: desconta 0,3% a.a. (taxa típica de ETF de FIIs)
const CUSTO = 0.0003 + 0.0005, ALIQ = 0.15;
function preguicosa({ custos = true, ir = true } = {}) {
  const classes = { BOVA11: modBase.acoes + modBase.bancos, SMAL11: modBase.small, IFIX: modBase.fiis, IVVB11: modBase.intl, CDI: modBase.fundos };
  let pos = {}, caixa = 100000, custoTot = 0, irTot = 0, giro = 0, prejuizo = 0;
  const serie = [];
  const tem = (t, D) => t === "CDI" || precoEm(ctx.painel[t], D) > 0;
  let somaValor = 0;
  oficial.forEach((m, i) => {
    const total = caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0), vAntes = total;     // retorno do mês já desconta custos e IR das trocas
    if (i % 3 === 0) {
      const ativos = Object.entries(classes).filter(([t, w]) => w > 0 && tem(t, m.de)), soma = ativos.reduce((s, [, w]) => s + w, 0);
      let ganho = 0;
      for (const [t, p] of Object.entries(pos)) {                         // vende o excesso de cada classe
        const alvo = (classes[t] && tem(t, m.de) ? classes[t] / soma : 0) * total, v = p.valor - alvo; if (v <= 1e-6) continue;
        const frac = v / p.valor, g = v - p.base * frac; p.base -= p.base * frac; p.valor -= v;
        const c = custos && t !== "CDI" ? v * CUSTO : 0; caixa += v - c; custoTot += c; giro += v;
        if (ir) { if (t === "CDI") { if (g > 0) { caixa -= g * ALIQ; irTot += g * ALIQ; } } else ganho += g; }
      }
      if (ir) { ganho -= prejuizo; prejuizo = Math.max(0, -ganho); if (ganho > 0) { caixa -= ganho * ALIQ; irTot += ganho * ALIQ; } }
      for (const [t, w] of ativos) {                                       // compra o que falta
        const alvo = w / soma * total, v = Math.min(caixa, alvo - (pos[t]?.valor || 0)); if (v <= 1e-6) continue;
        const c = custos && t !== "CDI" ? v * CUSTO : 0; (pos[t] ||= { valor: 0, base: 0 }); pos[t].valor += v - c; pos[t].base += v; caixa -= v; custoTot += c; giro += v;
      }
    }
    const v0 = caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0);
    for (const [t, p] of Object.entries(pos)) {
      const r = t === "CDI" ? m.cdi : precoEm(ctx.painel[t], m.ate) / precoEm(ctx.painel[t], m.de) - 1 - (t === "IFIX" ? TAXA_IFIX / 12 : 0);
      p.valor *= 1 + (Number.isFinite(r) ? r : m.cdi || 0);
    }
    caixa *= 1 + (m.cdi || 0); somaValor += v0;
    serie.push({ mes: m.mes, carteira: (caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0)) / vAntes - 1 });
  });
  const final = caixa + Object.values(pos).reduce((s, p) => s + p.valor, 0);
  const latente = ir ? Object.values(pos).reduce((s, p) => s + Math.max(0, p.valor - p.base) * ALIQ, 0) : 0;
  const mm = metricas(serie).carteira;
  return { acumulado: mm.acumulado, anualizado: mm.anualizado, volatilidade: mm.volatilidade, maior_queda: mm.maior_queda, final_liquido: final - latente,
    custos: custoTot, ir_pago: irTot, giro_anual: giro / 2 / (somaValor / oficial.length) / (oficial.length / 12) };
}
const cdiAcum = metricas(oficial.map((m) => ({ carteira: m.cdi }))).carteira.acumulado;
out.preguicosa = { regra: "perfil Moderado só com BOVA11 (ações e bancos), SMAL11, IFIX (−0,3% a.a.), IVVB11 e CDI; revisão trimestral",
  sem_custos: preguicosa({ custos: false, ir: false }), com_custos: preguicosa() };
out.resumo = { carteira_sem_custos: oSem.metricas.carteira.acumulado, carteira_com_custos: oCom.metricas.carteira.acumulado, carteira_liquida_final: oCom.final_liquido,
  preguicosa_com_custos: out.preguicosa.com_custos.acumulado, preguicosa_liquida_final: out.preguicosa.com_custos.final_liquido,
  cdi_bruto: cdiAcum, cdi_liquido: cdiAcum * 0.85, giro_atual: oCom.giro_anual };
console.log(`PREGUIÇOSA sem custos ${pct(out.preguicosa.sem_custos.acumulado)} | com custos e IR ${pct(out.preguicosa.com_custos.acumulado)} (giro ${(out.preguicosa.com_custos.giro_anual * 100).toFixed(0)}%/ano)`);
console.log(`RESUMO carteira sem custos ${pct(out.resumo.carteira_sem_custos)} | com custos e IR ${pct(out.resumo.carteira_com_custos)} | preguiçosa ${pct(out.resumo.preguicosa_com_custos)} | CDI ${pct(cdiAcum)} (líquido ~${pct(cdiAcum * 0.85)})`);
fs.writeFileSync("historico/robustez.json", JSON.stringify(out, null, 1));
