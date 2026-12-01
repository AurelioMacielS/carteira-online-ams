// Versão app (PWA) enxuta para o celular: carteira, respostas da pesquisa (top 10 por classe) e gráfico comparativo.
// uso: node motor/app.mjs saida/resultado.json saida/etf.json historico/carteira_AAAA-MM.json
// Gera em docs/: app.html, app.json (dados), manifest.webmanifest, sw.js (offline) e ícones PNG.
import fs from "node:fs";
import zlib from "node:zlib";
import { metricas } from "./metricas.mjs";

const [resF, etfF, cartF] = process.argv.slice(2);
const ler = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const opc = (f) => (fs.existsSync(f) ? ler(f) : null);
const R = ler(resF), E = ler(etfF), C = ler(cartF);
// CARTEIRA=renda: dados da carteira "Renda mensal" (docs/app_renda.json); o app alterna entre as duas
const REN = process.env.CARTEIRA === "renda", HDIR = REN ? "historico/renda" : "historico";
const PF = REN ? null : opc("config/perfis.json"), BT = opc(REN ? "historico/backtest_renda.json" : "historico/backtest.json"), REAL = opc(HDIR + "/desempenho.json") || { meses: [] };
const r1 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);

// carteira (pesos do perfil padrão; o app recalcula ao trocar de perfil)
const carteira = Object.entries(C.segmentos).map(([k, s]) => ({ k, nome: s.nome, peso: s.peso,
  ativos: s.ativos.map((a) => ({ id: a.id, nome: a.nome, grupo: a.grupo, nota: r1(a.nota), situacao: a.situacao })) }));
const perfis = PF ? Object.fromEntries(Object.entries(PF.perfis).filter(([k]) => k !== "iguais").map(([k, p]) => [k, { nome: p.nome, pesos: C.segmentos.bdrs && p.pesos_segmento.bdrs == null ? { ...p.pesos_segmento, intl: p.pesos_segmento.intl / 2, bdrs: p.pesos_segmento.intl / 2 } : p.pesos_segmento,
  vol: r4(p.volatilidade_hist), queda: r4(p.maior_queda) }])) : null;
// respostas da pesquisa: top 10 por classe com 3 números-chave
const ac = (l) => (l || []).slice(0, 10).map((x) => ({ t: x.papel, n: r1(x.nota), g: x.setor, a: x.alertas?.length || 0,
  k: [["P/L", x.pl], ["ROE", x.roe, "%"], ["DY", x.dy, "%"]] }));
const pesquisa = [
  { id: "acoes", nome: "Ações", itens: ac(R.acoes.top) },
  { id: "bancos", nome: "Bancos e seguros", itens: ac(R.acoes.financeiras) },
  { id: "small", nome: "Small caps", itens: ac(R.small.top) },
  { id: "fiis", nome: "FIIs", itens: (R.fiis.top || []).slice(0, 10).map((x) => ({ t: x.papel, n: r1(x.nota), g: x.segmento, a: x.alertas?.length || 0,
    k: [["P/VP", x.pvp], ["DY", x.dy12, "%"], ["Vac.", x.vacancia, "%"]] })) },
  ...(R.bdrs ? [{ id: "bdrs", nome: "BDRs (ações de fora)", itens: ac(R.bdrs.top).map((x, i) => ({ ...x, g: `${R.bdrs.top[i].ticker_us} · ${x.g}` })) }] : []),
  { id: "intl", nome: "Exterior (ETFs)", itens: (E["ações exterior"]?.top || []).slice(0, 10).map((x) => ({ t: x.ticker, n: r1(x.nota), g: x.indice, a: 0,
    k: [["Taxa", x.taxa, "%"], ["Liq. mi", x.liq], ["12m", x.ret12, "%"]] })) },
  { id: "rf", nome: "Renda fixa", itens: Object.values(R.tesouro || {}).map((x) => ({ t: x.nome, n: null, g: "Tesouro Direto", a: 0,
    k: [[x.id?.includes("Selic") ? "Selic +" : "Taxa", x.taxa_aa, "%"], ["12m", x.ret12 == null ? null : x.ret12 * 100, "%"], ["Vence", x.vencimento ? x.vencimento.slice(0, 4) : null]] })) },
];
// gráfico: simulação + meses reais
const reais = new Set(REAL.meses.map((m) => m.mes));          // mês real substitui o simulado de mesmo nome
const meses = [...(BT ? BT.meses.filter((m) => !reais.has(m.mes)).map((m) => ({ ...m, simulado: true })) : []), ...REAL.meses].sort((a, b) => a.mes.localeCompare(b.mes))
  .map((m) => ({ m: m.mes, s: m.simulado ? 1 : 0, c: r4(m.carteira), r: r4(m.referencia), i: r4(m.ibov_bova11), f: r4(m.ifix_xfix11), d: r4(m.cdi) }));
const app = { gerado_em: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), base: R.gerado_em, revisao_completa: C.revisao_completa !== false,
  mudancas: (C.mudancas || []).map((x) => ({ seg: x.segmento, tipo: x.tipo, ativo: x.ativo, motivo: x.motivo })),
  carteira, perfis, perfis_periodo: PF?.periodo, padrao: PF?.padrao || "moderado", pesquisa, meses, inicio_simulacao: BT?.inicio, fim_simulacao: BT?.fim };
