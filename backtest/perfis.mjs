// Divisão entre classes por perfil, calculada com dados históricos (não é recomendação individual: são referências por nível de risco).
// uso: node --max-old-space-size=8192 backtest/perfis.mjs     -> config/perfis.json
//
// Método (transparente e reprodutível):
//  1. Retornos mensais de 2019 até hoje das classes, por ETFs da B3 (COTAHIST, ajustados por desdobramentos):
//     ações = BOVA11, small caps = SMAL11, FIIs = índice IFIX (B3), exterior = IVVB11; renda fixa = CDI (Banco Central, série 4391).
//  2. Paridade de risco entre as classes de risco: cada uma contribui com a mesma parcela da volatilidade da parte de risco.
//  3. Cada perfil mistura essa parte de risco com renda fixa até a volatilidade-alvo: conservador 4%, moderado 8%, arrojado 13% a.a.
//  4. Os pesos vão para os segmentos da carteira (ações divididas entre "Ações" e "Bancos e seguros"; renda fixa = "Fundos").
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { execFileSync } from "node:child_process";
import { CACHE, painelPrecos, ajustarEventos } from "../motor/pit.mjs";
import { metricas } from "../motor/metricas.mjs";

const TICKERS = { acoes: "BOVA11", small: "SMAL11", fiis: "IFIX", intl: "IVVB11" };   // IFIX: índice oficial da B3 (dados/ifix.csv)
// sem o índice IFIX (dados/ifix.csv ausente): cesta igualitária de FIIs grandes da época + 0,6% ao mês de rendimento típico (aproximação do IFIX)
const CESTA_FII = ["HGLG11", "KNRI11", "XPML11", "VISC11", "HGRE11", "MXRF11", "KNCR11", "BCFF11", "HGBS11", "HGCR11", "BRCR11", "JSRE11"];
const RENDIMENTO_FII_MES = 0.006;
const ALVOS = { conservador: 0.04, moderado: 0.08, arrojado: 0.13 };
const LIMITE = 0.30;
const MIN_RF = 0.15;    // renda fixa mínima em qualquer perfil    // concentração máxima de uma classe na parte de risco
const NOMES = { conservador: "Conservador", moderado: "Moderado", arrojado: "Arrojado", iguais: "Pesos iguais (padrão anterior)" };

