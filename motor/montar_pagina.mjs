// Monta docs/index.html (GitHub Pages) a partir do template e dos resultados do mês.
// uso: node motor/montar_pagina.mjs saida/resultado.json saida/etf.json historico/carteira_AAAA-MM.json
import fs from "node:fs";
import { metricas } from "./metricas.mjs";
const [resF, etfF, cartF] = process.argv.slice(2);
// CARTEIRA=renda: página da carteira "Renda mensal" (docs/renda.html), com histórico, rentabilidade, backtest e risco próprios
const REN = process.env.CARTEIRA === "renda", HDIR = REN ? "historico/renda" : "historico", PRE = REN ? "renda_" : "";
const ler = (f) => fs.readFileSync(f, "utf8");
// JSON embutido no <script>: todo "<" vira < (nenhum texto de fonte externa consegue fechar a tag ou abrir comentário)
const seguro = (s) => s.replace(/</g, "\\u003c");
const R = JSON.parse(ler(resF));
const st = fs.existsSync("dados/status.json") ? JSON.parse(ler("dados/status.json")) : {};
const br = (iso) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split("-").reverse().join("/") : iso || "–");
const NOMES = { acoes: "ações", fiis: "FIIs", fundos: "fundos", smll: "SMLL", etf_liquidez: "liquidez ETFs", fii_cvm: "informe CVM dos FIIs" };
const falhas = Object.entries(st).filter(([, v]) => !v.ok).map(([k, v]) => `${NOMES[k] || k} (mantido de ${br(v.data)})`);
const notas = st.motor_pit?.ok ? ` · indicadores calculados com dados oficiais da CVM e da B3 (base ${br(st.motor_pit.data_base)})`
  : st.fiis?.fonte?.includes("plano B") ? " · FIIs: Fundamentus (plano B), cotistas e taxa pela CVM" : "";
const statusTxt = (falhas.length ? "Atenção: não atualizados nesta rodada: " + falhas.join(", ") : "todas as fontes atualizadas") + notas;

// histórico de revisões e rentabilidade
const arqs = (fs.existsSync(HDIR) ? fs.readdirSync(HDIR) : []).filter((f) => /^carteira_\d{4}-\d{2}\.json$/.test(f)).sort();
const HIST = arqs.map((f, i) => { const c = JSON.parse(ler(HDIR + "/" + f));
  const ent = c.mudancas.filter((x) => x.tipo === "entra").map((x) => x.ativo), sai = c.mudancas.filter((x) => x.tipo === "sai").map((x) => ({ ativo: x.ativo, motivo: x.motivo }));
  return { mes: f.slice(9, 16), ativos: Object.values(c.segmentos).reduce((s, g) => s + g.ativos.length, 0), entraram: i === 0 && !ent.length ? ["montagem inicial"] : ent, sairam: sai, mudancas: c.mudancas }; });
// rentabilidade: simulação (backtest) até o último mês simulado + meses reais do sistema depois disso
const REAL = fs.existsSync(HDIR + "/desempenho.json") ? JSON.parse(ler(HDIR + "/desempenho.json")) : { meses: [], notas: [] };
const BTF = REN ? "historico/backtest_renda.json" : "historico/backtest.json";
const BT = fs.existsSync(BTF) ? JSON.parse(ler(BTF)) : null;
// um mês real substitui o simulado de mesmo nome (o último mês do backtest costuma ser parcial)
const mesesReais = new Set(REAL.meses.map((x) => x.mes));
const mesesDes = [...(BT ? BT.meses.filter((x) => !mesesReais.has(x.mes)).map((x) => ({ ...x, simulado: true })) : []), ...REAL.meses].sort((a, b) => a.mes.localeCompare(b.mes));
const MET = metricas(mesesDes);
const DES = { meses: mesesDes, metricas: MET, acumulado: Object.fromEntries(["carteira", "referencia", "ibov_bova11", "ifix_xfix11", "cdi"].map((k) => [k, MET[k].acumulado])),
  simulacao: BT ? { inicio: BT.inicio, fim: BT.fim, ultimo_pregao: BT.ultimo_pregao } : null, segmentos: BT?.segmentos_resumo || null,
  notas: [...(BT ? BT.notas : []), ...(REAL.notas || [])].filter((n, i, a) => a.indexOf(n) === i) };

