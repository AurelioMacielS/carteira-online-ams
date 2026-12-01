// Ficha de cada ativo (carteira atual + rankings): nota e subnotas, histórico da nota, entradas/saídas da carteira,
// preço de 24 meses (ajustado), 5 anos de resultados (ações) ou rendimento/vacância (FIIs) e documentos recentes da CVM.
// uso: node --max-old-space-size=8192 motor/fichas.mjs saida/resultado.json historico/carteira_AAAA-MM.json  -> docs/fichas.json
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { painelPrecos, demonstracoes, docsEm, CACHE } from "./pit.mjs";

const [resF, cartF] = process.argv.slice(2);
const R = JSON.parse(fs.readFileSync(resF, "utf8")), C = JSON.parse(fs.readFileSync(cartF, "utf8"));
const painel = await painelPrecos();
const docs = await demonstracoes();
const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const notasHist = fs.existsSync("historico/notas.json") ? JSON.parse(fs.readFileSync("historico/notas.json", "utf8")) : {};
const empresas = {};
if (fs.existsSync("dados/empresas.csv")) for (const l of fs.readFileSync("dados/empresas.csv", "utf8").trim().split(/\r?\n/).slice(1)) { const [t, cnpj, cvm, nome] = l.split(";"); empresas[t] = { cnpj, nome }; }
const fiiCvm = {};
if (fs.existsSync("dados/fii_cvm.csv")) { const [h, ...ls] = fs.readFileSync("dados/fii_cvm.csv", "utf8").trim().split(/\r?\n/); const c = h.split(";");
  for (const l of ls) { const v = l.split(";"); fiiCvm[v[0]] = Object.fromEntries(c.map((k, i) => [k, v[i] === "" ? null : isNaN(+v[i]) ? v[i] : +v[i]])); } }

