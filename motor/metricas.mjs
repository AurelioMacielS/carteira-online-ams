// Métricas de desempenho a partir de retornos mensais. Funções puras (testadas em testes/).
export const acumulado = (rs) => rs.reduce((p, r) => (r == null || !Number.isFinite(r) ? p : p * (1 + r)), 1) - 1;
export function anualizado(rs) { const v = rs.filter(Number.isFinite); return v.length ? (1 + acumulado(v)) ** (12 / v.length) - 1 : null; }
export function volatilidadeAnual(rs) {
  const v = rs.filter(Number.isFinite); if (v.length < 2) return null;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) * Math.sqrt(12);
}
export function maiorQueda(rs) {           // drawdown máximo da curva acumulada (fim de mês)
  let v = 1, pico = 1, dd = 0;
  for (const r of rs) { if (!Number.isFinite(r)) continue; v *= 1 + r; pico = Math.max(pico, v); dd = Math.min(dd, v / pico - 1); }
  return dd;
}
export function sharpe(rs, rf) {            // excesso sobre o CDI, anualizado
  const ex = rs.map((r, i) => (Number.isFinite(r) && Number.isFinite(rf[i]) ? r - rf[i] : NaN)).filter(Number.isFinite);
  if (ex.length < 2) return null;
  const m = ex.reduce((a, b) => a + b, 0) / ex.length, sd = Math.sqrt(ex.reduce((a, b) => a + (b - m) ** 2, 0) / (ex.length - 1));
  return sd ? (m / sd) * Math.sqrt(12) : null;
}
export function metricas(meses) {
  const s = (k) => meses.map((m) => (m[k] == null ? NaN : m[k]));
  const cdi = s("cdi");
  const um = (k) => ({ acumulado: acumulado(s(k)), anualizado: anualizado(s(k)), volatilidade: volatilidadeAnual(s(k)), maior_queda: maiorQueda(s(k)),
    sharpe: k === "cdi" ? null : sharpe(s(k), cdi) });
  const c = s("carteira"), ib = s("ibov_bova11");
  const ref = s("referencia");
  return { meses: meses.length, carteira: um("carteira"), referencia: um("referencia"), ibov_bova11: um("ibov_bova11"), ifix_xfix11: um("ifix_xfix11"), cdi: um("cdi"),
    meses_acima_referencia: c.filter((r, i) => Number.isFinite(r) && Number.isFinite(ref[i]) && r > ref[i]).length,
    meses_acima_ibov: c.filter((r, i) => Number.isFinite(r) && Number.isFinite(ib[i]) && r > ib[i]).length,
    meses_acima_cdi: c.filter((r, i) => Number.isFinite(r) && Number.isFinite(cdi[i]) && r > cdi[i]).length };
}