// CSVs para Excel (BOM UTF-8, ponto e vírgula, decimal com vírgula)
const cel = (v) => v == null ? "" : typeof v === "number" ? String(v).replace(".", ",") : Array.isArray(v) ? v.join(" | ") : String(v).replace(/[;\r\n]/g, " ");
const csv = (nome, linhas) => { fs.mkdirSync("docs", { recursive: true });
  if (!linhas.length) { fs.writeFileSync("docs/" + nome, "﻿sem registros ainda\r\n"); return; }
  const cols = Object.keys(linhas[0]);
  fs.writeFileSync("docs/" + nome, "﻿" + [cols.join(";"), ...linhas.map((l) => cols.map((c) => cel(l[c])).join(";"))].join("\r\n") + "\r\n"); };
const CART = JSON.parse(ler(cartF));
csv(PRE + "carteira.csv", Object.values(CART.segmentos).flatMap((s) => s.ativos.map((a) => ({ segmento: s.nome, ativo: a.nome, id: a.id, grupo: a.grupo,
  nota: a.nota, posicao_ranking: a.posicao, peso_pct: a.peso, preco: a.preco, situacao: a.situacao, alertas: a.alertas }))));
csv(PRE + "historico_trocas.csv", HIST.flatMap((h) => h.mudancas.map((x) => ({ revisao: h.mes, segmento: x.segmento, movimento: x.tipo, ativo: x.ativo, motivo: x.motivo }))));
csv(PRE + "rentabilidade.csv", DES.meses.map((x) => ({ mes: x.mes, tipo: x.simulado ? "simulação" : "real", carteira_pct: +(x.carteira * 100).toFixed(2), referencia_equivalente_pct: x.referencia == null ? null : +(x.referencia * 100).toFixed(2), ibovespa_bova11_pct: x.ibov_bova11 == null ? null : +(x.ibov_bova11 * 100).toFixed(2),
  ifix_xfix11_pct: x.ifix_xfix11 == null ? null : +(x.ifix_xfix11 * 100).toFixed(2), cdi_pct: x.cdi == null ? null : +(x.cdi * 100).toFixed(2), cobertura_pct: Math.round(x.cobertura * 100) })));
const semSub = (l) => l.map(({ sub, ...r }) => r);
if (!REN) csv("ranking_acoes.csv", semSub([...(R.acoes.lista || R.acoes.top), ...(R.acoes.lista_fin || R.acoes.financeiras)]));
if (!REN) csv("ranking_small.csv", semSub(R.small.lista || R.small.top));
if (!REN) csv("ranking_fiis.csv", R.fiis.lista || R.fiis.top);
if (R.bdrs && !REN) csv("ranking_bdrs.csv", semSub(R.bdrs.lista));

// Fase 2: perfis, risco, evidência dos critérios, simulações de custo/IR
const lerOpc = (f) => (fs.existsSync(f) ? JSON.parse(ler(f)) : null);
// com BDRs na carteira, o peso do exterior de cada perfil é dividido ao meio entre ETFs e BDRs (mesma regra de motor/carteira.mjs)
const comBdrs = (pf) => { if (!pf || !CART.segmentos.bdrs) return pf;
  return { ...pf, perfis: Object.fromEntries(Object.entries(pf.perfis).map(([k, p]) => [k, { ...p, pesos_segmento: p.pesos_segmento.bdrs != null ? p.pesos_segmento
    : { ...p.pesos_segmento, intl: (p.pesos_segmento.intl || 0) / 2, bdrs: (p.pesos_segmento.intl || 0) / 2 } }])) }; };
const PERF = comBdrs(lerOpc("config/perfis.json")), RISCO = lerOpc(HDIR + "/risco.json"), SIMS = lerOpc("historico/simulacoes.json");
const FAT = lerOpc("historico/fatores.json");
const FATR = FAT ? { datas: FAT.datas, corte: FAT.corte || "2026", universos: Object.fromEntries(Object.entries(FAT.universos).map(([u, ks]) => [u,
  Object.fromEntries(Object.entries(ks).map(([k, r]) => [k, { total: r.total, c25: r.calibracao_2025.media, v26: r.validacao_2026.media }]))])) } : null;
const PESOS = lerOpc("config/pesos.json"), PESOS_V1 = lerOpc("config/pesos_v1_fase1.json");
const SIMR = SIMS ? { capital: SIMS.capital, cenarios: SIMS.cenarios.map(({ serie, ...c }) => c) } : null;

