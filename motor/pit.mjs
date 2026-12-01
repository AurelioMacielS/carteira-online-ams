// Motor "ponto no tempo" (point-in-time): reconstrói, para qualquer data D, os dados que existiam até D.
//  - preços e negociação: COTAHIST da B3 (cache/cotahist_*)
//  - demonstrações: ITR/DFP da CVM, só documentos ENTREGUES até D (DT_RECEB), na última versão entregue até D
//  - proventos: dados/proventos.csv (data com <= D)
// É usado pelo backtest e pela atualização mensal, para que os dois sigam exatamente a mesma metodologia.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { eventosCvm } from "./eventos_cvm.mjs";

export const CACHE = "cache";
const arquivos = (pasta, re) => (fs.existsSync(pasta) ? fs.readdirSync(pasta).filter((f) => re.test(f)).map((f) => path.join(pasta, f)) : []);
async function* linhas(f, enc = "latin1") {
  const rl = readline.createInterface({ input: fs.createReadStream(f, { encoding: enc }), crlfDelay: Infinity });
  for await (const l of rl) yield l;
}
export const num = (v) => (v === undefined || v === "" || v === null ? NaN : Number(v));
export const ok = Number.isFinite;

// ------------------------------------------------------------------ PREÇOS (COTAHIST)
// Painel: ticker -> [{d:"YYYYMMDD", f:fechamento, v:volume R$, q:quantidade}] em ordem de data.
// Guardado em cache/precos.json para não reler ~1 GB de texto a cada execução.
const CODBDI = new Set(["02", "12", "14", "34"]);    // lote-padrão, FII, ETF/certificados, BDR (código 34 desde nov/2022; antes vinham como 02)
// Painel de preços: COTAHIST ajustado + índice IFIX oficial da B3 (dados/ifix.csv, coleta/indices.mjs) como a série "IFIX"
export async function painelPrecos(op = {}) {
  const painel = await painelCotahist(op);
  const ifix = lerIfix();
  if (ifix.length) painel.IFIX = ifix;
  const bdrx = lerIfix("dados/bdrx.csv");               // índice de BDRs da B3 (referência dos BDRs)
  if (bdrx.length) painel.BDRX = bdrx;
  return painel;
}
export function lerIfix(arq = "dados/ifix.csv") {
  if (!fs.existsSync(arq)) return [];
  return fs.readFileSync(arq, "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(";")).filter(([, v]) => +v > 0)
    .map(([d, v]) => [d.replace(/-/g, ""), Number(v), 0, 0]).sort((x, y) => (x[0] < y[0] ? -1 : 1));
}
async function painelCotahist({ refazer = false } = {}) {
  // a assinatura inclui o Formulário de Referência (eventos societários oficiais): FRE novo refaz o ajuste dos preços
  const pastas = fs.existsSync(CACHE) ? fs.readdirSync(CACHE).filter((f) => /^(cotahist_(m)?\d{4,6}|fre_\d{4})$/.test(f)).map((f) => path.join(CACHE, f)) : [];
  const assinatura = "ajuste-v3|" + pastas.map((p) => p + ":" + (fs.existsSync(path.join(p, ".ok")) ? fs.statSync(path.join(p, ".ok")).mtimeMs : 0)).sort().join("|");
  const arq = path.join(CACHE, "precos.json");
  if (!refazer && fs.existsSync(arq)) {
    const j = JSON.parse(fs.readFileSync(arq, "utf8"));
    if (j.assinatura === assinatura) return j.painel;
  }
  const visto = new Set(), painel = {};
  for (const p of pastas.filter((x) => /cotahist/.test(x)).sort()) {
    for (const f of arquivos(p, /\.txt$/i)) {
      for await (const l of linhas(f)) {
        if (!l.startsWith("01") || l.slice(24, 27) !== "010" || !CODBDI.has(l.slice(10, 12))) continue;
        const d = l.slice(2, 10), cod = l.slice(12, 24).trim(), k = d + cod;
        if (visto.has(k)) continue;                    // arquivo anual e mensal se sobrepõem
        visto.add(k);
        (painel[cod] ||= []).push([d, Number(l.slice(108, 121)) / 100, Number(l.slice(170, 188)) / 100, Number(l.slice(152, 170))]);
      }
    }
  }
  for (const s of Object.values(painel)) s.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const eventos = ajustarEventos(painel, await eventosCvm(CACHE));
  fs.writeFileSync(arq, JSON.stringify({ assinatura, painel, eventos }));
  return painel;
}
// Desdobramentos/grupamentos: o COTAHIST não ajusta preços. Um salto diário de preço (x < 0,6 ou > 1,6) acompanhado de
// salto inverso na quantidade negociada (mediana de 10 pregões antes/depois) é tratado como evento societário:
// os preços anteriores são multiplicados pelo fator e as quantidades divididas (o volume em R$ não muda).
// Antes disso, os eventos oficiais da CVM (inclusive bonificações pequenas, como 10%): a data ex de cada um é o primeiro
// pregão, do dia seguinte à aprovação até 180 dias depois, em que o preço salta na proporção do evento (tolerância até 5%).
export function ajustarEventos(painel, cvm = {}) {
  const eventos = {};
  let nCvm = 0, semData = 0;
  const dia = (iso, delta) => new Date(Date.parse(iso) + delta * 864e5).toISOString().slice(0, 10).replace(/-/g, "");
  for (const [t, lista] of Object.entries(cvm)) {
    const s = painel[t]; if (!s?.length) continue;
    for (const { aprov, k } of lista) {
      const ini = dia(aprov, 1), fim = dia(aprov, 180), tol = Math.min(0.05, 0.5 * Math.abs(1 - 1 / k));
      const i = s.findIndex((x, j) => j > 0 && x[0] >= ini && x[0] <= fim && s[j - 1][1] > 0 && Math.abs((x[1] / s[j - 1][1]) * k - 1) < tol);
      if (i < 0 || (eventos[t] || []).some(([d]) => d === s[i][0])) { if (s.some((x) => x[0] >= ini && x[0] <= fim)) semData++; continue; }
      const f = 1 / k;                                         // fator aplicado ao preço anterior
      for (let j = 0; j < i; j++) { s[j][1] *= f; s[j][3] /= f; }
      (eventos[t] ||= []).push([s[i][0], f]); nCvm++;
    }
  }
  if (nCvm || semData) console.log(`eventos societários (CVM): ${nCvm} aplicados; ${semData} sem salto de preço correspondente`);
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] || 0; };
  const NICE = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 100];
  // dias de mercado agitado (BOVA11 com variação > 6% no dia): quedas fortes nesses dias são reais, não desdobramentos
  // (ex.: 26/10/2026, BOVA11 −14,5% e várias small caps −50% com volume 3–6x maior)
  const agitado = new Set();
  const bv = painel.BOVA11 || [];
  for (let i = 1; i < bv.length; i++) if (Math.abs(bv[i][1] / bv[i - 1][1] - 1) > 0.06) agitado.add(bv[i][0]);
  for (const [t, s] of Object.entries(painel)) {
    for (let i = 1; i < s.length; i++) {
      const g = s[i][1] / s[i - 1][1];
      if (!(g < 0.6 || g > 1.6) || !(s[i - 1][1] > 0) || agitado.has(s[i][0])) continue;
      const qa = med(s.slice(Math.max(0, i - 10), i).map((x) => x[3])), qd = med(s.slice(i, i + 10).map((x) => x[3]));
      if (!(qa > 0 && qd > 0)) continue;
      const qr = qd / qa, k = 1 / g;                          // desdobramento: k > 1 e quantidade sobe ~k vezes
      const coerente = k > 1 ? qr >= k ** 0.6 : qr <= k ** 0.6;
      if (!coerente) continue;
      // o fator precisa ser uma proporção usual (2:1, 10:1, ...); salto "quebrado" com volume alto é movimento de mercado
      const kk = k > 1 ? k : 1 / k, nice = NICE.find((n) => Math.abs(kk / n - 1) < 0.05);
      if (!nice) continue;
      const f = k > 1 ? 1 / nice : nice;                       // fator aplicado ao preço anterior
      for (let j = 0; j < i; j++) { s[j][1] *= f; s[j][3] /= f; }
      (eventos[t] ||= []).push([s[i][0], f]);
    }
  }
  for (const l of Object.values(eventos)) l.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return eventos;
}
export function eventosSocietarios() {
  const arq = path.join(CACHE, "precos.json");
  return fs.existsSync(arq) ? JSON.parse(fs.readFileSync(arq, "utf8")).eventos || {} : {};
}
// proventos por ação anteriores a um desdobramento ficam na mesma base dos preços ajustados
export function ajustarProventos(prov, eventos) {
  for (const [t, lista] of Object.entries(prov)) {
    const ev = eventos[t]; if (!ev) continue;
    for (const p of lista) for (const [d, f] of ev) if (p[0] < `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`) p[1] *= f;
  }
  return prov;
}
export function lerCotahist() {     // usado por coleta/proventos.mjs (sem painel pronto, lê o cache json)
  const arq = path.join(CACHE, "precos.json");
  if (!fs.existsSync(arq)) throw new Error("rode antes: node backtest/preparar.mjs");
  const { painel } = JSON.parse(fs.readFileSync(arq, "utf8"));
  const out = [];
  for (const [cod, s] of Object.entries(painel)) for (const [d, f, v] of s) out.push({ cod, d, f, vol: v });
  return out;
}
const ymd = (iso) => iso.replace(/-/g, "");
// soma meses a uma data ISO sem estourar o fim do mês (31/03 − 1 mês = 28/02, não 03/03)
export function addMeses(D, m) {
  const [a, b, d] = D.split("-").map(Number), t = new Date(Date.UTC(a, b - 1 + m, 1));
  const ult = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, ult)); return t.toISOString().slice(0, 10);
}
// último fechamento até D (inclusive)
export function precoEm(serie, D) {
  if (!serie) return NaN;
  const k = ymd(D); let lo = 0, hi = serie.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (serie[m][0] <= k) { r = m; lo = m + 1; } else hi = m - 1; }
  return r >= 0 ? serie[r][1] : NaN;
}
// negociação numa janela [D - meses, D]: presença, volume médio diário (R$), preço médio, desvio-padrão anualizado
export function negociacao(painel, D, meses = 3) {
  const fim = ymd(D), ini = ymd(addMeses(D, -meses));
  const pregoes = new Set();
  for (const t of ["BOVA11", "PETR4", "VALE3", "ITUB4"]) for (const r of painel[t] || []) if (r[0] > ini && r[0] <= fim) pregoes.add(r[0]);
  const n = pregoes.size || 1, out = {};
  for (const [t, s] of Object.entries(painel)) {
    let dias = 0, vol = 0, qtd = 0;
    for (let i = s.length - 1; i >= 0 && s[i][0] > ini; i--) if (s[i][0] <= fim) { dias++; vol += s[i][2]; qtd += s[i][3]; }
    if (dias) out[t] = { presenca: dias / n, vol_dia: vol / n, preco_medio: qtd ? vol / qtd : 0 };
  }
  return out;
}
export function volatilidade(serie, D, meses = 12) {
  const fim = ymd(D), ini = ymd(addMeses(D, -meses)), r = [];
  let ant = null;
  for (const x of serie || []) { if (x[0] <= ini || x[0] > fim) continue; if (ant) r.push(Math.log(x[1] / ant)); ant = x[1]; }
  if (r.length < 40) return NaN;
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  return Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1)) * Math.sqrt(252) * 100;
}

