// Monta, para uma data D, a mesma pasta de dados que a atualização mensal usa (acoes.csv, fiis.csv, fundos_top.json, ...),
// só com informação disponível até D. Assim o ranking/carteira do backtest rodam com o MESMO código do sistema mensal.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { CACHE, painelPrecos, demonstracoes, indicadoresEmpresa, precoEm, negociacao, volatilidade, lerProventos, somaProventos, num, ok,
  eventosSocietarios, ajustarProventos, addMeses } from "../motor/pit.mjs";
import { carregarTesouro, referenciasEm, nivelTesouroEm } from "../motor/tesouro.mjs";
import { carregarBdrs, carregarPtax, bdrsEm } from "./bdr_em.mjs";

async function* linhas(f) { for await (const l of readline.createInterface({ input: fs.createReadStream(f, { encoding: "latin1" }), crlfDelay: Infinity })) yield l; }
async function lerCsv(f, filtro) {
  const out = []; let h = null;
  if (!fs.existsSync(f)) return out;
  for await (const l of linhas(f)) { const v = l.split(";"); if (!h) { h = v; continue; } const o = {}; h.forEach((k, i) => (o[k] = v[i])); if (!filtro || filtro(o)) out.push(o); }
  return out;
}
// momento 12-1: retorno de D−12 meses até D−1 mês (ignora o último mês, padrão da literatura de fatores)
export const momento = (s, D) => { const a = precoEm(s, addMeses(D, -12)), b = precoEm(s, addMeses(D, -1)); return a > 0 && b > 0 ? (b / a - 1) * 100 : NaN; };
const r2 = (x, n = 2) => (ok(x) ? +x.toFixed(n) : "");
const anos = () => fs.readdirSync(CACHE).filter((f) => /^fii_mensal_\d{4}$/.test(f)).map((f) => f.slice(-4)).sort();

// ------------------------------------------------------------------ CONTEXTO (carregado uma vez)
export async function contexto() {
  console.log("carregando preços…"); const painel = await painelPrecos();
  console.log("carregando demonstrações…"); const docs = await demonstracoes();
  const eventos = eventosSocietarios(), prov = ajustarProventos(lerProventos(), eventos);   // mesma base dos preços ajustados
  // ticker -> CNPJ (FCA, inclusive tickers encerrados para reduzir viés de sobrevivência)
  // todos os anos do cadastro, do mais antigo ao mais recente (o mais recente prevalece)
  const vm = [];
  for (const fcaDir of fs.readdirSync(CACHE).filter((f) => /^fca_\d{4}$/.test(f)).sort())
    vm.push(...await lerCsv(path.join(CACHE, fcaDir, `fca_cia_aberta_valor_mobiliario_${fcaDir.slice(-4)}.csv`), (o) => o.Codigo_Negociacao && o.Mercado === "Bolsa"));
  const cnpjDe = {}, acoesPorUnit = {};
  for (const o of vm) {
    const t = o.Codigo_Negociacao.trim().toUpperCase(); cnpjDe[t] = o.CNPJ_Companhia;
    // units: quantas ações cada unit representa ("1 ON e 4 PN", "1 KLBN3 + 4 KLBN4" -> 5)
    if (/^Units?$/i.test(o.Valor_Mobiliario || "") && o.Composicao_BDR_Unit) {
      const n = [...o.Composicao_BDR_Unit.matchAll(/(\d+)\s*(?=a[çc][õoã]|ON\b|PN|[A-Z]{4}\d)/gi)].reduce((s2, m) => s2 + Number(m[1]), 0);
      if (n > 1) acoesPorUnit[t] = n;
    }
  }
  // setor (classificação Fundamentus atual; por empresa quando o ticker exato não existe mais)
  const setorDe = {}, setorEmp = {};
  const arqSetor = fs.existsSync("dados/externo/acoes_fundamentus.csv") ? "dados/externo/acoes_fundamentus.csv" : "dados/acoes.csv";
  for (const l of fs.readFileSync(arqSetor, "utf8").trim().split(/\r?\n/).slice(1)) { const [t, s] = l.split(";"); if (+s > 0) { setorDe[t] = +s; setorEmp[t.slice(0, 4)] = +s; } }
  // empresas que saíram da bolsa não estão na classificação atual: setor pelo cadastro da CVM (inclui canceladas),
  // convertido para os mesmos códigos de setor do ranking (reduz o viés de sobrevivência no backtest longo)
  const cadArq = path.join(CACHE, "cad", "cad_cia_aberta.csv");
  if (!fs.existsSync(cadArq)) { fs.mkdirSync(path.dirname(cadArq), { recursive: true });
    const r = await fetch("https://dados.cvm.gov.br/dados/CIA_ABERTA/CAD/DADOS/cad_cia_aberta.csv"); fs.writeFileSync(cadArq, Buffer.from(await r.arrayBuffer())); }
  const SETOR_CVM = { "Máquinas, Equipamentos, Veículos e Peças": 22, "Máqs., Equip., Veíc. e Peças": 22, "Construção Civil, Mat. Constr. e Decoração": 10,
    "Const. Civil, Mat. Const. e Decoração": 10, "Emp. Adm. Participações": 18, "Sem Setor Principal": 18, "Serviços Transporte e Logística": 41,
    "Securitização de Recebíveis": 35, "Metalurgia e Siderurgia": 38, "Têxtil e Vestuário": 39, "Energia Elétrica": 14, "Bancos": 20,
    "Comércio (Atacado e Varejo)": 7, "Alimentos": 3, "Petroquímicos e Borracha": 34, "Telecomunicações": 40, "Arrendamento Mercantil": 37,
    "Extração Mineral": 27, "Agricultura (Açúcar, Álcool e Cana)": 1, "Saneamento, Serv. Água e Gás": 2, "Comunicação e Informática": 33,
    "Hospedagem e Turismo": 43, "Petróleo e Gás": 30, "Serviços Médicos": 4, "Serviços médicos": 4, "Farmacêutico e Higiene": 25, "Bebidas e Fumo": 6,
    "Seguradoras e Corretoras": 31, "Papel e Celulose": 21, "Serviços Diversos": 36, "Serviços em Geral": 36, "Outras Atividades Industriais": 23,
    "Intermediação Financeira": 37, "Gráficas e Editoras": 26, "Brinquedos e Lazer": 43, "Educação": 12, "Embalagens": 13, "Crédito Imobiliário": 37,
    "Reflorestamento": 21, "Bolsas de Valores/Mercadorias e Futuros": 37, "Comércio Exterior": 8, "Pesca": 3, "Factoring": 37 };
  const setorCnpj = {};
  { const L = fs.readFileSync(cadArq, "latin1").trim().split(/\r?\n/), h = L[0].split(";"), iC = h.indexOf("CNPJ_CIA"), iS = h.indexOf("SETOR_ATIV");
    for (const l of L.slice(1)) { const v = l.split(";"); const s = (v[iS] || "").replace(/^Emp\. Adm\. Part\.\s*-?\s*/, "").trim(); if (SETOR_CVM[s]) setorCnpj[v[iC]] = SETOR_CVM[s]; } }
  for (const [t, cnpj] of Object.entries(cnpjDe)) if (!setorDe[t] && !setorEmp[t.slice(0, 4)] && setorCnpj[cnpj]) setorDe[t] = setorCnpj[cnpj];
  console.log("carregando FIIs…"); const fii = await carregarFiis();
  console.log("carregando fundos…"); const fundos = await carregarFundos();
  const cdi = await carregarCdi();
  const tesouro = carregarTesouro(path.join(CACHE, "tesouro", "precos.csv"));
  const bdr = carregarBdrs(), ptax = Object.keys(bdr.mapa).length ? await carregarPtax() : {};
  return { painel, eventos, docs, prov, cnpjDe, acoesPorUnit, setorDe, setorEmp, fii, fundos, cdi, tesouro, bdr, ptax };
}

