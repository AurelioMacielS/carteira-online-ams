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
// EMPRESAS=AAAA,BBBB: recoleta só esses emissores (o resto do arquivo é mantido); EMPRESAS=deslistadas: ver abaixo
const SO = process.env.EMPRESAS ? new Set(process.env.EMPRESAS.split(/[,\s]+/).filter(Boolean)) : null;
const empresas = new Set([...tickers].map((t) => t.slice(0, 4)).filter((e) => !SO || SO.has(e)));
console.log(`${tickers.size} tickers, ${empresas.size} empresas`);

// período em que cada ticker negociou e nome de pregão de cada época (campo NOMRES do COTAHIST: ex. "TRAN PAULIST" para TRPL4,
// "SUL AMERICA" para SULA11). Empresas que saíram da bolsa ou trocaram de código não estão na lista atual da B3; pelo nome
// antigo a API ainda devolve o histórico. Um provento só vale para o ticker se a data com cai no período em que ele negociou
// (± 45 dias), o que também descarta homônimos antigos.
const dia = (ymd, delta) => new Date(Date.parse(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`) + delta * 864e5).toISOString().slice(0, 10);
const periodo = {}, nomesCot = {};
{
  const { painelPrecos, CACHE } = await import("../motor/pit.mjs");
  const pn = await painelPrecos();
  // quem já negociava no primeiro ano baixado não tem início conhecido (o DY de 3 anos de 2012 usa proventos de 2009)
  const inicioPainel = (pn.BOVA11?.[0]?.[0] < (pn.PETR4?.[0]?.[0] || "9") ? pn.BOVA11[0][0] : pn.PETR4?.[0]?.[0]) || "19000101";
  for (const t of tickers) { const s = pn[t]; if (s?.length) periodo[t] = [s[0][0] <= dia(inicioPainel, 20).replace(/-/g, "") ? "19000101" : s[0][0], s.at(-1)[0]]; }
  const readline = (await import("node:readline")).default;
  for (const d of fs.readdirSync(CACHE).filter((f) => /^cotahist_\d{4}$/.test(f))) {
    for (const f of fs.readdirSync(path.join(CACHE, d)).filter((x) => /\.txt$/i.test(x))) {
      const rl = readline.createInterface({ input: fs.createReadStream(path.join(CACHE, d, f), "latin1"), crlfDelay: Infinity });
      for await (const l of rl) {
        if (!l.startsWith("01") || l.slice(24, 27) !== "010") continue;
        const t = l.slice(12, 24).trim(); if (!tickers.has(t)) continue;
        const nome = l.slice(27, 39).trim(); if (nome) (nomesCot[t.slice(0, 4)] ||= new Set()).add(nome);
      }
    }
  }
}
// emissores da mesma companhia (CNPJ) em épocas diferentes: TRPL e ISAE, por exemplo
const irmaos = {};
{ const { tickersPorCnpj } = await import("../motor/eventos_cvm.mjs");
  for (const ts of Object.values(await tickersPorCnpj())) { const es = new Set([...ts].map((t) => t.slice(0, 4))); for (const e of es) for (const x of es) (irmaos[e] ||= new Set()).add(x); } }
const negociava = (t, data) => periodo[t] && data >= dia(periodo[t][0], -45) && data <= dia(periodo[t][1], 45);

// 2) emissor (4 letras) -> nome de pregão, pela lista de empresas da B3
const nomePregao = {};
for (let p = 1; ; p++) {
  const j = await get(`${API}/GetInitialCompanies/${q({ language: "pt-br", pageNumber: p, pageSize: 120 })}`);
  for (const c of j.results || []) if (c.issuingCompany && !nomePregao[c.issuingCompany]) nomePregao[c.issuingCompany] = c.tradingName.trim();
  if (p >= (j.page?.totalPages || 0)) break;
}
// EMPRESAS=deslistadas: só os emissores fora da lista atual da B3 (empresas que saíram da bolsa ou trocaram de código)
if (SO?.has("deslistadas")) for (const e of [...tickers].map((t) => t.slice(0, 4))) if (!nomePregao[e]) empresas.add(e);

// 3) proventos de cada empresa
const SUF = { ON: ["3"], PN: ["4"], PNA: ["5"], PNB: ["6"], PNC: ["7"], UNT: ["11"] };
const CLASSE = { ACNOR: "3", ACNPR: "4", ACNPA: "5", ACNPB: "6", ACNPC: "7", CDAM: "11" };
// proventos de uma empresa: busca por nome (histórico longo) + complemento pelo código do emissor (~12 meses)
// PROVENTOS_RAPIDO=1 (atualização mensal): só a página de cada empresa listada (~12 meses, 1 consulta por empresa), juntando com o
// histórico já guardado em dados/proventos.csv. A busca completa por todos os nomes de pregão leva horas e fica para o workflow de backtest.
const RAPIDO = process.env.PROVENTOS_RAPIDO === "1";
async function coletar(e) {
  const out = []; let falhou = false;
  const nome = nomePregao[e];
  // nome atual (lista da B3) e nomes de pregão do COTAHIST (inclui empresas que saíram da bolsa)
  const nomes = [...new Set([nome, ...(nomesCot[e] || [])].filter(Boolean).map((n) => n.toUpperCase()))];
  if (!RAPIDO) {
    for (const nm of nomes) {
      // a API não encontra nomes com "/" (ex.: "AMBEV S/A"): tenta o nome original, depois sem "S/A", "S.A." e símbolos
      const limpo = nm.replace(/\bS\s*[/.]?\s*A\.?$/i, "").replace(/[/.]/g, " ").replace(/\s+/g, " ").trim();
      // todas as grafias que a API reconhece ("KLABIN S/A" não acha nada, "KLABIN S.A" acha 2000–2025, "KLABIN" acha só um
      // homônimo de 2001): junta o resultado de todas; o período de negociação do ticker descarta o que não é dele
      const cands = [...new Set([nm, nm.replace(/\//g, "."), nm.replace(/\//g, ""), limpo, nm === nome?.toUpperCase() ? limpo.split(" ")[0] : limpo])];
      for (const alvo of cands) try {
        const t = await get(`${API}/GetListedCashDividends/${q({ language: "pt-br", pageNumber: 1, pageSize: 1, tradingName: alvo })}`);
        if (!(t.page?.totalRecords > 0)) continue;
      for (let p = 1; ; p++) {
        const j = await get(`${API}/GetListedCashDividends/${q({ language: "pt-br", pageNumber: p, pageSize: 120, tradingName: alvo })}`);
        for (const r of j.results || []) {
          const data = (r.lastDatePriorEx || "").split("/").reverse().join("-");
          const valor = Number(String(r.valueCash).replace(/\./g, "").replace(",", "."));
          if (!data || !(valor > 0)) continue;
          // vale para o ticker (deste emissor ou de outro código da mesma companhia) que negociava na data com
          for (const s of SUF[(r.typeStock || "").trim().toUpperCase()] || [])
            for (const em of irmaos[e] || [e]) if (tickers.has(em + s) && negociava(em + s, data)) out.push([em + s, data, valor, (r.corporateAction || "").trim()].join(";"));
        }
        if (p >= (j.page?.totalPages || 0)) break;
        await espera(250);
      }
      } catch { falhou = true; }
    }
  }
  // complemento pelo código do emissor: só existe para quem está listado hoje (empresas que saíram da bolsa dão erro)
  if (nome) try {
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
// BDRs (dados/bdr_mapa.csv): dividendos dos últimos ~12 meses em R$ por BDR, pela página de cada emissor na B3
// (usados na rentabilidade mensal real; o backtest usa os dividendos da ação lá fora, que têm histórico longo)
let nBdr = 0;
if (fs.existsSync("dados/bdr_mapa.csv")) {
  const porEmissor = {};
  for (const l of fs.readFileSync("dados/bdr_mapa.csv", "utf8").trim().split(/\r?\n/).slice(1)) { const [bdr, e] = l.split(";"); (porEmissor[e] ||= []).push(bdr); }
  for (const [e, ts] of Object.entries(porEmissor)) {
    try {
      const j = await get(`${API}/GetListedSupplementCompany/${q({ issuingCompany: e, language: "pt-br" })}`);
      const x = Array.isArray(j) ? j[0] : j;
      for (const r of x?.cashDividends || []) {
        if (!/^BR[A-Z0-9]{4}BDR/.test(r.isinCode || r.assetIssued || "")) continue;
        const data = (r.lastDatePrior || "").split("/").reverse().join("-"), valor = Number(String(r.rate).replace(/\./g, "").replace(",", "."));
        if (data && valor > 0) for (const t of ts) { todas.push([t, data, valor, (r.label || "DIVIDENDO").trim()].join(";")); nBdr++; }
      }
    } catch { /* emissor sem página na B3 */ }
    await espera(250);
  }
  console.log(`BDRs: ${nBdr} dividendos de ${Object.keys(porEmissor).length} emissores (B3, ~12 meses)`);
}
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
// o filtro de período vale só para o que veio nesta coleta: o histórico guardado nunca é apagado (na atualização mensal o painel de
// preços tem só 2 anos, e um ticker que voltou a negociar, como NATU3 em 2025, perderia os proventos antigos)
const nNovos = todas.length;
for (const [j, l] of [...todas, ...anteriores].entries()) { const [t, d, v] = l.split(";"); if (!t || !d || (j < nNovos && periodo[t] && !negociava(t, d))) continue; const k = `${t};${d};${(+v).toFixed(6)}`; if (!vistos.has(k)) vistos.set(k, l); }
const linhas = ["ticker;data_com;valor;tipo", ...[...vistos.values()].sort()];
fs.writeFileSync(arq, linhas.join("\n") + "\n");
const comDados = new Set(linhas.slice(1).map((l) => l.slice(0, 4)));
console.log(`proventos: ${linhas.length - 1} registros (${todas.length} nesta coleta) de ${comDados.size} empresas; requisições com erro: ${erros}; empresas sem resposta: ${falhas.length}${falhas.length ? " (" + falhas.slice(0, 10).join(", ") + ")" : ""}`);
const st = fs.existsSync("dados/status.json") ? JSON.parse(fs.readFileSync("dados/status.json", "utf8")) : {};
st.proventos = { ok: falhas.length < (SO ? 10 : empresas.size * 0.1), data: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), registros: linhas.length - 1, empresas: comDados.size, sem_resposta: falhas.length };
fs.writeFileSync("dados/status.json", JSON.stringify(st, null, 1));
