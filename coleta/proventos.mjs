// Proventos em dinheiro (dividendos, JCP, rendimentos) das empresas listadas — API pública da B3.
// uso: node coleta/proventos.mjs [arquivo com tickers, um por linha]
//   sem arquivo: usa os tickers com volume relevante no COTAHIST em cache/ (inclui empresas que saíram da bolsa)
// Saída: dados/proventos.csv  (ticker;data_com;valor;tipo)  — valor por ação, em R$; data_com = último dia "com" direito.
// Ações ON -> final 3; PN -> 4; PNA -> 5; PNB -> 6; UNT -> 11 (o ticker exato é conferido no COTAHIST).
import fs from "node:fs";
import path from "node:path";

const API = "https://sistemaswebb3-listados.b3.com.br/listedCompaniesProxy/CompanyCall";
const q = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
let erros = 0;
async function get(url) {
  // a B3 limita requisições seguidas: tenta até 6 vezes com espera crescente (2, 4, 8, 16, 30 s)
  for (let t = 1; t <= 6; t++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (r.ok) return await r.json(); throw new Error("HTTP " + r.status); }
    catch (e) { erros++; if (t === 6) throw e; await espera(Math.min(30000, 2000 * 2 ** (t - 1))); }
  }
}

// 1) universo de tickers
let tickers;
if (process.argv[2]) tickers = new Set(fs.readFileSync(process.argv[2], "utf8").split(/\s+/).filter(Boolean));
else {
  const { painelPrecos } = await import("../motor/pit.mjs");
  const painel = await painelPrecos();                // cria cache/precos.json a partir do COTAHIST se preciso
  const vol = {};
  for (const [cod, s] of Object.entries(painel)) if (/^[A-Z0-9]{4}(3|4|5|6|11)$/.test(cod)) for (const x of s) vol[cod] = (vol[cod] || 0) + x[2];
  // volume total no período >= R$ 100 mi (~R$ 200 mil/dia): suficiente para entrar em algum filtro de liquidez
  tickers = new Set(Object.entries(vol).filter(([, v]) => v >= 1e8).map(([t]) => t));
}
const empresas = new Set([...tickers].map((t) => t.slice(0, 4)));
console.log(`${tickers.size} tickers, ${empresas.size} empresas`);

// 2) emissor (4 letras) -> nome de pregão, pela lista de empresas da B3
const nomePregao = {};
for (let p = 1; ; p++) {
  const j = await get(`${API}/GetInitialCompanies/${q({ language: "pt-br", pageNumber: p, pageSize: 120 })}`);
  for (const c of j.results || []) if (c.issuingCompany && !nomePregao[c.issuingCompany]) nomePregao[c.issuingCompany] = c.tradingName.trim();
  if (p >= (j.page?.totalPages || 0)) break;
}

// 3) proventos de cada empresa
const SUF = { ON: ["3"], PN: ["4"], PNA: ["5"], PNB: ["6"], PNC: ["7"], UNT: ["11"] };
const CLASSE = { ACNOR: "3", ACNPR: "4", ACNPA: "5", ACNPB: "6", ACNPC: "7", CDAM: "11" };
const recente = new Date(Date.now() - 5 * 365 * 864e5).toISOString().slice(0, 10);
// proventos de uma empresa: busca por nome (histórico longo) + complemento pelo código do emissor (~12 meses)
async function coletar(e) {
  const out = []; let falhou = false;
  const nome = nomePregao[e];
  if (nome) try {
    // a API não encontra nomes com "/" (ex.: "AMBEV S/A"): tenta o nome original, depois sem "S/A", "S.A." e símbolos
    const limpo = nome.replace(/\bS\s*[/.]?\s*A\.?$/i, "").replace(/[/.]/g, " ").replace(/\s+/g, " ").trim();
    let alvo = null;
    for (const cand of [...new Set([nome, limpo, limpo.split(" ")[0]])]) {
      const t = await get(`${API}/GetListedCashDividends/${q({ language: "pt-br", pageNumber: 1, pageSize: 1, tradingName: cand })}`);
      if (t.page?.totalRecords > 0) { alvo = cand; break; }
    }
    for (let p = 1; alvo; p++) {
      const j = await get(`${API}/GetListedCashDividends/${q({ language: "pt-br", pageNumber: p, pageSize: 120, tradingName: alvo })}`);
      for (const r of j.results || []) {
        const data = (r.lastDatePriorEx || "").split("/").reverse().join("-");
        const valor = Number(String(r.valueCash).replace(/\./g, "").replace(",", "."));
        if (!data || !(valor > 0)) continue;
        for (const s of SUF[(r.typeStock || "").trim().toUpperCase()] || []) if (tickers.has(e + s)) out.push([e + s, data, valor, (r.corporateAction || "").trim()].join(";"));
      }
      if (p >= (j.page?.totalPages || 0)) break;
      await espera(250);
    }
    // homônimo antigo (ex.: "KLABIN" só com registros de 2001): nenhum registro dos últimos 5 anos -> é outra empresa
    if (out.length && !out.some((l) => l.split(";")[1] >= recente)) out.length = 0;
  } catch { falhou = true; }
  try {
    const j = await get(`${API}/GetListedSupplementCompany/${q({ issuingCompany: e, language: "pt-br" })}`);
    const x = Array.isArray(j) ? j[0] : j;
    for (const r of x?.cashDividends || []) {
      const m = /^BR([A-Z0-9]{4})(ACNOR|ACNPR|ACNPA|ACNPB|ACNPC|CDAM)/.exec(r.isinCode || r.assetIssued || "");
      if (!m) continue;
      const t = m[1] + CLASSE[m[2]], data = (r.lastDatePrior || "").split("/").reverse().join("-");
      const valor = Number(String(r.rate).replace(/\./g, "").replace(",", "."));
      if (tickers.has(t) && data && valor > 0) out.push([t, data, valor, (r.label || "").trim()].join(";"));
    }
  } catch { falhou = true; }
  return { out, falhou };
}
const todas = []; let falhas = [];
for (const e of empresas) { const r = await coletar(e); todas.push(...r.out); if (r.falhou) falhas.push(e); await espera(300); }
// FIIs: rendimentos dos últimos ~12 meses pela API de fundos da B3 (valor por cota e data com). Junta com o histórico já guardado.
const fiis = [...new Set([...tickers].filter((t) => /11$/.test(t)))];
const fiiTickers = new Set();
{ const { painelPrecos } = await import("../motor/pit.mjs"); const pn = await painelPrecos();
  const lim = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10).replace(/-/g, "");
  for (const [cod, s] of Object.entries(pn)) if (/^[A-Z]{4}11$/.test(cod) && s.at(-1)?.[0] >= lim) fiiTickers.add(cod); }