// ------------------------------------------------------------------ AÇÕES EM D
// preços do painel são ajustados por desdobramentos/grupamentos; valores por ação/cota da época (VP, rendimento, nº de ações)
// precisam do preço da época: divide pelo fator dos eventos posteriores a D
export const fatorPosterior = (ctx, t, D) => (ctx.eventos?.[t] || []).reduce((p, [d, f]) => (d > D.replace(/-/g, "") ? p * f : p), 1);
export function acoesEm(ctx, D) {
  const { painel, docs, prov, cnpjDe, setorDe, setorEmp, acoesPorUnit = {} } = ctx;
  const neg2 = negociacao(painel, D, 2), neg3 = negociacao(painel, D, 3);
  const linhas = [], fund = [], negs = [], empresas = {};
  const cacheEmp = {};
  for (const [t, cnpj] of Object.entries(cnpjDe)) {
    if (!/^[A-Z0-9]{4}(3|4|5|6|11)$/.test(t) || !neg2[t]) continue;
    const ie = (cacheEmp[cnpj] ||= indicadoresEmpresa(docs[cnpj], D) || false);
    if (!ie || !ie.acoes) continue;
    const cot = precoEm(painel[t], D); if (!(cot > 0)) continue;
    const { ttm, b } = ie;
    // valor de mercado com o preço da época: desfaz os ajustes de desdobramentos/grupamentos posteriores a D
    const cotEpoca = cot / fatorPosterior(ctx, t, D);
    const pl = b.PLc ?? b.PL ?? b["2.03"];                                  // patrimônio dos controladores
    // algumas companhias informam a quantidade de ações em milhares: P/VP < 0,02 é impossível na prática
    let qtd = ie.acoes;
    if (pl > 0 && ((cotEpoca / (acoesPorUnit[t] || 1)) * qtd / 1000) / pl < 0.02) qtd *= 1000;
    // unit = pacote de n ações: o valor de mercado usa o preço por ação (preço da unit ÷ n)
    const mcap = (cotEpoca / (acoesPorUnit[t] || 1)) * qtd / 1000;                // R$ mil
    // P/VP acima de 30 é sinal de base trocada (cotação por lote de mil ações no COTAHIST, unit com composição antiga):
    // sem valor de mercado confiável, a ação fica fora do mês (e não distorce a regra das small caps)
    if (pl > 0 && mcap / pl > 30) continue;
    const divida = (b["2.01.04"] || 0) + (b["2.02.01"] || 0), caixa = (b["1.01.01"] || 0) + (b["1.01.02"] || 0);
    const ev = mcap + divida - caixa;
    // DY: 12 meses e, para a nota, mediana de 3 janelas de 12 meses (metodologia do IDIV)
    const dy12 = somaProventos(prov[t], addMeses(D, -12), D) / cot * 100;
    const janelas = [0, 1, 2].map((k) => { const fim = addMeses(D, -12 * k), p = precoEm(painel[t], fim);
      return p > 0 ? somaProventos(prov[t], addMeses(fim, -12), fim) / p * 100 : NaN; });
    const dyIdiv = janelas.every(ok) ? [...janelas].sort((a, b) => a - b)[1] : NaN;
    const setor = setorDe[t] || setorEmp[t.slice(0, 4)] || 0;
    linhas.push({ papel: t, setor, cot, pl: mcap / ttm.LLc, pvp: mcap / pl, dy: dy12, dy_idiv: dyIdiv, evebit: ev / ttm["3.05"],
      evebitda: ev / (ttm["3.05"] + Math.abs(ttm["7.04.01"] || 0)), mebit: ttm["3.05"] / ttm["3.01"] * 100, mliq: ttm.LLc / ttm["3.01"] * 100,
      lcorr: b["1.01"] / b["2.01"], roic: ttm["3.05"] * 0.66 / (pl + divida) * 100, roe: ttm.LLc / pl * 100,
      liq2m_mil: neg2[t].vol_dia / 1e3, pl_mil: pl, divliq_pl: (divida - caixa) / pl, cresc5a: ie.cresc,
      mom: momento(painel[t], D), vol12: volatilidade(painel[t], D),
      anos_lucro: ie.consist?.anos_lucro, roe_dp: ie.consist?.roe_dp, lucro_cresc: ie.consist?.lucro_cresc,
      dpa3: somaProventos(prov[t], addMeses(D, -36), D) / 3,
      // em quantos dos últimos 12 meses houve provento com data com (para o estudo de renda mensal)
      meses_prov12: new Set((prov[t] || []).filter(([d]) => d > addMeses(D, -12) && d <= D).map(([d]) => d.slice(0, 7))).size });           // proventos médios por ação/ano em 3 anos (preço-teto Bazin)
    if (ie.anual) fund.push({ ticker: t, cnpj, exercicio: ie.dfp.ref.slice(0, 4), ...ie.anual });
    empresas[t.slice(0, 4)] = Math.max(empresas[t.slice(0, 4)] || 0, mcap);
  }
  for (const [t, n] of Object.entries(neg3)) negs.push({ ticker: t, presenca: n.presenca, vol_medio_mi: n.vol_dia / 1e6, preco_medio: n.preco_medio / fatorPosterior(ctx, t, D), fech_ultimo: precoEm(painel[t], D) / fatorPosterior(ctx, t, D) });
  // SMLL pela regra da B3: fora do grupo que soma 85% do valor de mercado (aproximação: uma linha por empresa, maior classe)
  const ord = Object.entries(empresas).sort((a, b) => b[1] - a[1]), tot = ord.reduce((s, [, v]) => s + v, 0);
  let acum = 0; const grandes = new Set();
  for (const [e, v] of ord) { if (acum / tot < 0.85) grandes.add(e); acum += v; }
  const smll = linhas.filter((r) => !grandes.has(r.papel.slice(0, 4))).map((r) => r.papel);
  return { linhas, fund, negs, smll };
}

