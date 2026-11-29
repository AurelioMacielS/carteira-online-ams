// Tesouro Direto (dados oficiais do Tesouro Transparente): preços diários de cada título e títulos de referência em uma data.
// Fonte: https://www.tesourotransparente.gov.br/ckan/dataset/taxas-dos-titulos-ofertados-pelo-tesouro-direto (PrecoTaxaTesouroDireto.csv)
// Só títulos sem cupom (Selic, IPCA+ principal, Prefixado): o retorno de quem segura o título é a variação do PU.
import fs from "node:fs";
import path from "node:path";

export const URL_TESOURO = "https://www.tesourotransparente.gov.br/ckan/dataset/df56aa42-484a-4a59-8184-7676580c81e3/resource/796d2059-14e9-44e3-80c9-2d9e30b405c1/download/precotaxatesourodireto.csv";
export const CUSTODIA_AA = 0.002;          // taxa de custódia da B3: 0,20% ao ano sobre o saldo
const TIPOS = { "Tesouro Selic": "selic", "Tesouro IPCA+": "ipca", "Tesouro Prefixado": "pre" };
const br2iso = (d) => d.split("/").reverse().join("-");
const num = (s) => Number(String(s).replace(/\./g, "").replace(",", "."));

export async function baixarTesouro(cache = "cache") {
  const dir = path.join(cache, "tesouro"), arq = path.join(dir, "precos.csv");
  if (fs.existsSync(arq) && Date.now() - fs.statSync(arq).mtimeMs < 20 * 3600e3) return arq;
  fs.mkdirSync(dir, { recursive: true });
  const r = await fetch(URL_TESOURO); if (!r.ok) throw new Error("Tesouro: HTTP " + r.status);
  fs.writeFileSync(arq, Buffer.from(await r.arrayBuffer()));
  return arq;
}
// séries: id -> {tipo, venc, nome, s:[[data, pu, taxa]]}
export function carregarTesouro(arq = "cache/tesouro/precos.csv") {
  if (!fs.existsSync(arq)) return {};
  const series = {};
  for (const l of fs.readFileSync(arq, "latin1").split(/\r?\n/).slice(1)) {
    const v = l.split(";"); const tipo = TIPOS[v[0]]; if (!tipo) continue;
    const venc = br2iso(v[1]), id = `TD:${v[0]} ${v[1].slice(6)}`;
    (series[id] ||= { id, tipo, venc, nome: `${v[0]} ${v[1].slice(6)}`, s: [] }).s.push([br2iso(v[2]), num(v[7]), num(v[4])]);
  }
  for (const x of Object.values(series)) x.s.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return series;
}
export function puEm(serie, D) { let r = NaN; for (const [d, pu] of serie?.s || []) { if (d <= D) r = pu; else break; } return r; }
const addAnos = (D, a) => { const d = new Date(D + "T00:00:00Z"); d.setUTCMonth(d.getUTCMonth() + Math.round(a * 12)); return d.toISOString().slice(0, 10); };
// títulos de referência em D: Selic de 2–3 anos, IPCA+ perto de 5 anos, Prefixado perto de 3 anos (que estavam à venda em D)
export function referenciasEm(series, D) {
  const alvo = { selic: 2.5, ipca: 5, pre: 3 }, out = {};
  for (const [tipo, anos] of Object.entries(alvo)) {
    const venc = addAnos(D, anos);
    const cands = Object.values(series).filter((x) => x.tipo === tipo && x.venc > addAnos(D, 1) && x.s.some((p) => p[0] <= D && p[0] >= addAnos(D, -0.05)));
    if (!cands.length) continue;
    const t = cands.sort((a, b) => Math.abs(new Date(a.venc) - new Date(venc)) - Math.abs(new Date(b.venc) - new Date(venc)))[0];
    const pu = puEm(t, D);
    const taxa = (t.s.filter((p) => p[0] <= D).at(-1) || [])[2];
    // 12 meses: do próprio título; se ele é novo, do título do mesmo tipo com vencimento mais próximo que já existia há 1 ano
    const comHist = cands.filter((x) => puEm(x, addAnos(D, -1)) > 0)
      .sort((a, b) => Math.abs(new Date(a.venc) - new Date(venc)) - Math.abs(new Date(b.venc) - new Date(venc)));
    const h = puEm(t, addAnos(D, -1)) > 0 ? t : comHist[0];
    const ret12 = h ? puEm(h, D) / puEm(h, addAnos(D, -1)) - 1 - CUSTODIA_AA : null;   // líquido de custódia
    out[tipo] = { id: t.id, nome: t.nome, vencimento: t.venc, pu, taxa_aa: taxa, ret12, ret12_de: h?.nome };
  }
  return out;
}

export function nivelTesouroEm(series, id, D) {
  const pu = puEm(series[id], D); if (!(pu > 0)) return NaN;
  const anos = (new Date(D + "T00:00:00Z") - Date.UTC(2000, 0, 1)) / (365.25 * 864e5);
  return pu * Math.exp(-CUSTODIA_AA * anos);
}
