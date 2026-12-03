// BDRs de empresas (ações estrangeiras negociadas na B3): liga cada BDR à empresa na SEC (EUA) e baixa
//  - balanços oficiais da SEC (XBRL "companyfacts": 10-K/10-Q, com a data de entrega de cada número -> ponto no tempo)
//  - preço da ação lá fora, dividendos e desdobramentos (Yahoo Finance; fonte não oficial, usada só para o valor de mercado
//    em dólar e o dividendo por ação — o preço do BDR e a liquidez vêm do COTAHIST da B3)
// O contato exigido pela SEC (User-Agent) vem de SEC_CONTATO ou do arquivo local .sec_contato (fora do git).
// uso: node coleta/bdr.mjs   ->  dados/bdr_mapa.csv  +  cache/bdr/{sec_CIK,eua_TICKER}.json
// Só entram empresas que entregam 10-K em dólar à SEC (padrão US GAAP). Estrangeiras que só entregam 20-F (IFRS, outra moeda)
// ficam de fora, assim como os BDRs de ETFs (esses já estão no segmento de ETFs internacionais).
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { painelPrecos, CACHE } from "../motor/pit.mjs";

const CONTATO = process.env.SEC_CONTATO || (fs.existsSync(".sec_contato") ? fs.readFileSync(".sec_contato", "utf8").trim() : "");
const DIR = path.join(CACHE, "bdr");
const VOL_MIN = 20e6;                          // volume total do BDR (R$) para entrar no universo de estudo
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
let erros = 0;
async function get(url, { json = true, ua } = {}) {
  for (let t = 1; t <= 5; t++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": ua || `carteira-online-ams estudo ${CONTATO}`, "Accept-Encoding": "gzip, deflate" }, signal: AbortSignal.timeout(60000) });
      if (r.status === 404) return null;
      if (r.ok) return json ? await r.json() : await r.text();
      throw new Error("HTTP " + r.status);
    } catch (e) { erros++; if (t === 5) throw e; await espera(1500 * t); }
  }
}

// ---------------------------------------------------------------- nomes e setores
const STOP = new Set(["INC", "CORP", "CORPORATION", "CO", "COMPANY", "COMPANIES", "LTD", "LIMITED", "PLC", "SA", "NV", "AG", "SE", "LLC", "LP",
  "HOLDINGS", "HOLDING", "HLDGS", "GROUP", "THE", "DRN", "DR1", "DR2", "DR3", "DRE", "CLASS", "CL", "COM", "ORD", "NEW", "DE", "DEL", "INCORPORATED", "CP", "ED"]);
export const normalizar = (s) => String(s || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/&/g, " AND ")
  .replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w)).join(" ");
// SIC (classificação setorial da SEC) -> setor do ranking (mesma lista das ações brasileiras)
export function setorPorSic(sic) {
  const s = Number(sic) || 0, e = (a, b) => s >= a && s <= b;
  if (e(6000, 6199)) return 20; if (e(6200, 6299) || e(6700, 6799)) return 37; if (e(6300, 6411)) return 31;
  if (e(6500, 6553) || s === 6798) return 16;
  if (e(2830, 2836)) return 25; if (e(3841, 3851) || e(8000, 8099) || e(5120, 5122)) return 4;
  if (e(3570, 3579) || e(3670, 3679) || e(7370, 7379) || e(3661, 3669)) return 33; if (e(4800, 4829) || e(4840, 4899)) return 40;
  if (e(4830, 4839) || e(2700, 2799) || e(7810, 7829)) return 26;
  if (e(1300, 1399) || e(2900, 2999)) return 30; if (e(4910, 4919) || e(4930, 4939)) return 14; if (e(4920, 4925)) return 17; if (e(4940, 4959)) return 2;
  if (e(1000, 1299) || e(1400, 1499)) return 27; if (e(3310, 3399)) return 38; if (e(2840, 2844)) return 32; if (e(2800, 2899)) return 34;
  if (e(2080, 2086)) return 6; if (e(2000, 2199)) return 3; if (e(2200, 2399) || e(3140, 3149)) return 39; if (e(2400, 2699)) return 21;
  if (e(3711, 3716)) return 5; if (e(3720, 3799)) return 24; if (e(3500, 3569) || e(3580, 3599)) return 22; if (e(3600, 3699) || e(3800, 3899)) return 15;
  if (e(5000, 5199)) return 8; if (s === 5812) return 19; if (e(5200, 5999)) return 7;
  if (e(4000, 4799)) return 41; if (e(7000, 7099)) return 19; if (e(7900, 7999)) return 43; if (e(1500, 1799)) return 11;
  if (e(7000, 8999)) return 36; if (e(100, 999)) return 1;
  return 28;
}
// tags dos balanços (US GAAP) usadas pelo motor; a primeira que existir em cada grupo vale
export const TAGS = {
  receita: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet", "RevenueFromContractWithCustomerIncludingAssessedTax", "InterestAndDividendIncomeOperating"],
  lucro: ["NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "ProfitLoss"],
  ebit: ["OperatingIncomeLoss"],
  da: ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "DepreciationAmortizationAndAccretionNet"],
  pl: ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
  ativo: ["Assets"], ativo_circ: ["AssetsCurrent"], passivo_circ: ["LiabilitiesCurrent"],
  caixa: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
  aplic: ["ShortTermInvestments", "MarketableSecuritiesCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"],
  divida_lp: ["LongTermDebtNoncurrent", "LongTermDebt", "LongTermDebtAndCapitalLeaseObligations"],
  divida_cp: ["LongTermDebtCurrent", "DebtCurrent", "ShortTermBorrowings", "CommercialPaper"],
  acoes: ["EntityCommonStockSharesOutstanding"],                              // dei (capa do formulário)
  acoes_med: ["WeightedAverageNumberOfSharesOutstandingBasic"],
};