// ------------------------------------------------------------------ FIIs
async function carregarFiis() {
  const tk = {}, entrega = {}, comp = {}, atv = {}, tri = {};
  const isin = (s) => { const m = /^BR([A-Z]{4})CTF/.exec(s || ""); return m ? m[1] + "11" : null; };
  for (const a of anos()) {
    const dir = path.join(CACHE, `fii_mensal_${a}`);
    for (const o of await lerCsv(path.join(dir, `inf_mensal_fii_geral_${a}.csv`))) {
      const t = isin(o.Codigo_ISIN); if (t) tk[(o.CNPJ_Fundo_Classe ?? o.CNPJ_Fundo)] = t;
      const k = (o.CNPJ_Fundo_Classe ?? o.CNPJ_Fundo) + "|" + o.Data_Referencia;
      if (!entrega[k] || +o.Versao > entrega[k].v) entrega[k] = { v: +o.Versao, d: o.Data_Entrega, cotas: num(o.Quantidade_Cotas_Emitidas) };
    }
    for (const o of await lerCsv(path.join(dir, `inf_mensal_fii_complemento_${a}.csv`))) {
      const k = (o.CNPJ_Fundo_Classe ?? o.CNPJ_Fundo) + "|" + o.Data_Referencia;
      if (!comp[k] || +o.Versao >= comp[k].v) comp[k] = { v: +o.Versao, cot: num(o.Total_Numero_Cotistas), vp: num(o.Valor_Patrimonial_Cotas),
        pl: num(o.Patrimonio_Liquido), dy: ((x) => (x > 0.3 ? x / 100 : x))(num(o.Percentual_Dividend_Yield_Mes)),   // > 30% ao mês = veio em %
        tx: ((x) => (x > 0.05 ? x / 100 : x))(num(o.Percentual_Despesas_Taxa_Administracao)) };
    }
    for (const o of await lerCsv(path.join(dir, `inf_mensal_fii_ativo_passivo_${a}.csv`))) {
      const k = (o.CNPJ_Fundo_Classe ?? o.CNPJ_Fundo) + "|" + o.Data_Referencia, n = (x) => num(o[x]) || 0, tot = n("Total_Investido");
      if (tot > 0 && (!atv[k] || +o.Versao >= atv[k].v)) atv[k] = { v: +o.Versao, rend: n("Rendimentos_Distribuir"), imov: (n("Direitos_Bens_Imoveis") + n("Acoes_Sociedades_Atividades_FII") + n("Cotas_Sociedades_Atividades_FII")) / tot,
        rec: (n("CRI") + n("CRI_CRA") + n("LCI") + n("LCI_LCA") + n("Letras_Hipotecarias") + n("LIG")) / tot, fii: n("FII") / tot };
    }
    const dt = path.join(CACHE, `fii_trim_${a}`);
    const entT = {};
    for (const o of await lerCsv(path.join(dt, `inf_trimestral_fii_geral_${a}.csv`))) { const k = (o.CNPJ_Fundo_Classe ?? o.CNPJ_Fundo) + "|" + o.Data_Referencia + "|" + o.Versao; entT[k] = o.Data_Entrega; }
    for (const o of await lerCsv(path.join(dt, `inf_trimestral_fii_imovel_${a}.csv`), (o) => /renda/i.test(o.Classe || ""))) {
      const k = (o.CNPJ_Fundo_Classe ?? o.CNPJ_Fundo) + "|" + o.Data_Referencia + "|" + o.Versao;
      const fr = (x) => { const v = num(x) || 0; return v >= 1 ? v / 100 : v; };
      const r = (tri[k] ||= { cnpj: (o.CNPJ_Fundo_Classe ?? o.CNPJ_Fundo), ref: o.Data_Referencia, v: +o.Versao, entrega: entT[k], w: 0, vac: 0, inad: 0, max: 0, n: 0, sv: 0, si: 0 });
      const w = num(o.Percentual_Receitas_FII) || 0;
      r.w += w; r.vac += w * fr(o.Percentual_Vacancia); r.inad += w * fr(o.Percentual_Inadimplencia); r.max = Math.max(r.max, w); r.n++;
      r.sv += fr(o.Percentual_Vacancia); r.si += fr(o.Percentual_Inadimplencia);
    }
  }
  // por fundo: lista de meses com entrega
  const porFundo = {};
  for (const [k, c] of Object.entries(comp)) {
    const [cnpj, ref] = k.split("|"); const t = tk[cnpj]; if (!t) continue;
    const rc = atv[k]?.rend > 0 && entrega[k]?.cotas > 0 ? atv[k].rend / entrega[k].cotas : null;
    (porFundo[t] ||= []).push({ ref, entrega: entrega[k]?.d || ref, ...c, rc, ...(atv[k] ? { imov: atv[k].imov, rec: atv[k].rec, fii: atv[k].fii } : {}) });
  }
  for (const [t, l] of Object.entries(porFundo)) {
    l.sort((a, b) => (a.ref < b.ref ? -1 : 1));
    // um ticker pode ter 2 CNPJs (fundo e classe, CVM 175): fica um registro por mês, o de maior patrimônio
    const porMes = {}; for (const m of l) { const k = m.ref.slice(0, 7); if (!porMes[k] || (m.pl || 0) > (porMes[k].pl || 0)) porMes[k] = m; }
    const u = Object.values(porMes).sort((a, b) => (a.ref < b.ref ? -1 : 1));
    // rendimento acumulado num mês (2 meses sem pagar, p. ex.) não pode inflar: limite de 2x a mediana dos 12 meses anteriores
    u.forEach((m, i) => { const ant = u.slice(Math.max(0, i - 12), i).map((x) => x.rc).filter((x) => x > 0).sort((a, b) => a - b);
      if (m.rc > 0 && ant.length >= 6) m.rc = Math.min(m.rc, 2 * ant[Math.floor(ant.length / 2)]); });
    porFundo[t] = u;
  }
  const triPor = {};
  for (const r of Object.values(tri)) { const t = tk[r.cnpj]; if (t && r.n) (triPor[t] ||= []).push(r); }
  return { porFundo, triPor };
}
export function fiisEm(ctx, D) {
  const { painel, fii } = ctx;
  const neg2 = negociacao(painel, D, 2);
  const setor = {};
  for (const f of ["dados/externo/fiis_fonte.csv", "dados/fii_segmentos.csv"]) if (fs.existsSync(f))
    for (const l of fs.readFileSync(f, "utf8").trim().split(/\r?\n/).slice(1)) { const [t, s] = l.split(";"); if (s && s !== "Indefinido") setor[t] = s; }
  const fiis = [], cvm = [];
  for (const [t, meses] of Object.entries(fii.porFundo)) {
    if (!neg2[t]) continue;
    const disp = meses.filter((m) => m.entrega <= D); if (!disp.length) continue;
    const u = disp.at(-1), ult12 = disp.slice(-12);
    const cot = precoEm(painel[t], D) / fatorPosterior(ctx, t, D); if (!(cot > 0) || !(u.vp > 0)) continue;
    if (cot / u.vp > 5 || cot / u.vp < 0.15) continue;                     // cota patrimonial em escala diferente do preço: sem P/VP confiável
    const comRc = ult12.filter((m) => m.rc > 0);
    const dy12 = comRc.length >= 6 ? comRc.reduce((s, m) => s + m.rc, 0) / comRc.length * 12 / cot * 100 : ult12.reduce((s, m) => s + (m.dy || 0), 0) * 100;
    const tx12 = ult12.length ? ult12.reduce((s, m) => s + (m.tx || 0), 0) / ult12.length * 12 * 100 : NaN;
    const triD = (fii.triPor[t] || []).filter((r) => (r.entrega || r.ref) <= D).sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : a.v - b.v)).at(-1);
    const vac = triD ? (triD.w > 0 ? triD.vac / triD.w : triD.sv / triD.n) : NaN, inad = triD ? (triD.w > 0 ? triD.inad / triD.w : triD.si / triD.n) : NaN;
    const conc = triD ? (triD.w > 0 ? triD.max / triD.w : 1 / triD.n) : NaN;
    fiis.push({ papel: t, setor: setor[t] || "Indefinido", cot, liq_mil: neg2[t].vol_dia / 1e3, pvp: cot / u.vp, dy12, dy12med: dy12 / 12,
      pl_mi: u.pl / 1e6, ativos: triD ? triD.n : "", vol: volatilidade(painel[t], D), cotistas: u.cot, tx_gestao: "", tx_adm: tx12, mom: momento(painel[t], D) });
    cvm.push({ ticker: t, cotistas: u.cot, tx_adm_12m: tx12, meses: ult12.length, pct_imoveis: u.imov, pct_recebiveis: u.rec, pct_fii: u.fii,
      dy_mes: u.dy, vacancia: vac, inadimplencia: inad, concentracao: conc, n_imoveis_cvm: triD?.n ?? "" });
  }
  return { fiis, cvm };
}
// rendimento do FII no mês de referência (para o retorno total)
// rendimento do FII no período: o declarado no mês de referência (pago no mês seguinte, com data com no início dele) ÷ preço inicial.
// Usar o mês de D (início do período). Sem o valor por cota, cai para o DY% informado à CVM.
export function dyFiiNoMes(ctx, t, mesRef, p0) {
  const m = ctx.fii.porFundo[t]?.find((x) => x.ref.slice(0, 7) === mesRef);
  if (m?.rc > 0 && p0 > 0) return m.rc / (p0 / fatorPosterior(ctx, t, mesRef + "-31"));
  return m?.dy || 0;
}

