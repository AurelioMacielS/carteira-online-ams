// Índice IFIX oficial da B3 (fechamento diário), desde 2011. O IFIX é um índice de retorno total: considera os rendimentos
// dos FIIs reinvestidos. Antes o sistema media o IFIX pelo ETF XFIX11, que só existe desde nov/2020 e distribui os
// rendimentos (o preço sozinho subestima o índice).
// uso: node coleta/indices.mjs   ->  dados/ifix.csv e dados/bdrx.csv (data;valor)
import fs from "node:fs";

const API = "https://sistemaswebb3-listados.b3.com.br/indexStatisticsProxy/IndexCall/GetPortfolioDay/";
const q = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  for (let t = 1; t <= 5; t++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (r.ok) return await r.json(); throw new Error("HTTP " + r.status); }
    catch (e) { if (t === 5) throw e; await espera(2000 * t); }
  }
}
const num = (s) => (s == null ? NaN : Number(String(s).replace(/\./g, "").replace(",", ".")));

export async function serieIndice(indice, anoIni = 2011) {
  const out = {};
  const anoFim = Number(new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).slice(0, 4));
  for (let a = anoIni; a <= anoFim; a++) {
    const j = await get(API + q({ index: indice, language: "pt-br", year: String(a) }));
    for (const r of j?.results || [])
      for (let m = 1; m <= 12; m++) {
        const v = num(r[`rateValue${m}`]);
        if (v > 0) out[`${a}-${String(m).padStart(2, "0")}-${String(r.day).padStart(2, "0")}`] = v;
      }
    await espera(400);
  }
  return out;
}

if (process.argv[1]?.endsWith("indices.mjs")) {
  // IFIX (FIIs) e BDRX (BDRs não patrocinados): índices oficiais da B3, usados como referência de cada segmento
  for (const [indice, arq, ini] of [["IFIX", "dados/ifix.csv", 2011], ["BDRX", "dados/bdrx.csv", 2012]]) {
    const ant = fs.existsSync(arq) ? Object.fromEntries(fs.readFileSync(arq, "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(";")).map(([d, v]) => [d, +v])) : {};
    let novo = {};
    try { novo = await serieIndice(indice, ini); } catch (e) { console.log(`FALHA ao baixar o ${indice}:`, String(e)); }
    const s = { ...ant, ...novo }, datas = Object.keys(s).sort();
    if (!datas.length) { console.log(`${indice}: sem dados`); process.exitCode = 1; continue; }
    fs.writeFileSync(arq, ["data;valor", ...datas.map((d) => `${d};${s[d]}`)].join("\n") + "\n");
    console.log(`${indice}: ${datas.length} dias (${datas[0]} a ${datas.at(-1)}), ${Object.keys(novo).length} nesta coleta`);
  }
}