// ------------------------------------------------------------------ DEMONSTRAÇÕES (CVM ITR/DFP)
const CONTAS = new Set(["1", "1.01", "1.01.01", "1.01.02", "2.01", "2.01.04", "2.02", "2.02.01", "2.03", "2.03.04", "2.03.05", "2.03.09",
  "3.01", "3.03", "3.05", "3.11", "3.11.01", "6.01", "7.04.01"]);
const RE_PL = /^Patrim[ôo]nio L[íi]quido( Consolidado)?$/i;
const RE_LL = /^Lucro( ou |\/)Preju[íi]zo L[íi]quido( Consolidado)? do Per[íi]odo$|^Lucro\/Preju[íi]zo Consolidado do Per[íi]odo$/i;
// Documentos por CNPJ: [{tipo, ref:"YYYY-MM-DD", versao, receb:"YYYY-MM-DD", ult:{conta:valor}, pen:{...}, acoes, escala}]
export async function demonstracoes() {
  const arq = path.join(CACHE, "demonstracoes.json");
  const pastas = fs.existsSync(CACHE) ? fs.readdirSync(CACHE).filter((f) => /^(itr|dfp|fre)_\d{4}$/.test(f)) : [];
  const assinatura = pastas.map((p) => p + ":" + fs.statSync(path.join(CACHE, p, ".ok")).mtimeMs).sort().join("|");
  if (fs.existsSync(arq)) { const j = JSON.parse(fs.readFileSync(arq, "utf8")); if (j.assinatura === assinatura) return j.docs; }
  const docs = {};                                   // chave: cnpj|tipo|ref|versao
  const get = (cnpj, tipo, ref, versao) => (docs[`${cnpj}|${tipo}|${ref}|${versao}`] ||= { cnpj, tipo, ref, versao: Number(versao), ult: {}, pen: {}, receb: null });
  for (const pasta of pastas.filter((p) => !p.startsWith("fre")).sort()) {
    const tipo = pasta.slice(0, 3).toUpperCase(), ano = pasta.slice(4), dir = path.join(CACHE, pasta), pre = `${tipo.toLowerCase()}_cia_aberta`;
    // índice: data de entrega de cada versão
    for await (const l of linhas(path.join(dir, `${pre}_${ano}.csv`))) {
      const v = l.split(";"); if (v[0] === "CNPJ_CIA") continue;
      get(v[0], tipo, v[1], v[2]).receb = v[7]; get(v[0], tipo, v[1], v[2]).nome = v[3]; get(v[0], tipo, v[1], v[2]).cvm = v[4];
    }
    for (const cons of ["ind", "con"]) {                // consolidado sobrescreve individual
      for (const dem of ["BPA", "BPP", "DRE", "DFC_MI", "DVA"]) {
        const f = path.join(dir, `${pre}_${dem}_${cons}_${ano}.csv`); if (!fs.existsSync(f)) continue;
        let h = null;
        for await (const l of linhas(f)) {
          const v = l.split(";"); if (!h) { h = Object.fromEntries(v.map((c, i) => [c, i])); continue; }
          const cd = v[h.CD_CONTA], ds = v[h.DS_CONTA];
          let conta = CONTAS.has(cd) ? cd : null;
          if (!conta && /^2\.\d\d$/.test(cd) && RE_PL.test(ds)) conta = "PL";
          if (!conta && /^3\.\d\d$/.test(cd) && RE_LL.test(ds)) conta = "LL";
          if (cd === "2.03" && RE_PL.test(ds)) conta = "2.03";
          if (!conta) continue;
          // DRE/DFC/DVA do ITR: só o acumulado do ano (início em 1º de janeiro)
          if (h.DT_INI_EXERC !== undefined && tipo === "ITR" && !/-01-01$/.test(v[h.DT_INI_EXERC])) continue;
          const doc = get(v[h.CNPJ_CIA], tipo, v[h.DT_REFER], v[h.VERSAO]);
          const per = /^.LTIMO/i.test(v[h.ORDEM_EXERC]) ? "ult" : "pen";
          const esc = v[h.ESCALA_MOEDA] === "UNIDADE" ? 1 / 1000 : 1;   // tudo em R$ mil
          doc[per][conta] = Number(v[h.VL_CONTA]) * esc;
          if (conta === "2.03") doc[per].PL = doc[per]["2.03"];
          if (conta === "3.11") doc[per].LL = doc[per]["3.11"];
        }
      }
      const fc = path.join(dir, `${pre}_composicao_capital_${ano}.csv`);
      if (fs.existsSync(fc)) {
        let h = null;
        for await (const l of linhas(fc)) {
          const v = l.split(";"); if (!h) { h = Object.fromEntries(v.map((c, i) => [c, i])); continue; }
          const doc = get(v[h.CNPJ_CIA], tipo, v[h.DT_REFER], v[h.VERSAO]);
          doc.acoes = Number(v[h.QT_ACAO_TOTAL_CAP_INTEGR]) - Number(v[h.QT_ACAO_TOTAL_TESOURO] || 0);
        }
      }
    }
  }
  // antes de 2020 o ITR/DFP não traz a composição do capital: usa o capital integralizado do Formulário de Referência,
  // pela data de aprovação (o ato societário é público), a última aprovada até a data de referência do documento
  const fre = {};
  for (const pasta of fs.readdirSync(CACHE).filter((f) => /^fre_\d{4}$/.test(f)).sort()) {
    const f = path.join(CACHE, pasta, `fre_cia_aberta_capital_social_${pasta.slice(4)}.csv`); if (!fs.existsSync(f)) continue;
    let h = null;
    for await (const l of linhas(f)) {
      const v = l.split(";"); if (!h) { h = Object.fromEntries(v.map((c, i) => [c, i])); continue; }
      if (!/^Capital Integralizado$/i.test(v[h.Tipo_Capital]) || !v[h.Data_Autorizacao_Aprovacao]) continue;
      const q = Number(v[h.Quantidade_Total_Acoes]); if (q > 0) (fre[v[h.CNPJ_Companhia]] ||= {})[v[h.Data_Autorizacao_Aprovacao]] = q;
    }
  }
  for (const d of Object.values(docs)) {
    if (d.acoes || !fre[d.cnpj]) continue;
    const ds = Object.keys(fre[d.cnpj]).filter((x) => x <= d.ref).sort();
    if (ds.length) { d.acoes = fre[d.cnpj][ds.at(-1)]; d.acoes_fonte = "FRE"; }
  }
  const porCnpj = {};
  for (const d of Object.values(docs)) if (d.receb) (porCnpj[d.cnpj] ||= []).push(d);
  for (const l of Object.values(porCnpj)) l.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : a.versao - b.versao));
  fs.writeFileSync(arq, JSON.stringify({ assinatura, docs: porCnpj }));
  return porCnpj;
}
// documentos conhecidos em D: para cada (tipo, ref), a maior versão entregue até D
export function docsEm(lista, D) {
  const m = {};
  for (const d of lista || []) if (d.receb <= D) { const k = d.tipo + d.ref; if (!m[k] || d.versao > m[k].versao) m[k] = d; }
  return Object.values(m).sort((a, b) => (a.ref < b.ref ? -1 : 1));
}