// carteira de renda: renda estimada (estudo de renda em historico/variantes.json) e calendário de pagamentos dos últimos 24 meses
let RENDA = null;
if (REN) {
  const VR = lerOpc("historico/variantes.json"), cen = (id) => VR?.renda?.cenarios?.find((c) => c.id === id);
  const desde = cen("renda")?.desde || "2017-04", mBT = BT ? metricas(BT.meses.filter((x) => x.mes >= desde)) : null;
  const lim = new Date(Date.parse(R.gerado_em) - 730 * 864e5).toISOString().slice(0, 10);
  const prov = {}; for (const l of ler("dados/proventos.csv").trim().split(/\r?\n/).slice(1)) { const [t, d] = l.split(";"); if (d > lim && d <= R.gerado_em) (prov[t] ||= new Set()).add(+d.slice(5, 7)); }
  const usTicker = {}; if (fs.existsSync("dados/bdr_mapa.csv")) for (const l of ler("dados/bdr_mapa.csv").trim().split(/\r?\n/).slice(1)) { const [b, , , , tu] = l.split(";"); usTicker[b] = tu; }
  const mesesBdr = (b) => { const a = "cache/bdr/eua_" + usTicker[b] + ".json"; if (!usTicker[b] || !fs.existsSync(a)) return [];
    const lim8 = lim.replace(/-/g, ""); return [...new Set(JSON.parse(ler(a)).divs.filter(([d]) => d > lim8).map(([d]) => +d.slice(4, 6)))]; };
  const calendario = Object.entries(CART.segmentos).filter(([k]) => k !== "fundos").flatMap(([k, s]) => s.ativos.map((a) => ({ id: a.id, segmento: s.nome,
    meses: [...new Set([...(prov[a.id] || []), ...(k === "bdrs" ? mesesBdr(a.id) : [])])].sort((x, y) => x - y) })));
  RENDA = { estimativa: cen("renda") ? (({ por_mes, ...x }) => x)(cen("renda")) : null, principal_desde: cen("atual")?.acumulado_desde ?? null,
    cdi_desde: mBT ? mBT.cdi.acumulado : null, calendario };
}
const troca = (alvo, rot, sel) => `<button type="button" aria-selected="${sel}" onclick="location.href='${alvo}'">${rot}</button>`;
let t = ler("motor/template.html")
  .replace("__DATA__", seguro(ler(resF))).replace("__ETF__", seguro(ler(etfF))).replace("__CARTEIRA__", seguro(ler(cartF)))
  .replace("__DESEMP__", seguro(JSON.stringify(DES))).replace("__PERFIS__", seguro(JSON.stringify(PERF)))
  .replace("__RISCO__", seguro(JSON.stringify(RISCO))).replace("__SIMS__", seguro(JSON.stringify(SIMR)))
  .replace("__FATORES__", seguro(JSON.stringify(FATR))).replace("__MACRO__", seguro(JSON.stringify(lerOpc("dados/macro.json")))).replace("__VARIANTES__", seguro(JSON.stringify(lerOpc("historico/variantes.json")))).replace("__PESOS__", seguro(JSON.stringify({ atual: PESOS, v1: PESOS_V1 }))).replace("__HIST__", seguro(JSON.stringify(HIST)))
  .replace("__RENDA__", seguro(JSON.stringify(RENDA)))
  .replace("__ROBUSTEZ__", seguro(JSON.stringify(REN ? null : lerOpc("historico/robustez.json"))))
  .replaceAll("{{TROCA_CARTEIRA}}", troca("index.html", "Carteira principal (crescimento)", !REN) + troca("renda.html", "Carteira renda mensal", REN))
  .replaceAll("{{CARTEIRA_NOME}}", REN ? "renda mensal" : "principal (crescimento)")
  .replaceAll("{{DATA}}", br(R.gerado_em)).replaceAll("{{STATUS}}", statusTxt)
  .replaceAll("{{SMLL_DATA}}", st.smll?.carteira || br(st.smll?.data) || "–")
  .replaceAll("{{ETF_LIQ}}", st.etf_liquidez?.mes ? "média de " + st.etf_liquidez.mes : "base manual")
  .replaceAll("{{CDI}}", String(R.cdi12).replace(".", ",")).replaceAll("{{COTAS}}", br(R.cotas_fundos));
// GitHub Pages serve uma página completa: adiciona o esqueleto que o artifact acrescentava sozinho
t = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>
${t}</html>`;
fs.mkdirSync("docs", { recursive: true });
const SAIDA = REN ? "docs/renda.html" : "docs/index.html";
fs.writeFileSync(SAIDA, t);
console.log(SAIDA, t.length, "bytes ·", statusTxt);