// capa realista: resultado com custos e IR (simulação), carteira preguiçosa e CDI líquido (historico/robustez.json, variantes.json)
{ const RB = opc("historico/robustez.json"), VR = opc("historico/variantes.json"), cen = (id) => VR?.renda?.cenarios?.find((c) => c.id === id);
  if (!REN && RB) app.realista = { com_custos: RB.resumo.carteira_com_custos, sem_custos: RB.resumo.carteira_sem_custos, preguicosa: RB.resumo.preguicosa_com_custos,
    cdi_liquido: RB.resumo.cdi_liquido, aleatorias: RB.aleatorias.com_custos.percentil };
  if (REN && cen("renda")) app.realista = { com_custos: cen("renda").acumulado, sem_custos: BT?.metricas?.carteira?.acumulado ?? null, preguicosa: RB?.resumo?.preguicosa_com_custos ?? null,
    cdi_liquido: RB?.resumo?.cdi_liquido ?? null }; }
fs.mkdirSync("docs", { recursive: true });
if (REN) {
  const cen = (id) => opc("historico/variantes.json")?.renda?.cenarios?.find((c) => c.id === id);
  const r = cen("renda"); app.renda = r ? { renda_media_mes: r.renda_media_mes, renda_12m_rs_por_100k: r.renda_12m_rs_por_100k, acumulado_desde: r.acumulado_desde, principal_desde: cen("atual")?.acumulado_desde ?? null } : {};
  fs.writeFileSync("docs/app_renda.json", JSON.stringify(app));
  console.log("app (renda):", Math.round(JSON.stringify(app).length / 1024), "KB de dados");
  process.exit(0);
}
fs.writeFileSync("docs/app.json", JSON.stringify(app));

// páginas e PWA
const versao = new Date().toISOString().replace(/\D/g, "").slice(0, 12);
fs.writeFileSync("docs/app.html", fs.readFileSync("motor/app_template.html", "utf8").replaceAll("{{VERSAO}}", versao));
fs.writeFileSync("docs/manifest.webmanifest", JSON.stringify({
  name: "Carteira modelo", short_name: "Carteira", description: "Triagem mensal por dados públicos (B3, CVM, Banco Central). Estudo, não recomendação.",
  start_url: "./app.html", scope: "./", display: "standalone", orientation: "portrait", background_color: "#f6f7f5", theme_color: "#0b3d2e", lang: "pt-BR",
  icons: [{ src: "icon-192.png", sizes: "192x192", type: "image/png" }, { src: "icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }] }, null, 1));
fs.writeFileSync("docs/sw.js", `// offline: guarda o app; os dados (app.json) vêm da rede quando há conexão e do cache quando não há
const CACHE = "carteira-${versao}";
const BASE = ["./app.html", "./app.json", "./app_renda.json", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(BASE)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url); if (e.request.method !== "GET" || u.origin !== location.origin) return;
  if (u.pathname.endsWith(".json") || u.pathname.endsWith("app.html")) {
    e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
  } else e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
`);
// ícones PNG (desenhados aqui: fundo verde, três barras subindo e linha de tendência)
function png(n) {
  const px = Buffer.alloc(n * n * 4);
  const set = (x, y, [r, g, b]) => { if (x < 0 || y < 0 || x >= n || y >= n) return; const i = (y * n + x) * 4; px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255; };
  const verde = [15, 107, 79], claro = [226, 240, 234], branco = [255, 255, 255];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) set(x, y, verde);
  const u = n / 16, base = Math.round(12.2 * u);
  [[4, 8.4], [7, 6.2], [10, 4.0]].forEach(([cx, top]) => { for (let y = Math.round(top * u); y < base; y++) for (let x = Math.round(cx * u); x < Math.round((cx + 2) * u); x++) set(x, y, claro); });
  const pts = [[3.4, 9.8], [6.4, 8.0], [9.4, 6.6], [12.8, 3.2]];
  for (let s = 0; s < pts.length - 1; s++) { const [x0, y0] = pts[s], [x1, y1] = pts[s + 1];
    for (let t = 0; t <= 1; t += 1 / (n * 2)) { const x = (x0 + (x1 - x0) * t) * u, y = (y0 + (y1 - y0) * t) * u;
      for (let dy = -u * 0.32; dy <= u * 0.32; dy++) for (let dx = -u * 0.32; dx <= u * 0.32; dx++) set(Math.round(x + dx), Math.round(y + dy), branco); } }
  const raw = Buffer.alloc((n * 4 + 1) * n); for (let y = 0; y < n; y++) { raw[y * (n * 4 + 1)] = 0; px.copy(raw, y * (n * 4 + 1) + 1, y * n * 4, (y + 1) * n * 4); }
  const crcT = Array.from({ length: 256 }, (_, k) => { let c = k; for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(n, 0); ihdr.writeUInt32BE(n, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
for (const [f, n] of [["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]]) fs.writeFileSync("docs/" + f, png(n));
console.log(`app: ${(fs.statSync("docs/app.json").size / 1024).toFixed(0)} KB de dados · ${meses.length} meses no gráfico · versão ${versao}`);