// ------------------------------------------------------------------ INDICADORES DA EMPRESA EM D
const FLUXO = ["3.01", "3.03", "3.05", "3.11", "3.11.01", "LL", "6.01", "7.04.01"];
export function indicadoresEmpresa(lista, D) {
  const ds = docsEm(lista, D);
  if (!ds.length) return null;
  const ult = ds[ds.length - 1];
  const dfps = ds.filter((d) => d.tipo === "DFP");
  const dfp = dfps.at(-1);
  // TTM: DFP -> anual; ITR -> acumulado do ano + DFP anterior − mesmo período do ano anterior (coluna PENÚLTIMO do ITR)
  const ttm = {};
  for (const c of FLUXO) {
    if (ult.tipo === "DFP") ttm[c] = ult.ult[c];
    else if (dfp && dfp.ref.slice(0, 4) === String(Number(ult.ref.slice(0, 4)) - 1)) ttm[c] = (ult.ult[c] ?? NaN) + (dfp.ult[c] ?? NaN) - (ult.pen[c] ?? NaN);
    else ttm[c] = NaN;
  }
  if (!ok(ttm.LL) && ok(ttm["3.11"])) ttm.LL = ttm["3.11"];
  // padrão de mercado (P/L, P/VP, ROE): lucro e patrimônio ATRIBUÍDOS AOS CONTROLADORES, sem a parte dos minoritários
  ttm.LLc = ok(ttm["3.11.01"]) && ttm["3.11.01"] !== 0 ? ttm["3.11.01"] : ttm.LL;
  const b = { ...ult.ult };                           // balanço mais recente
  const plTot = b.PL ?? b["2.03"];
  b.PLc = ok(b["2.03.09"]) && ok(plTot) ? plTot - b["2.03.09"] : plTot;
  const acoes = ult.acoes || dfp?.acoes;
  // crescimento da receita: CAGR entre o DFP mais recente e o de 5 anos antes (ou o mais antigo disponível, mínimo 3)
  let cresc = NaN;
  if (dfp) {
    const ano = Number(dfp.ref.slice(0, 4));
    const ant = dfps.find((d) => Number(d.ref.slice(0, 4)) === ano - 5) || dfps.find((d) => Number(d.ref.slice(0, 4)) <= ano - 3);
    if (ant && dfp.ult["3.01"] > 0 && ant.ult["3.01"] > 0) cresc = ((dfp.ult["3.01"] / ant.ult["3.01"]) ** (1 / (Number(dfp.ref.slice(0, 4)) - Number(ant.ref.slice(0, 4)))) - 1) * 100;
  }
  // anuais (F-Score, Altman, Dív/EBITDA) com o DFP mais recente e o anterior, como no live
  const dfpAnt = dfps.find((d) => d.ref.slice(0, 4) === String(Number(dfp?.ref.slice(0, 4)) - 1));
  // consistência dos últimos 5 exercícios (DFP): anos com lucro, estabilidade do ROE e anos em que o lucro cresceu
  const anuais = dfps.slice(-5).map((d) => { const u = d.ult, ll = u["3.11.01"] || u["3.11"] || u.LL, pl = (u.PL ?? u["2.03"]) - (u["2.03.09"] || 0);
    return { ll, roe: pl > 0 && ok(ll) ? ll / pl * 100 : NaN }; });
  const roes = anuais.map((x) => x.roe).filter(ok);
  const dp = roes.length >= 3 ? Math.sqrt(roes.reduce((s, x) => s + (x - roes.reduce((a, b) => a + b, 0) / roes.length) ** 2, 0) / (roes.length - 1)) : NaN;
  const consist = anuais.length >= 3 ? { anos_lucro: anuais.filter((x) => x.ll > 0).length / anuais.length * 5, roe_dp: dp,
    lucro_cresc: anuais.slice(1).filter((x, i) => ok(x.ll) && ok(anuais[i].ll) && x.ll > anuais[i].ll).length / (anuais.length - 1) * 4 } : null;
  return { ult, dfp, ttm, b, acoes, cresc, consist, anual: dfp ? fundamentosAnuais(dfp.ult, dfp.pen, dfp.acoes, dfpAnt?.acoes) : null, nome: ult.nome, cvm: ult.cvm };
}