async function nomesCotahist(tickers) {
  const out = {};
  for (const d of fs.readdirSync(CACHE).filter((f) => /^cotahist_\d{4}$/.test(f)))
    for (const f of fs.readdirSync(path.join(CACHE, d)).filter((x) => /\.txt$/i.test(x))) {
      const rl = readline.createInterface({ input: fs.createReadStream(path.join(CACHE, d, f), "latin1"), crlfDelay: Infinity });
      for await (const l of rl) {
        if (!l.startsWith("01")) continue;
        const t = l.slice(12, 24).trim(); if (!tickers.has(t)) continue;
        const nome = l.slice(27, 39).trim(); if (nome) (out[t.slice(0, 4)] ||= new Set()).add(nome);
      }
    }
  return out;
}

if (process.argv[1]?.endsWith("bdr.mjs")) {
  if (!CONTATO) { console.log("SEC_CONTATO não definido: BDRs não atualizados (o arquivo anterior é mantido)"); process.exit(0); }
  fs.mkdirSync(DIR, { recursive: true });
  // 1) BDRs negociados com volume relevante (COTAHIST)
  const painel = await painelPrecos();
  const vol = {};
  for (const [t, s] of Object.entries(painel)) if (/^[A-Z0-9]{4}3[2345]$/.test(t)) vol[t] = s.reduce((a, x) => a + x[2], 0);
  const bdrs = Object.entries(vol).filter(([, v]) => v >= VOL_MIN).map(([t]) => t);
  const emissores = [...new Set(bdrs.map((t) => t.slice(0, 4)))];
  console.log(`${bdrs.length} BDRs com volume >= R$ ${VOL_MIN / 1e6} mi, ${emissores.length} emissores`);
  // 2) nomes: lista atual de BDRs da B3 (tipo DRN/DR1/DR2/DR3; DRE = ETF) + nomes de pregão de cada época no COTAHIST
  const b3 = {};
  const API = "https://sistemaswebb3-listados.b3.com.br/listedCompaniesProxy/CompanyCall/GetCompaniesBDR/";
  for (let p = 1; ; p++) {
    const j = await get(API + Buffer.from(JSON.stringify({ language: "pt-br", pageNumber: p, pageSize: 120 })).toString("base64"), { ua: "Mozilla/5.0" });
    for (const x of j?.results || []) b3[x.issuingCompany] = x;
    if (!j || p >= (j.page?.totalPages || 0)) break;
  }
  const cot = await nomesCotahist(new Set(bdrs));
  // 3) empresas da SEC (nome -> CIK e ticker principal: a primeira linha de cada CIK é a classe principal)
  const sec = await get("https://www.sec.gov/files/company_tickers.json");
  const porNome = new Map(), porTicker = new Map(), cikVisto = new Set();
  for (const x of Object.values(sec)) {
    if (cikVisto.has(x.cik_str)) continue; cikVisto.add(x.cik_str);
    const n = normalizar(x.title); if (n && !porNome.has(n)) porNome.set(n, x);
    porTicker.set(x.ticker, x);
  }
  const nomesSec = [...porNome.keys()];
  const manual = fs.existsSync("config/bdr_manual.json") ? JSON.parse(fs.readFileSync("config/bdr_manual.json", "utf8")) : {};
  const mapa = [], semPar = [];
  for (const e of emissores) {
    if (b3[e]?.typeBDR === "DRE") continue;                                  // BDR de ETF
    let x = manual[e] ? porTicker.get(manual[e]) : null;
    const nomes = [b3[e]?.companyName, b3[e]?.tradingName, ...(cot[e] || [])].filter(Boolean);
    for (const n of nomes) { if (x) break; x = porNome.get(normalizar(n)); }
    // nome de pregão do COTAHIST tem 12 caracteres: aceita se for o início de um único nome da SEC
    for (const n of nomes) { if (x) break; const k = normalizar(n); if (k.length < 6) continue;
      const c = nomesSec.filter((s) => s.startsWith(k)); if (c.length === 1) x = porNome.get(c[0]); }
    if (!x) { semPar.push(`${e} (${nomes[0] || "?"})`); continue; }
    for (const t of bdrs.filter((b) => b.startsWith(e))) mapa.push({ bdr: t, emissor: e, nome: x.title, cik: x.cik_str, ticker_us: x.ticker });
  }
  console.log(`ligados à SEC: ${new Set(mapa.map((m) => m.emissor)).size} emissores; sem par: ${semPar.length}${semPar.length ? " (ex.: " + semPar.slice(0, 15).join(", ") + ")" : ""}`);
  // 4) balanços da SEC (só as tags usadas) e setor (SIC); 10-K em dólar
  const ciks = [...new Set(mapa.map((m) => m.cik))], info = {};
  let nSec = 0;
  for (const cik of ciks) {
    const id = String(cik).padStart(10, "0"), arq = path.join(DIR, `sec_${id}.json`);
    try {
      const sub = await get(`https://data.sec.gov/submissions/CIK${id}.json`); await espera(120);
      const forms = sub?.filings?.recent?.form || [];
      info[cik] = { sic: sub?.sic, sicDesc: sub?.sicDescription, dezk: forms.includes("10-K") };
      if (!info[cik].dezk) continue;
      if (!fs.existsSync(arq) || Date.now() - fs.statSync(arq).mtimeMs > 20 * 3600e3) {
        const f = await get(`https://data.sec.gov/api/xbrl/companyfacts/CIK${id}.json`); await espera(120);
        const slim = {};
        for (const [grupo, tags] of Object.entries(TAGS)) for (const tag of tags) {
          const fato = f?.facts?.["us-gaap"]?.[tag] || f?.facts?.dei?.[tag]; if (!fato) continue;
          const un = fato.units.USD || fato.units.shares || fato.units["USD/shares"]; if (!un) continue;
          slim[tag] = un.map((u) => [u.start || null, u.end, u.val, u.filed, u.form, u.fp || null]);
        }
        fs.writeFileSync(arq, JSON.stringify(slim));
      }
      nSec++;
    } catch (e) { console.log("  falha SEC", cik, String(e).slice(0, 80)); }
  }
  // 5) preço em dólar, dividendos e desdobramentos (Yahoo)
  const tickersUs = [...new Set(mapa.filter((m) => info[m.cik]?.dezk).map((m) => m.ticker_us))];
  let nUs = 0;
  for (const t of tickersUs) {
    const arq = path.join(DIR, `eua_${t}.json`);
    if (fs.existsSync(arq) && Date.now() - fs.statSync(arq).mtimeMs < 20 * 3600e3) { nUs++; continue; }
    try {
      const j = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${t.replace(/\./g, "-")}?period1=1262304000&period2=${Math.floor(Date.now() / 1000)}&interval=1d&events=div%2Csplit`, { ua: "Mozilla/5.0" });
      const r = j?.chart?.result?.[0]; if (!r?.timestamp) continue;
      const ymd = (s) => new Date(s * 1000).toISOString().slice(0, 10).replace(/-/g, "");
      const close = r.indicators.quote[0].close;
      const precos = r.timestamp.map((s, i) => [ymd(s), close[i]]).filter((x) => x[1] > 0);
      const divs = Object.values(r.events?.dividends || {}).map((d) => [ymd(d.date), d.amount]).sort();
      const splits = Object.values(r.events?.splits || {}).map((d) => [ymd(d.date), d.numerator / d.denominator]).sort();
      fs.writeFileSync(arq, JSON.stringify({ precos, divs, splits }));
      nUs++;
    } catch (e) { console.log("  falha preço EUA", t, String(e).slice(0, 80)); }
    await espera(300);
  }
  const linhas = ["bdr;emissor;nome;cik;ticker_us;sic;setor", ...mapa.filter((m) => info[m.cik]?.dezk && fs.existsSync(path.join(DIR, `eua_${m.ticker_us}.json`)))
    .map((m) => [m.bdr, m.emissor, m.nome.replace(/;/g, ","), m.cik, m.ticker_us, info[m.cik].sic || "", setorPorSic(info[m.cik].sic)].join(";"))];
  // BDRs já ligados em coletas anteriores e que não vieram agora continuam no mapa (a atualização mensal só enxerga 2 anos de preços;
  // sem isso o mapa histórico usado pelo backtest encolheria). Sem os arquivos em cache/bdr, o motor simplesmente os ignora.
  const novos = new Set(linhas.slice(1).map((l) => l.split(";")[0]));
  if (fs.existsSync("dados/bdr_mapa.csv")) for (const l of fs.readFileSync("dados/bdr_mapa.csv", "utf8").trim().split(/\r?\n/).slice(1))
    if (l && !novos.has(l.split(";")[0])) linhas.push(l);
  fs.writeFileSync("dados/bdr_mapa.csv", [linhas[0], ...linhas.slice(1).sort()].join("\n") + "\n");
  const so20f = ciks.filter((c) => info[c] && !info[c].dezk).length;
  console.log(`BDRs no estudo: ${linhas.length - 1} (${nSec} empresas com 10-K; ${so20f} só com 20-F ficaram de fora; ${nUs} com preço em dólar); erros de requisição: ${erros}`);
}
