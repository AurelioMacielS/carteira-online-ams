// Painel de risco da carteira atual (últimos 12 meses de retornos diários ajustados + cenários de crise por classe).
// uso: node motor/risco.mjs historico/carteira_AAAA-MM.json   -> historico/risco.json
// Precisa do cache de preços (cache/precos.json) e, para fundos, de cache/fundos.json (gerados na coleta mensal).
import fs from "node:fs";
import path from "node:path";
import { painelPrecos, CACHE } from "./pit.mjs";
import { carregarTesouro } from "./tesouro.mjs";

const cartF = process.argv[2];
const C = JSON.parse(fs.readFileSync(cartF, "utf8"));
const painel = await painelPrecos();
const fundos = fs.existsSync(path.join(CACHE, "fundos.json")) ? JSON.parse(fs.readFileSync(path.join(CACHE, "fundos.json"), "utf8")).series : {};
const tesouro = carregarTesouro(path.join(CACHE, "tesouro", "precos.csv"));
const perfis = fs.existsSync("config/perfis.json") ? JSON.parse(fs.readFileSync("config/perfis.json", "utf8")) : null;

// datas: pregões dos últimos 12 meses (BOVA11)
const bova = painel.BOVA11 || [];
const fim = bova.at(-1)[0], d0 = new Date(fim.slice(0, 4) + "-" + fim.slice(4, 6) + "-" + fim.slice(6) + "T00:00:00Z"); d0.setUTCFullYear(d0.getUTCFullYear() - 1);
const ini = d0.toISOString().slice(0, 10).replace(/-/g, "");
const dias = bova.filter((x) => x[0] > ini).map((x) => x[0]);
const serieAtivo = (k, id) => {
  const m = {};
  if (id.startsWith("TD:")) for (const [d, pu] of tesouro[id]?.s || []) m[d.replace(/-/g, "")] = pu;
  else if (k === "fundos") for (const [d, q] of fundos[id] || []) m[d.replace(/-/g, "")] = q;
  else for (const [d, f] of painel[id] || []) m[d] = f;
  // retornos diários alinhados às datas (dia sem preço = 0, carrega o último)
  let ult = null; const r = [];
  for (const d of dias) { const p = m[d]; if (p > 0 && ult > 0) r.push(p / ult - 1); else r.push(0); if (p > 0) ult = p; }
  return r;
};
const ativos = Object.entries(C.segmentos).flatMap(([k, s]) => s.ativos.map((a) => ({ k, seg: s.nome, id: a.id, nome: a.nome, grupo: a.grupo, w: a.peso / 100 })));
const totW = ativos.reduce((s, a) => s + a.w, 0); for (const a of ativos) a.w /= totW;
for (const a of ativos) a.r = serieAtivo(a.k, a.id);
const n = dias.length;
const port = Array.from({ length: n }, (_, i) => ativos.reduce((s, a) => s + a.w * a.r[i], 0));
const media = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const desv = (v) => { const m = media(v); return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)); };
const volAnual = desv(port) * Math.sqrt(252);
// perda mensal num mês ruim: 5º pior percentil das janelas de 21 pregões (histórico)
const janelas = []; for (let i = 21; i <= n; i++) janelas.push(port.slice(i - 21, i).reduce((p, r) => p * (1 + r), 1) - 1);
janelas.sort((a, b) => a - b);
const var95 = janelas[Math.floor(janelas.length * 0.05)];
let v = 1, pico = 1, dd = 0; for (const r of port) { v *= 1 + r; pico = Math.max(pico, v); dd = Math.min(dd, v / pico - 1); }
// contribuição de cada segmento para o risco (covariância com a carteira)
const segs = [...new Set(ativos.map((a) => a.k))];
const serieSeg = Object.fromEntries(segs.map((k) => { const as = ativos.filter((a) => a.k === k), ws = as.reduce((s, a) => s + a.w, 0);
  return [k, { nome: as[0].seg, peso: ws, r: Array.from({ length: n }, (_, i) => as.reduce((s, a) => s + a.w * a.r[i], 0) / ws) }]; }));
const mp = media(port), varP = port.reduce((s, x) => s + (x - mp) ** 2, 0) / (n - 1);
const contrib = Object.fromEntries(segs.map((k) => { const s = serieSeg[k], ms = media(s.r);
  const cov = s.r.reduce((t, x, i) => t + (x - ms) * (port[i] - mp), 0) / (n - 1); return [k, { nome: s.nome, peso: s.peso, risco: s.peso * cov / varP }]; }));
const corr = (a, b) => { const ma = media(a), mb = media(b); let num = 0, da = 0, db = 0; for (let i = 0; i < a.length; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return num / Math.sqrt(da * db); };
const correlacoes = Object.fromEntries(segs.map((a) => [a, Object.fromEntries(segs.map((b) => [b, corr(serieSeg[a].r, serieSeg[b].r)]))]));
// concentração por setor/segmento de FII e maiores posições
const porGrupo = {}; for (const a of ativos) if (a.k !== "fundos" && a.k !== "intl") porGrupo[a.grupo] = (porGrupo[a.grupo] || 0) + a.w;
const grupos = Object.entries(porGrupo).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([g, w]) => ({ grupo: g, peso: w }));
// cenários de crise: retorno de cada classe na crise × peso da classe na carteira atual
const classeDe = { acoes: "acoes", bancos: "acoes", small: "small", fiis: "fiis", intl: "intl", fundos: "rf" };
const pesoClasse = {}; for (const [k, s] of Object.entries(contrib)) pesoClasse[classeDe[k]] = (pesoClasse[classeDe[k]] || 0) + s.peso;
const crises = perfis ? Object.fromEntries(Object.entries(perfis.crises_classes).map(([nome, c]) => [nome, Object.entries(pesoClasse).reduce((s, [k, w]) => s + w * (c[k] ?? 0), 0)])) : {};
const out = { data_base: fim.replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3"), janela: "12 meses de retornos diários", volatilidade_anual: volAnual, perda_mes_ruim_95: var95,
  maior_queda_12m: dd, contribuicao: contrib, correlacoes, concentracao: grupos, maior_posicao: Math.max(...ativos.map((a) => a.w)), crises, peso_classe: pesoClasse };
const RDIR = process.env.CARTEIRA === "renda" ? "historico/renda" : "historico";       // CARTEIRA=renda: carteira de renda
fs.mkdirSync(RDIR, { recursive: true });
fs.writeFileSync(path.join(RDIR, "risco.json"), JSON.stringify(out, null, 1));
const p = (x) => ((x * 100).toFixed(1) + "%").padStart(7);
console.log(`risco: vol ${p(volAnual)} | mês ruim (5%) ${p(var95)} | maior queda 12m ${p(dd)}`);
console.log("contribuição ao risco:", Object.values(contrib).map((c) => `${c.nome} peso ${p(c.peso)} risco ${p(c.risco)}`).join(" · "));
console.log("crises:", Object.entries(crises).map(([k, v]) => `${k} ${p(v)}`).join(" · "));