// 1) preços diários 2019–2023 (só os 4 ETFs) + painel 2024+ já ajustado
async function historicoAntigo() {
  const arq = path.join(CACHE, "hist_etfs.json");
  if (fs.existsSync(arq)) return JSON.parse(fs.readFileSync(arq, "utf8"));
  const out = Object.fromEntries([...Object.values(TICKERS), ...CESTA_FII].map((t) => [t, []]));
  for (let a = 2019; a <= 2023; a++) {
    const dir = path.join(CACHE, `hist_${a}`); fs.mkdirSync(dir, { recursive: true });
    const r = await fetch(`https://bvmf.bmfbovespa.com.br/InstDados/SerHist/COTAHIST_A${a}.ZIP`);
    fs.writeFileSync(path.join(dir, "c.zip"), Buffer.from(await r.arrayBuffer()));
    execFileSync("unzip", ["-o", "-q", path.join(dir, "c.zip"), "-d", dir]);
    const txt = fs.readdirSync(dir).find((f) => /\.txt$/i.test(f));
    for await (const l of readline.createInterface({ input: fs.createReadStream(path.join(dir, txt), { encoding: "latin1" }) })) {
      if (!l.startsWith("01") || l.slice(24, 27) !== "010") continue;
      const cod = l.slice(12, 24).trim(); if (!out[cod]) continue;
      out[cod].push([l.slice(2, 10), Number(l.slice(108, 121)) / 100, Number(l.slice(170, 188)) / 100, Number(l.slice(152, 170))]);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    console.log("  COTAHIST", a, "ok");
  }
  fs.writeFileSync(arq, JSON.stringify(out));
  return out;
}
const fimDeMes = (serie) => { const m = {}; for (const [d, f] of serie) m[d.slice(0, 6)] = f; return m; };

if (process.argv[1]?.endsWith("perfis.mjs")) {
  const painel = await painelPrecos();
  // com o COTAHIST longo no cache (desde 2011), usa tudo direto do painel; senão, baixa 2019–2023 à parte
  const antigo = (painel.BOVA11?.[0]?.[0] || "9") < "20130101"
    ? Object.fromEntries([...Object.values(TICKERS), ...CESTA_FII].map((t) => [t, []])) : await historicoAntigo();
  const series = {};
  for (const [k, t] of Object.entries(TICKERS)) {
    const s = [...(antigo[t] || []), ...(painel[t] || []).filter((x) => x[0] > (antigo[t]?.at(-1)?.[0] || ""))].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    series[k] = s;
  }
  ajustarEventos({ ...Object.fromEntries(Object.entries(series).map(([k, s]) => [TICKERS[k], s])) });   // desdobramentos de ETFs (ex.: SPXI11)
  // CDI mensal (BCB SGS 4391): até 3 tentativas; se o Banco Central falhar, usa o último guardado em cache/cdi_mensal.json
  const arqCdi = path.join(CACHE, "cdi_mensal.json");
  let cdiJ = null;
  for (let t = 1; t <= 3 && !Array.isArray(cdiJ); t++) {
    try { const r = await fetch("https://api.bcb.gov.br/dados/serie/bcdata.sgs.4391/dados?formato=json&dataInicial=01/01/2010&dataFinal=" +
      new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }), { signal: AbortSignal.timeout(30000) }); if (r.ok) cdiJ = await r.json(); } catch { /* nova tentativa */ }
    if (!Array.isArray(cdiJ)) await new Promise((ok) => setTimeout(ok, 3000 * t));
  }
  if (Array.isArray(cdiJ)) fs.writeFileSync(arqCdi, JSON.stringify(cdiJ));
  else if (fs.existsSync(arqCdi)) { console.log("aviso: CDI indisponível no Banco Central; usando o guardado"); cdiJ = JSON.parse(fs.readFileSync(arqCdi, "utf8")); }
  else throw new Error("CDI indisponível no Banco Central e sem cópia guardada");
  const cdi = Object.fromEntries(cdiJ.map((x) => [x.data.slice(6) + x.data.slice(3, 5), Number(x.valor) / 100]));
  // retornos mensais (meses completos)
  const fm = Object.fromEntries(Object.entries(series).map(([k, s]) => [k, fimDeMes(s)]));
  const meses = Object.keys(fm.acoes).sort().slice(0, -1);   // o último mês pode estar incompleto
  const fmCesta = CESTA_FII.map((t) => fimDeMes([...(antigo[t] || []), ...(painel[t] || [])].sort((a, b) => (a[0] < b[0] ? -1 : 1))));
  const R = [];
  for (let i = 1; i < meses.length; i++) {
    const a = meses[i - 1], b = meses[i], r = { mes: b.slice(0, 4) + "-" + b.slice(4) };
    for (const k of Object.keys(TICKERS)) r[k] = fm[k][a] > 0 && fm[k][b] > 0 ? fm[k][b] / fm[k][a] - 1 : NaN;
    if (!Number.isFinite(r.fiis)) {     // proxy de FIIs se faltar o IFIX
      const v = fmCesta.map((m) => (m[a] > 0 && m[b] > 0 && Math.abs(m[b] / m[a] - 1) < 0.5 ? m[b] / m[a] - 1 : NaN)).filter(Number.isFinite);
      if (v.length >= 5) { r.fiis = v.reduce((x, y) => x + y, 0) / v.length + RENDIMENTO_FII_MES; r.fiis_proxy = true; }
    }
    r.rf = cdi[b] ?? NaN; R.push(r);
  }
  const classes = [...Object.keys(TICKERS), "rf"];
  // 2) covariância anual (pares com dados em comum)
  const media = (v) => v.reduce((a, b) => a + b, 0) / v.length;
  const cov = {};
  for (const a of classes) for (const b of classes) {
    const p = R.filter((r) => Number.isFinite(r[a]) && Number.isFinite(r[b]));
    const ma = media(p.map((r) => r[a])), mb = media(p.map((r) => r[b]));
    cov[a + b] = p.reduce((s, r) => s + (r[a] - ma) * (r[b] - mb), 0) / (p.length - 1) * 12;
  }
  const vol = (w) => Math.sqrt(classes.reduce((s, a) => s + classes.reduce((t, b) => t + (w[a] || 0) * (w[b] || 0) * cov[a + b], 0), 0));
  // paridade de risco entre as classes de risco (iteração multiplicativa até contribuições iguais)
  const risco = Object.keys(TICKERS);
  let w = Object.fromEntries(risco.map((k) => [k, 1 / Math.sqrt(cov[k + k])]));
  for (let it = 0; it < 500; it++) {
    const s = risco.reduce((a, k) => a + w[k], 0); for (const k of risco) w[k] /= s;
    const v = vol(w), rc = Object.fromEntries(risco.map((k) => [k, w[k] * risco.reduce((t, b) => t + w[b] * cov[k + b], 0) / v]));
    for (const k of risco) w[k] *= Math.sqrt((v / risco.length) / rc[k]);
  }
  { const s = risco.reduce((a, k) => a + w[k], 0); for (const k of risco) w[k] /= s; }
  // limite de concentração: nenhuma classe de risco acima de 30% da parte de risco (o excesso é redistribuído)
  for (let it = 0; it < 20; it++) {
    const exc = risco.reduce((t, k) => t + Math.max(0, w[k] - LIMITE), 0); if (exc < 1e-9) break;
    const livres = risco.filter((k) => w[k] < LIMITE), base = livres.reduce((t, k) => t + w[k], 0);
    for (const k of risco) if (w[k] > LIMITE) w[k] = LIMITE;
    for (const k of livres) w[k] += exc * w[k] / base;
  }
  const volRisco = vol(w);
  // 3) perfis por volatilidade-alvo
  const perfis = {};
  const histPerfil = (pc) => R.map((r) => ({ mes: r.mes, carteira: classes.reduce((s, k) => s + (pc[k] || 0) * (Number.isFinite(r[k]) ? r[k] : r.rf), 0), cdi: r.rf, ibov_bova11: r.acoes }));
  const episodios = { "Recessão e impeachment (2015)": ["2015-01", "2015-12"], "Joesley Day (mai/2017)": ["2017-05", "2017-05"],
    "Greve dos caminhoneiros (mai–jun/2018)": ["2018-05", "2018-06"], "Covid (fev–mar/2020)": ["2020-02", "2020-03"], "Alta de juros (jul–nov/2021)": ["2021-07", "2021-11"],
    "Eleição e juros (ago–out/2022)": ["2022-08", "2022-10"], "Queda de out/2026": ["2026-10", "2026-10"] };
  const resumo = (pc) => { const h = histPerfil(pc), m = metricas(h);
    return { volatilidade_hist: m.carteira.volatilidade, retorno_aa: m.carteira.anualizado, maior_queda: m.carteira.maior_queda, pior_mes: Math.min(...h.map((x) => x.carteira)),
      crises: Object.fromEntries(Object.entries(episodios).map(([n, [a, b]]) => [n, h.filter((x) => x.mes >= a && x.mes <= b).reduce((p, x) => p * (1 + x.carteira), 1) - 1])) }; };
  for (const [p, alvo] of Object.entries(ALVOS)) {
    // sem alavancagem e com no mínimo 15% em renda fixa em qualquer perfil (regra ARCA do Primo Rico; no backtest de variantes,
    // o Arrojado com 15% de caixa rendeu mais e caiu menos que com 0%)
    const a = Math.min(1 - MIN_RF, alvo / volRisco);
    const pc = { rf: 1 - a, ...Object.fromEntries(risco.map((k) => [k, a * w[k]])) };
    perfis[p] = { nome: NOMES[p], vol_alvo: alvo, pesos_classe: pc, ...resumo(pc) };
  }
  const iguais = { acoes: 2 / 6, small: 1 / 6, fiis: 1 / 6, intl: 1 / 6, rf: 1 / 6 };
  perfis.iguais = { nome: NOMES.iguais, vol_alvo: null, pesos_classe: iguais, ...resumo(iguais) };
  for (const p of Object.values(perfis)) {
    const c = p.pesos_classe;
    p.pesos_segmento = { acoes: c.acoes / 2, bancos: c.acoes / 2, small: c.small, fiis: c.fiis, intl: c.intl, fundos: c.rf };
  }
  const out = { gerado_em: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), periodo: [R[0].mes, R.at(-1).mes], metodo: "paridade de risco entre classes + renda fixa até a volatilidade-alvo",
    proxies: { ...TICKERS, fiis: "IFIX (índice oficial da B3, retorno total)", rf: "CDI (BCB 4391)" }, volatilidade_classes: Object.fromEntries(classes.map((k) => [k, Math.sqrt(cov[k + k])])),
    correlacoes: Object.fromEntries(classes.map((a) => [a, Object.fromEntries(classes.map((b) => [b, cov[a + b] / Math.sqrt(cov[a + a] * cov[b + b])]))])),
    paridade_risco: w, perfis, padrao: "moderado",
    // retorno de cada classe em cada crise (para simular a carteira atual nesses cenários)
    crises_classes: Object.fromEntries(Object.entries(episodios).map(([n, [a0, b0]]) => [n, Object.fromEntries(classes.map((k) => [k,
      R.filter((r) => r.mes >= a0 && r.mes <= b0).reduce((p, r) => p * (1 + (Number.isFinite(r[k]) ? r[k] : 0)), 1) - 1]))])),
    aviso: "Referências por nível de risco calculadas com dados passados. A escolha depende de objetivo, prazo e tolerância a perdas de cada investidor." };
  fs.writeFileSync("config/perfis.json", JSON.stringify(out, null, 2));
  const p = (x) => ((x * 100).toFixed(1) + "%").padStart(7);
  console.log(`período ${out.periodo.join(" a ")} · vol das classes:`, Object.entries(out.volatilidade_classes).map(([k, v]) => `${k} ${p(v)}`).join(" "));
  for (const [k, v] of Object.entries(perfis)) console.log(`${v.nome.padEnd(30)} ${Object.entries(v.pesos_classe).map(([c, x]) => `${c} ${p(x)}`).join(" ")} | ret a.a. ${p(v.retorno_aa)} vol ${p(v.volatilidade_hist)} queda ${p(v.maior_queda)} | Covid ${p(v.crises["Covid (fev–mar/2020)"])}`);
}
