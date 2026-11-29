// Ranking de ETFs internacionais listados na B3 – uso: node etf_v2.mjs etfs_raw.csv saida.json
import fs from "node:fs";
const [inp, out] = process.argv.slice(2);
const num = (s) => { if (!s) return NaN; const x = s.replace(/R\$|%|\s/g, "").replace(/\./g, "").replace(",", "."); return x === "" ? NaN : +x; };
const [h, ...rows] = fs.readFileSync(inp, "utf8").trim().split(/\r?\n/);
const all = rows.map((l) => { const v = l.replace(/&amp;/g, "&").split(";");
  return { ticker: v[0], indice: v[1].replace(/&amp;/g, "&"), gestora: v[2], taxa: num(v[3]), pl: num(v[4]), liq: num(v[5]), ret12: num(v[6]), preco: v[8] ? Number(v[8]) : null }; });
const CRIPTO = /bitcoin|ether|crypto|cripto|galaxy|teva/i, RF = /aggregate|treasury|bond| agg /i, COMMOD = /silver|gold/i;
const RENDA = /high income|boosted|multiestrat/i;  // estratégias com opções/alavancagem: classe à parte
const tipo = (e) => CRIPTO.test(e.indice) ? "cripto" : RF.test(e.indice) ? "renda fixa exterior" : COMMOD.test(e.indice) ? "commodity"
  : RENDA.test(e.indice) ? "renda com opções" : "ações exterior";
all.forEach((e) => (e.tipo = tipo(e)));
const ok = Number.isFinite;
function pct(arr, k, hi) {
  const vals = arr.map((r) => r[k]).filter(ok);
  return arr.map((r) => { const x = r[k]; if (!ok(x) || vals.length < 2) return 50;
    const lt = vals.filter((v) => v < x).length, eq = vals.filter((v) => v === x).length;
    const p = (lt + (eq - 1) / 2) / (vals.length - 1) * 100; return hi ? p : 100 - p; });
}
const res = {};
for (const t of ["ações exterior", "renda fixa exterior", "cripto", "commodity", "renda com opções"]) {
  const g = all.filter((e) => e.tipo === t && e.liq >= 1 && e.pl >= 50);   // elegível: ≥ R$1 mi/dia e PL ≥ R$50 mi
  g.forEach((e) => { e.lliq = Math.log(e.liq); e.lpl = Math.log(e.pl); });
  const tx = pct(g, "taxa", false), lq = pct(g, "lliq", true), pl = pct(g, "lpl", true);
  // custo 40 · liquidez 33 · patrimônio 27 (pesos da proposta sem tracking error, que não foi obtido)
  g.forEach((e, i) => (e.nota = Math.round((0.40 * tx[i] + 0.33 * lq[i] + 0.27 * pl[i]) * 10) / 10));
  res[t] = { elegiveis: g.length, total: all.filter((e) => e.tipo === t).length,
    top: g.sort((a, b) => b.nota - a.nota).map(({ lliq, lpl, ...e }) => e) };  // todos os elegíveis, em ordem
}
fs.writeFileSync(out, JSON.stringify(res, null, 1));
for (const [t, v] of Object.entries(res)) console.log(t, v.elegiveis + "/" + v.total, v.top.map((e) => `${e.ticker} ${e.nota}`).join(", "));