// universo das fichas: carteira atual + top 10 de cada lista
const alvo = new Map();
const add = (id, tipo, linha) => { if (id && !id.startsWith("TD:") && !/\//.test(id) && !alvo.has(id)) alvo.set(id, { tipo, linha }); };
for (const [k, s] of Object.entries(C.segmentos)) if (k !== "fundos") for (const a of s.ativos) add(a.id, k === "fiis" ? "fii" : k === "intl" ? "etf" : "acao", null);
for (const r of [...(R.acoes.lista || []), ...(R.acoes.lista_fin || []), ...(R.small.lista || [])]) if (alvo.has(r.papel) || [...(R.acoes.top || []), ...(R.acoes.financeiras || []), ...(R.small.top || [])].some((x) => x.papel === r.papel)) { add(r.papel, "acao"); alvo.get(r.papel).linha ||= r; }
for (const r of R.fiis.lista || []) if (alvo.has(r.papel) || (R.fiis.top || []).some((x) => x.papel === r.papel)) { add(r.papel, "fii"); alvo.get(r.papel).linha ||= r; }

// histórico de carteiras (simulação + real): entradas, saídas e motivo
const cartArqs = [...(fs.existsSync("historico/backtest") ? fs.readdirSync("historico/backtest").map((f) => ["simulação", path.join("historico/backtest", f)]) : []),
  ...fs.readdirSync("historico").filter((f) => /^carteira_\d{4}-\d{2}\.json$/.test(f)).map((f) => ["real", path.join("historico", f)])]
  .filter(([, f]) => f.endsWith(".json")).map(([tipo, f]) => ({ tipo, mes: f.match(/(\d{4}-\d{2})/)[1], c: JSON.parse(fs.readFileSync(f, "utf8")) }))
  .sort((a, b) => a.mes.localeCompare(b.mes) || (a.tipo === "real" ? 1 : -1));

// documentos recentes da CVM (IPE) por CNPJ
const ipe = {};
try {
  const ano = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) + "T12:00:00Z").getUTCFullYear(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ipe-"));
  const r = await fetch(`https://dados.cvm.gov.br/dados/CIA_ABERTA/DOC/IPE/DADOS/ipe_cia_aberta_${ano}.zip`);
  fs.writeFileSync(path.join(tmp, "i.zip"), Buffer.from(await r.arrayBuffer()));
  execFileSync("unzip", ["-o", "-q", path.join(tmp, "i.zip"), "-d", tmp]);
  const [h, ...ls] = fs.readFileSync(path.join(tmp, `ipe_cia_aberta_${ano}.csv`), "latin1").trim().split(/\r?\n/); const c = h.split(";");
  const I = Object.fromEntries(c.map((k, i) => [k, i]));
  for (const l of ls) { const v = l.split(";"); if (!/Fato Relevante|Comunicado ao Mercado|Aviso aos Acionistas|Recupera/i.test(v[I.Categoria] + v[I.Assunto])) continue;
    (ipe[v[I.CNPJ_Companhia]] ||= []).push({ data: v[I.Data_Entrega], tipo: v[I.Categoria], assunto: v[I.Assunto] || v[I.Tipo] || "", link: v[I.Link_Download] }); }
  for (const l of Object.values(ipe)) l.sort((a, b) => b.data.localeCompare(a.data)).splice(6);
  fs.rmSync(tmp, { recursive: true, force: true });
} catch (e) { console.log("aviso: documentos CVM indisponíveis", String(e).slice(0, 100)); }

const fichas = {};
for (const [id, { tipo, linha }] of alvo) {
  const f = { id, tipo, nome: empresas[id]?.nome || "", atual: linha ? { nota: linha.nota, sub: linha.sub, alertas: linha.alertas, setor: linha.setor || linha.segmento, selos: linha.selos, teto_bazin: linha.teto_bazin, margem_bazin: linha.margem_bazin } : null };
  // preço: último fechamento de cada mês, 24 meses
  const s = painel[id] || [], mensal = {};
  for (const [d, p] of s) mensal[d.slice(0, 6)] = p;
  f.precos = Object.entries(mensal).slice(-25).map(([m, p]) => [m.slice(0, 4) + "-" + m.slice(4), +p.toFixed(2)]);
  // nota mês a mês (simulação ponto no tempo + meses reais)
  f.notas = Object.entries(notasHist).sort().map(([m, n]) => (n[id] ? [m, n[id][0], n[id][1]] : null)).filter(Boolean);
  // entradas e saídas
  f.eventos = [];
  for (const { tipo: tp, mes, c } of cartArqs) {
    for (const m of c.mudancas || []) if (m.ativo === id) f.eventos.push({ mes, tipo: tp, movimento: m.tipo, motivo: m.motivo });
    if (mes === cartArqs[0].mes && Object.values(c.segmentos).some((sg) => sg.ativos.some((a) => a.id === id)) && !c.mudancas.length) f.eventos.push({ mes, tipo: tp, movimento: "entra", motivo: "carteira inicial" });
  }
  f.na_carteira = Object.values(C.segmentos).some((sg) => sg.ativos.some((a) => a.id === id));
  if (tipo === "acao") {
    const cnpj = empresas[id]?.cnpj;
    const ds = docsEm(docs[cnpj], hoje).filter((d) => d.tipo === "DFP").slice(-5);
    f.anual = ds.map((d) => { const u = d.ult, ll = u["3.11.01"] || u["3.11"] || u.LL, pl = (u.PL ?? u["2.03"]) - (u["2.03.09"] || 0);
      return { ano: d.ref.slice(0, 4), receita: u["3.01"] ?? null, lucro: ll ?? null, roe: pl > 0 && ll != null ? +(ll / pl * 100).toFixed(1) : null,
        margem: u["3.01"] ? +((ll / u["3.01"]) * 100).toFixed(1) : null }; });
    f.documentos = ipe[cnpj] || [];
  }
  if (tipo === "fii") f.fii = fiiCvm[id] || null;
  fichas[id] = f;
}
fs.mkdirSync("docs", { recursive: true });
fs.writeFileSync("docs/fichas.json", JSON.stringify({ gerado_em: hoje, fichas }));
console.log(`fichas: ${Object.keys(fichas).length} ativos · ${(fs.statSync("docs/fichas.json").size / 1024).toFixed(0)} KB`);