let nFii = 0;
for (const t of fiiTickers) {
  try {
    const j = await get(`https://sistemaswebb3-listados.b3.com.br/fundsProxy/fundsCall/GetListedSupplementFunds/${q({ identifierFund: t.slice(0, 4), typeFund: 7 })}`);
    for (const r of j?.cashDividends || []) {
      const data = (r.lastDatePrior || "").split("/").reverse().join("-"), valor = Number(String(r.rate).replace(/\./g, "").replace(",", "."));
      if (data && valor > 0 && /RENDIMENTO|AMORTIZA/i.test(r.label || "RENDIMENTO")) { todas.push([t, data, valor, (r.label || "RENDIMENTO").trim()].join(";")); nFii++; }
    }
  } catch { /* fundo sem dados na B3 */ }
  await espera(250);
}
console.log(`FIIs: ${nFii} rendimentos de ${fiiTickers.size} fundos (B3, ~12 meses)`);
// segunda rodada, mais devagar, para quem falhou por limite de requisições
if (falhas.length) {
  console.log(`repetindo ${falhas.length} empresa(s) com falha…`); await espera(20000);
  const ainda = [];
  for (const e of falhas) { const r = await coletar(e); todas.push(...r.out); if (r.falhou) ainda.push(e); await espera(1500); }
  falhas = ainda;
}
// junta com o arquivo anterior (provento já pago não some) e remove duplicados
const arq = path.join("dados", "proventos.csv");
const anteriores = fs.existsSync(arq) ? fs.readFileSync(arq, "utf8").trim().split(/\r?\n/).slice(1) : [];
const vistos = new Map();
for (const l of [...todas, ...anteriores]) { const [t, d, v] = l.split(";"); if (!t || !d) continue; const k = `${t};${d};${(+v).toFixed(6)}`; if (!vistos.has(k)) vistos.set(k, l); }
const linhas = ["ticker;data_com;valor;tipo", ...[...vistos.values()].sort()];
fs.writeFileSync(arq, linhas.join("\n") + "\n");
const comDados = new Set(linhas.slice(1).map((l) => l.slice(0, 4)));
console.log(`proventos: ${linhas.length - 1} registros (${todas.length} nesta coleta) de ${comDados.size} empresas; requisições com erro: ${erros}; empresas sem resposta: ${falhas.length}${falhas.length ? " (" + falhas.slice(0, 10).join(", ") + ")" : ""}`);
const st = fs.existsSync("dados/status.json") ? JSON.parse(fs.readFileSync("dados/status.json", "utf8")) : {};
st.proventos = { ok: falhas.length < empresas.size * 0.1, data: new Date().toISOString().slice(0, 10), registros: linhas.length - 1, empresas: comDados.size, sem_resposta: falhas.length };
fs.writeFileSync("dados/status.json", JSON.stringify(st, null, 1));