// ------------------------------------------------------------------ FUNDOS (porte em Node do ranking de fundos)
const EXT = /S&P|SP 500|GLOBA|BDR|AMERICAN|NASDAQ|EXTERIOR|\bIE\b|DÓLAR|USD|WORLD|MUNDO|INTERNACIONAL|ASI[ÁA]T|EUROP|JAP[ÃA]O|CHINA/i;
const PJ = /INSTITUI|CORPORAT|EMPRESA|INSTITUCIONAL|PREFEITURA|PODER P[ÚU]BLICO|RPPS|PREVIDENCI/i;
const INFLA = /IPCA|IMA-?B|INFLA|IGP-?M/i;
export function categoriaFundo(cl, anb = "", nome = "", bench = "") {
  if (cl === "Cambial") return "Cambial";
  if (anb.includes("Exterior") || ((cl === "Ações" || cl === "Multimercado") && EXT.test(nome))) return "Investimento no exterior";
  if (cl === "Ações") return "Ações Brasil";
  if (cl === "Multimercado") return "Multimercado";
  if (anb.includes("Duração Baixa") || anb.includes("Simples")) return "RF baixa duração (pós/DI)";
  if (anb.includes("Crédito Livre")) return "RF crédito privado";
  if (INFLA.test(bench) || INFLA.test(nome)) return "RF inflação (IPCA)";
  return "RF soberano / grau de inv.";
}
async function carregarFundos() {
  const arq = path.join(CACHE, "fundos.json");
  // cotas diárias: arquivos mensais (2021+) e anuais do histórico da CVM (HIST, até 2020)
  const pastas = fs.readdirSync(CACHE).filter((f) => /^fi_(diario_\d{6}|hist_\d{4})$/.test(f)).sort();
  const okDe = (p) => (fs.existsSync(path.join(CACHE, p, ".ok")) ? fs.statSync(path.join(CACHE, p, ".ok")).mtimeMs : 0);
  const assinatura = "fundos-v2|" + pastas.join("|") + "|" + okDe("fi_cad") + "|" + okDe("fi_cad_antigo");
  if (fs.existsSync(arq)) { const j = JSON.parse(fs.readFileSync(arq, "utf8")); if (j.assinatura === assinatura) return j; }
  const fmt = (c) => c.replace(/\D/g, "").padStart(14, "0").replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
  const gestor = {};
  for (const o of await lerCsv(path.join(CACHE, "fi_cad", "registro_fundo.csv"))) gestor[o.ID_Registro_Fundo] = o.Gestor;
  const cad = {};
  for (const o of await lerCsv(path.join(CACHE, "fi_cad", "registro_classe.csv"), (o) => o.Tipo_Classe === "Classes de Cotas de Fundos FIF" &&
      o.Forma_Condominio === "Aberto" && o.Exclusivo !== "S" && o.Publico_Alvo === "Público Geral" &&
      ["Renda Fixa", "Ações", "Multimercado", "Cambial"].includes(o.Classificacao) && !(o.Classificacao_Anbima || "").startsWith("Previd") &&
      !/Mono|FMP|Fechados/.test(o.Classificacao_Anbima || "") && !PJ.test(o.Denominacao_Social || ""))) {
    const c = fmt(o.CNPJ_Classe);
    cad[c] = { nome: o.Denominacao_Social, gestor: gestor[o.ID_Registro_Fundo] || "", anb: o.Classificacao_Anbima || "",
      cat: categoriaFundo(o.Classificacao, o.Classificacao_Anbima || "", o.Denominacao_Social || "", o.Indicador_Desempenho || "") };
  }
  // fundos encerrados antes da Resolução CVM 175 (out/2023) não estão no cadastro novo: vêm do cadastro antigo (cad_fi.csv),
  // com os mesmos filtros. Sem eles o histórico só teria os fundos que sobreviveram até hoje (viés de sobrevivência).
  for (const o of await lerCsv(path.join(CACHE, "fi_cad_antigo", "cad_fi.csv"), (o) => ["FI", "FIF"].includes(o.TP_FUNDO) &&
      o.CONDOM === "Aberto" && o.FUNDO_EXCLUSIVO !== "S" && !["Profissional", "Qualificado"].includes(o.PUBLICO_ALVO) &&
      ["Renda Fixa", "Referenciado", "Ações", "Multimercado", "Cambial"].includes(o.CLASSE) && !(o.CLASSE_ANBIMA || "").startsWith("Previd") &&
      !/Mono|FMP|Fechados/.test(o.CLASSE_ANBIMA || "") && !PJ.test(o.DENOM_SOCIAL || ""))) {
    const c = fmt(o.CNPJ_FUNDO); if (cad[c]) continue;
    const cl = o.CLASSE === "Referenciado" ? "Renda Fixa" : o.CLASSE;
    cad[c] = { nome: o.DENOM_SOCIAL, gestor: o.GESTOR || "", anb: o.CLASSE_ANBIMA || "", cat: categoriaFundo(cl, o.CLASSE_ANBIMA || "", o.DENOM_SOCIAL || ""), antigo: true };
  }
  const series = {};
  for (const p of pastas) for (const f of fs.readdirSync(path.join(CACHE, p)).filter((x) => /\.csv$/i.test(x))) {
    let h = null;
    for await (const l of linhas(path.join(CACHE, p, f))) {
      const v = l.split(";"); if (!h) { h = Object.fromEntries(v.map((c, i) => [c, i])); continue; }
      // a coluna do CNPJ mudou em out/2023 (CNPJ_FUNDO -> CNPJ_FUNDO_CLASSE); os arquivos antigos não têm ID_SUBCLASSE
      const c = v[h.CNPJ_FUNDO_CLASSE ?? h.CNPJ_FUNDO]; if (!cad[c] || (h.ID_SUBCLASSE != null && v[h.ID_SUBCLASSE])) continue;
      const q = Number(v[h.VL_QUOTA]); if (!(q > 0)) continue;
      (series[c] ||= []).push([v[h.DT_COMPTC], q, Number(v[h.VL_PATRIM_LIQ]), Number(v[h.NR_COTST])]);
    }
  }
  // só fundos que algum dia tiveram o porte mínimo do ranking (PL R$ 100 mi e 100 cotistas): os outros nunca entram
  for (const [c, s] of Object.entries(series)) {
    if (!s.some((x) => x[2] >= 100e6 && x[3] >= 100)) { delete series[c]; continue; }
    const vistos = new Set();
    series[c] = s.sort((a, b) => (a[0] < b[0] ? -1 : 1)).filter((x) => !vistos.has(x[0]) && vistos.add(x[0]));
  }
  for (const c of Object.keys(cad)) if (cad[c].antigo && !series[c]) delete cad[c];
  const out = { assinatura, cad, series };
  fs.writeFileSync(arq, JSON.stringify(out));
  return out;
}
async function carregarCdi() {
  const arq = path.join(CACHE, "cdi.json");
  if (fs.existsSync(arq) && Date.now() - fs.statSync(arq).mtimeMs < 20 * 3600e3) return JSON.parse(fs.readFileSync(arq, "utf8"));
  const hoje = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const cdi = {};
  // a API do Banco Central às vezes responde com página de erro: até 3 tentativas; se falhar, usa o CDI já guardado (mesmo antigo)
  try {
    for (const [ini, fim] of [["01/01/2010", "31/12/2018"], ["01/01/2019", hoje]]) {
      let lista = null;
      for (let t = 1; t <= 3 && !lista; t++) {
        try { const r = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.12/dados?formato=json&dataInicial=${ini}&dataFinal=${fim}`, { signal: AbortSignal.timeout(30000) });
          if (r.ok) lista = await r.json(); } catch { /* nova tentativa */ }
        if (!lista) await new Promise((ok) => setTimeout(ok, 3000 * t));
      }
      if (!Array.isArray(lista)) throw new Error("CDI indisponível no Banco Central");
      for (const x of lista) cdi[x.data.split("/").reverse().join("-")] = Number(x.valor) / 100;
    }
  } catch (e) {
    if (fs.existsSync(arq)) { console.log("aviso:", e.message, "- usando o CDI guardado"); return JSON.parse(fs.readFileSync(arq, "utf8")); }
    throw e;
  }
  fs.writeFileSync(arq, JSON.stringify(cdi));
  return cdi;
}
export const cdiPeriodo = (cdi, ini, fim) => Object.entries(cdi).reduce((p, [d, v]) => (d > ini && d <= fim ? p * (1 + v) : p), 1) - 1;
const pctRank = (vals) => { const s = vals.filter(ok), n = s.length; return vals.map((x) => { if (!ok(x) || n < 2) return 50;
  let lt = 0, eq = 0; for (const v of s) { if (v < x) lt++; else if (v === x) eq++; } return (lt + (eq - 1) / 2) / (n - 1) * 100; }); };
export function fundosEm(ctx, Dpedido) {
  const { cad, series } = ctx.fundos;
  const ultimaCota = (ctx.fundos.ultima ||= Object.values(series).reduce((m, s) => (s.at(-1)[0] > m ? s.at(-1)[0] : m), ""));
  const D = Dpedido < ultimaCota ? Dpedido : ultimaCota;
  const ini = addMeses(D, -12), seis = addMeses(D, -6), lim = addMeses(D, 0);
  const d10 = new Date(D + "T00:00:00Z"); d10.setUTCDate(d10.getUTCDate() - 10);
  const recente = d10.toISOString().slice(0, 10);
  const d3 = new Date(ini + "T00:00:00Z"); d3.setUTCDate(d3.getUTCDate() + 3);
  const cdi12 = cdiPeriodo(ctx.cdi, ini, D);
  const m = [];
  for (const [c, s0] of Object.entries(series)) {
    const s = s0.filter((x) => x[0] <= lim); if (s.length < 150) continue;
    const last = s.at(-1); if (last[0] < recente || s[0][0] > d3.toISOString().slice(0, 10)) continue;
    if (last[3] < 100 || last[2] < 100e6) continue;
    const em = (d) => { let r = s[0]; for (const x of s) { if (x[0] <= d) r = x; else break; } return r; };
    const q12 = em(ini), q6 = em(seis);
    const w = s.filter((x) => x[0] >= q12[0]).map((x) => x[1]);
    let salto = false, lr = [], pico = w[0], mdd = 0;
    for (let i = 1; i < w.length; i++) { const g = w[i] / w[i - 1]; if (g > 1.2 || g < 0.7) { salto = true; break; } lr.push(Math.log(g)); pico = Math.max(pico, w[i]); mdd = Math.min(mdd, w[i] / pico - 1); }
    if (salto || lr.length < 100) continue;
    const mu = lr.reduce((a, b) => a + b, 0) / lr.length, vol = Math.sqrt(lr.reduce((a, b) => a + (b - mu) ** 2, 0) / (lr.length - 1)) * Math.sqrt(252);
    const cat = cad[c].cat;
    if (cat === "Multimercado" && vol < 0.01) continue;     // multimercado com cara de CDI
    const r12 = last[1] / q12[1] - 1;
    m.push({ c, cat, r12, r6: last[1] / q6[1] - 1, vol, mdd, pl: last[2], cot: last[3], sharpe: (r12 - cdi12) / Math.max(vol, 0.0025) });
  }
  const cats = {};
  const grupos = {}; for (const x of m) (grupos[x.cat] ||= []).push(x);
  for (const [cat, g] of Object.entries(grupos)) {
    const ps = pctRank(g.map((x) => x.sharpe)), pr = pctRank(g.map((x) => x.r12)), pm = pctRank(g.map((x) => x.mdd)), pp = pctRank(g.map((x) => Math.log(x.pl)));
    g.forEach((x, i) => (x.nota = 0.35 * ps[i] + 0.30 * pr[i] + 0.20 * pm[i] + 0.15 * pp[i]));
    cats[cat] = { n: g.length, top: g.sort((a, b) => b.nota - a.nota).slice(0, 10).map((x) => [cad[x.c].nome.slice(0, 70), cad[x.c].gestor.slice(0, 30), x.c,
      cad[x.c].anb.replace("Renda Fixa", "RF"), r2(x.r12 * 100), r2(x.r6 * 100), r2(x.vol * 100), r2(x.mdd * 100), r2(x.sharpe), Math.round(x.pl / 1e6), x.cot, r2(x.nota, 1)]) };
  }
  return { data: D, cdi12: r2(cdi12 * 100), cols: ["nome", "gestor", "cnpj", "anbima", "ret12", "ret6", "vol", "mdd", "sharpe", "pl_mi", "cotistas", "nota"], cats };
}
export function ultimaCotaFundo(ctx, cnpj) { return ctx.fundos.series[cnpj]?.at(-1)?.[0] || ""; }
export function cotaFundoEm(ctx, cnpj, D) {
  if (cnpj.startsWith("TD:")) return nivelTesouroEm(ctx.tesouro, cnpj, D);      // título do Tesouro (líquido de custódia)
  const s = ctx.fundos.series[cnpj]; if (!s) return NaN; let r = NaN; for (const x of s) { if (x[0] <= D) r = x[1]; else break; } return r; }

// ------------------------------------------------------------------ GRAVA A PASTA DE DADOS DE D
const csvTxt = (cols, rows) => [cols.join(";"), ...rows.map((r) => cols.map((c) => (r[c] === undefined || r[c] === null || (typeof r[c] === "number" && !ok(r[c])) ? "" : typeof r[c] === "number" ? +r[c].toFixed(6) : r[c])).join(";"))].join("\n") + "\n";
export function gravarDados(ctx, D, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const a = acoesEm(ctx, D);
  fs.writeFileSync(path.join(dir, "acoes.csv"), csvTxt(["papel", "setor", "cot", "pl", "pvp", "dy", "dy_idiv", "evebit", "evebitda", "mebit", "mliq", "lcorr", "roic", "roe", "liq2m_mil", "pl_mil", "divliq_pl", "cresc5a", "mom", "vol12", "anos_lucro", "roe_dp", "lucro_cresc", "dpa3", "meses_prov12"], a.linhas));
  fs.writeFileSync(path.join(dir, "fundamentos.csv"), csvTxt(["ticker", "cnpj", "exercicio", "fscore", "fscore_max", "altman_z", "divliq_ebitda", "roa"], a.fund));
  fs.writeFileSync(path.join(dir, "negociacao.csv"), csvTxt(["ticker", "presenca", "vol_medio_mi", "preco_medio", "fech_ultimo"], a.negs));
  fs.writeFileSync(path.join(dir, "smll.txt"), a.smll.join("\n") + "\n");
  // BDRs de empresas (balanços da SEC): mesmas colunas das ações
  const bd = bdrsEm(ctx, D);
  fs.writeFileSync(path.join(dir, "bdrs.csv"), csvTxt(["papel", "setor", "cot", "pl", "pvp", "dy", "dy_idiv", "evebit", "evebitda", "mebit", "mliq", "lcorr", "roic", "roe", "liq2m_mil", "pl_mil",
    "divliq_pl", "cresc5a", "mom", "vol12", "anos_lucro", "roe_dp", "lucro_cresc", "dpa3", "ticker_us", "nome"], bd));
  const f = fiisEm(ctx, D);
  fs.writeFileSync(path.join(dir, "fiis.csv"), csvTxt(["papel", "setor", "cot", "liq_mil", "pvp", "dy12", "dy12med", "pl_mi", "ativos", "vol", "cotistas", "tx_gestao", "tx_adm", "mom"], f.fiis));
  fs.writeFileSync(path.join(dir, "fii_cvm.csv"), csvTxt(["ticker", "cotistas", "tx_adm_12m", "meses", "pct_imoveis", "pct_recebiveis", "pct_fii", "dy_mes", "vacancia", "inadimplencia", "concentracao", "n_imoveis_cvm"], f.cvm));
  if (fs.existsSync("dados/fii_segmentos.csv")) fs.copyFileSync("dados/fii_segmentos.csv", path.join(dir, "fii_segmentos.csv"));
  fs.writeFileSync(path.join(dir, "fundos_top.json"), JSON.stringify(fundosEm(ctx, D)));
  fs.writeFileSync(path.join(dir, "tesouro.json"), JSON.stringify({ data: D, titulos: referenciasEm(ctx.tesouro || {}, D) }));
  // ETFs: base manual (taxa, PL) + liquidez e preço em D
  const neg3 = negociacao(ctx.painel, D, 3);
  const base = fs.readFileSync("dados/etfs_base.csv", "utf8").trim().split(/\r?\n/);
  fs.writeFileSync(path.join(dir, "etfs.csv"), [base[0] + ";preco", ...base.slice(1).map((l) => { const v = l.replace(/&amp;/g, "&").split(";");
    v[5] = "R$ " + (neg3[v[0]] ? (neg3[v[0]].vol_dia / 1e6).toFixed(2).replace(".", ",") : "0,00"); while (v.length < 8) v.push("");
    v[8] = precoEm(ctx.painel[v[0]], D) || ""; return v.join(";"); })].join("\n") + "\n");
  return { acoes: a.linhas.length, fiis: f.fiis.length, smll: a.smll.length, bdrs: bd.length };
}
