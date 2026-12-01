// Poder de previsão de cada critério (IC = correlação de postos de Spearman entre a subnota em D e o retorno total de D até o mês seguinte).
// uso: node --max-old-space-size=12288 backtest/fatores.mjs [inicio AAAA-MM]
// Separa calibração (2025) e validação (2026) para evitar "decorar" o passado. Saída: historico/fatores.json
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { contexto, gravarDados, dyFiiNoMes } from "./dados_em.mjs";
import { precoEm, retornoTotal } from "../motor/pit.mjs";

export function spearman(x, y) {
  const par = x.map((v, i) => [v, y[i]]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
  const n = par.length; if (n < 8) return NaN;
  const rank = (arr) => { const idx = arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]); const r = Array(n);
    for (let i = 0; i < n;) { let j = i; while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2; i = j + 1; } return r; };
  const rx = rank(par.map((p) => p[0])), ry = rank(par.map((p) => p[1])), m = (n - 1) / 2;
  let num = 0, dx = 0, dy = 0; for (let i = 0; i < n; i++) { num += (rx[i] - m) * (ry[i] - m); dx += (rx[i] - m) ** 2; dy += (ry[i] - m) ** 2; }
  return num / Math.sqrt(dx * dy);
}
export function resumoIC(ics) {
  const v = ics.filter(Number.isFinite); if (!v.length) return { media: null, t: null, positivos: 0, meses: 0 };
  const m = v.reduce((a, b) => a + b, 0) / v.length, sd = v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) : NaN;
  return { media: m, t: sd ? m / (sd / Math.sqrt(v.length)) : null, positivos: v.filter((x) => x > 0).length, meses: v.length };
}

if (process.argv[1]?.endsWith("fatores.mjs")) {
  const inicio = process.argv[2] || "2025-01";
  const CORTE = process.env.CORTE || (inicio < "2020" ? "2020" : "2026");
  const SAIDA = process.env.FATORES_JSON || "historico/fatores.json";
  const ctx = await contexto();
  const ult = ctx.painel.BOVA11.at(-1)[0].replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
  const fimMes = (a, m) => new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
  const datas = [];
  for (let a = +inicio.slice(0, 4), m = +inicio.slice(5) - 1; ; m++) { if (m === 0) { a--; m = 12; } if (m > 12) { a++; m = 1; } const D = fimMes(a, m); if (D >= ult) break; datas.push(D); }
  const UNIV = ["acoes", "fin", "small", "fii_papel", "fii_tijolo"];
  const ic = {}, notasHist = {};                                       // ic[universo][criterio] = [{mes, ic}]
  const add = (u, k, mes, v) => ((ic[u] ||= {})[k] ||= []).push({ mes, ic: v });
  for (let i = 0; i < datas.length; i++) {
    const D = datas[i], F = i + 1 < datas.length ? datas[i + 1] : ult, mes = F.slice(0, 7);
    const dir = path.join("saida", "backtest", D);
    gravarDados(ctx, D, dir);
    execFileSync(process.execPath, ["motor/ranking_v2.mjs", dir, path.join(dir, "completo.json"), path.join(dir, "smll.txt")],
      { env: { ...process.env, SAIDA_COMPLETA: "1" }, stdio: ["ignore", "ignore", "inherit"] });
    const R = JSON.parse(fs.readFileSync(path.join(dir, "completo.json"), "utf8")).todas;
    // histórico compacto das notas (para a ficha de cada ativo): nota e posição no seu grupo
    const notasMes = {};
    for (const [g, l] of [["acoes", R.acoes], ["small", R.small], ["fiis", R.fiis]]) [...l].sort((x, y) => y.nota - x.nota)
      .forEach((r, i) => { if (!notasMes[r.papel] || g !== "small") notasMes[r.papel] = [r.nota, i + 1, g]; });
    notasHist[F.slice(0, 7)] = notasMes;
    const ret = (t, fii) => { const p0 = precoEm(ctx.painel[t], D), p1 = precoEm(ctx.painel[t], F);
      return fii ? (p0 > 0 && p1 > 0 ? p1 / p0 - 1 + dyFiiNoMes(ctx, t, D.slice(0, 7), p0) : NaN) : retornoTotal(p0, p1, ctx.prov[t], D, F); };
    const grupos = { acoes: R.acoes.filter((r) => !r.fin), fin: R.acoes.filter((r) => r.fin), small: R.small,
      fii_papel: R.fiis.filter((r) => r.papelOuFof), fii_tijolo: R.fiis.filter((r) => !r.papelOuFof) };
    for (const u of UNIV) {
      const g = grupos[u]; if (!g?.length) continue;
      const y = g.map((r) => ret(r.papel, u.startsWith("fii")));
      add(u, "nota", mes, spearman(g.map((r) => r.nota), y));
      add(u, "alertas(−)", mes, spearman(g.map((r) => -r.alertas), y));
      for (const k of Object.keys(g[0].sub || {})) add(u, k, mes, spearman(g.map((r) => r.sub?.[k]), y));
    }
    process.stdout.write(".");
  }
  console.log();
  const out = { gerado_em: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), datas: [datas[0], datas.at(-1)], corte: CORTE, universos: {} };
  for (const [u, ks] of Object.entries(ic)) {
    out.universos[u] = {};
    // CORTE (AAAA): meses antes do corte = calibração; a partir dele = validação (padrão 2026; no histórico longo, 2020)
    for (const [k, l] of Object.entries(ks)) out.universos[u][k] = { calibracao_2025: resumoIC(l.filter((x) => x.mes < CORTE).map((x) => x.ic)),
      validacao_2026: resumoIC(l.filter((x) => x.mes >= CORTE).map((x) => x.ic)), total: resumoIC(l.map((x) => x.ic)), meses: l };
  }
  fs.writeFileSync(SAIDA, JSON.stringify(out, null, 1));
  const ant = fs.existsSync("historico/notas.json") ? JSON.parse(fs.readFileSync("historico/notas.json", "utf8")) : {};
  fs.writeFileSync("historico/notas.json", JSON.stringify({ ...ant, ...notasHist }));
  const f = (x) => (x == null ? "   –  " : (x >= 0 ? "+" : "") + x.toFixed(3));
  for (const [u, ks] of Object.entries(out.universos)) {
    console.log(`\n== ${u}   (IC médio · t · meses positivos)   antes de ${CORTE} (calibração)   desde ${CORTE} (validação)`);
    for (const [k, r] of Object.entries(ks).sort((a, b) => (b[1].total.media ?? -9) - (a[1].total.media ?? -9)))
      console.log(`  ${k.padEnd(14)} total ${f(r.total.media)} t=${f(r.total.t)} ${String(r.total.positivos).padStart(2)}/${r.total.meses}   |  ${f(r.calibracao_2025.media)} (${r.calibracao_2025.positivos}/${r.calibracao_2025.meses})   |  ${f(r.validacao_2026.media)} (${r.validacao_2026.positivos}/${r.validacao_2026.meses})`);
  }
}