// Piotroski F-Score, Altman Z'' (emergentes) e Dívida líquida/EBITDA a partir de um exercício (u) e do anterior (p)
export function fundamentosAnuais(u, p, qtd, qtdAnt) {
  const div = (a, b) => (ok(a) && ok(b) && b !== 0 ? a / b : NaN);
  if (!u["1"] || !u["3.01"] || u["3.05"] === undefined) return null;
  const at = u["1"], atP = p["1"];
  const ll = u["3.11"] ?? u.LL, llP = p["3.11"] ?? p.LL;
  const roa = div(ll, at), roaP = div(llP, atP), cfo = div(u["6.01"], at);
  const alav = div(u["2.02.01"] ?? 0, at), alavP = div(p["2.02.01"] ?? 0, atP);
  const lc = div(u["1.01"], u["2.01"]), lcP = div(p["1.01"], p["2.01"]);
  const mb = div(u["3.03"], u["3.01"]), mbP = div(p["3.03"], p["3.01"]);
  const giro = div(u["3.01"], at), giroP = div(p["3.01"], atP);
  const testes = [roa > 0, cfo > 0, roa > roaP, cfo > roa, alav <= alavP, lc > lcP,
    qtd && qtdAnt ? qtd <= qtdAnt : null, mb > mbP, giro > giroP];
  const validos = testes.filter((t) => t !== null && t !== undefined);
  const passivo = (u["2.01"] || 0) + (u["2.02"] || 0);
  const z = 3.25 + 6.56 * div(u["1.01"] - u["2.01"], at) + 3.26 * div((u["2.03.04"] || 0) + (u["2.03.05"] || 0), at)
    + 6.72 * div(u["3.05"], at) + 1.05 * div(u["2.03"] ?? u.PL, passivo);
  const dl = (u["2.01.04"] || 0) + (u["2.02.01"] || 0) - (u["1.01.01"] || 0) - (u["1.01.02"] || 0);
  const ebitda = u["3.05"] + Math.abs(u["7.04.01"] || 0);
  return { fscore: validos.filter(Boolean).length, fscore_max: validos.length, altman_z: z, divliq_ebitda: ebitda > 0 ? dl / ebitda : NaN, roa: roa * 100 };
}

// ------------------------------------------------------------------ PROVENTOS
export function lerProventos(arq = "dados/proventos.csv") {
  const p = {};
  if (!fs.existsSync(arq)) return p;
  // 3º campo: true se for JCP (a B3 informa o valor bruto; o simulador desconta o IR retido na fonte)
  for (const l of fs.readFileSync(arq, "utf8").trim().split(/\r?\n/).slice(1)) { const [t, d, v, tipo] = l.split(";"); (p[t] ||= []).push([d, Number(v), /JRS CAP PROPRIO|JUROS/i.test(tipo || "")]); }
  return p;
}
// soma dos proventos com data com em (ini, fim]
export const somaProventos = (lista, ini, fim) => (lista || []).reduce((s, [d, v]) => (d > ini && d <= fim ? s + v : s), 0);
const diaAntes = (d) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
// retorno total de uma ação entre os fechamentos de D e F: preço + proventos com data com em [D, F)
// (quem tem a ação na data com recebe; o preço cai no pregão seguinte, "ex")
export function retornoTotal(p0, p1, proventos, D, F) {
  if (!(p0 > 0 && p1 > 0)) return NaN;
  return (p1 + somaProventos(proventos, diaAntes(D), diaAntes(F))) / p0 - 1;
}
