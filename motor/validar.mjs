// Verificação de qualidade dos dados antes de publicar.
// uso: node motor/validar.mjs [pasta, padrão dados]   -> grava <pasta>/qualidade.json; sai com código 1 se houver erro crítico
// Críticos (param a atualização): bases vazias/incompletas, maioria dos valores fora do plausível.
// Avisos (só registram): valores isolados estranhos, divergência entre CVM e Fundamentus, cobertura de proventos baixa.
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2] || "dados";
const ler = (f) => { const p = path.join(dir, f); if (!fs.existsSync(p)) return null;
  const [h, ...l] = fs.readFileSync(p, "utf8").trim().split(/\r?\n/); const c = h.split(";");
  return l.map((x) => { const v = x.split(";"), o = {}; c.forEach((k, i) => (o[k] = v[i] === "" ? NaN : isNaN(+v[i]) ? v[i] : +v[i])); return o; }); };
const criticos = [], avisos = [], checks = {};
const faixa = (nome, linhas, campo, min, max, { limiteCritico = 0.2, filtro = () => true } = {}) => {
  const v = (linhas || []).filter(filtro).filter((r) => Number.isFinite(r[campo]));
  const fora = v.filter((r) => r[campo] < min || r[campo] > max);
  checks[`${nome}.${campo}`] = { avaliados: v.length, fora: fora.length, exemplos: fora.slice(0, 5).map((r) => `${r.papel || r.ticker}=${r[campo]}`) };
  if (v.length && fora.length / v.length > limiteCritico) criticos.push(`${nome}: ${fora.length}/${v.length} valores de ${campo} fora de [${min}, ${max}]`);
  else if (fora.length) avisos.push(`${nome}: ${fora.length} valor(es) de ${campo} fora de [${min}, ${max}] (ex.: ${checks[`${nome}.${campo}`].exemplos.join(", ")})`);
};
const minimo = (nome, linhas, n) => { checks[`${nome}.linhas`] = linhas ? linhas.length : 0;
  if (!linhas) criticos.push(`${nome}: arquivo ausente`); else if (linhas.length < n) criticos.push(`${nome}: só ${linhas.length} linhas (mínimo ${n})`); };

const acoes = ler("acoes.csv"), fiis = ler("fiis.csv"), neg = ler("negociacao.csv"), fund = ler("fundamentos.csv"), fcvm = ler("fii_cvm.csv"), prov = ler("proventos.csv");
minimo("acoes", acoes, 150); minimo("fiis", fiis, 80); minimo("negociacao", neg, 500); minimo("fundamentos", fund, 150);
const liquidas = (acoes || []).filter((r) => r.liq2m_mil >= 1000 && r.pl > 0);
faixa("acoes", liquidas, "pvp", 0.02, 60); faixa("acoes", liquidas, "pl", 0.3, 500); faixa("acoes", liquidas, "roe", -200, 300);
faixa("acoes", liquidas, "dy", 0, 60); faixa("acoes", liquidas, "lcorr", 0, 50, { filtro: (r) => Number.isFinite(r.lcorr) });
faixa("fiis", (fiis || []).filter((r) => r.liq_mil >= 500), "pvp", 0.2, 3); faixa("fiis", (fiis || []).filter((r) => r.liq_mil >= 500), "dy12", 0, 40);
faixa("fundamentos", fund, "fscore", 0, 9, { limiteCritico: 0 }); faixa("fii_cvm", fcvm, "vacancia", 0, 1, { limiteCritico: 0.05 });
// fundos
const fj = fs.existsSync(path.join(dir, "fundos_top.json")) ? JSON.parse(fs.readFileSync(path.join(dir, "fundos_top.json"), "utf8")) : null;
checks.fundos_categorias = fj ? Object.keys(fj.cats || {}).length : 0;
if (!fj || checks.fundos_categorias < 5) criticos.push(`fundos: ${checks.fundos_categorias} categorias (mínimo 5)`);
if (fj && !(fj.cdi12 > 3 && fj.cdi12 < 30)) criticos.push(`fundos: CDI de 12 meses implausível (${fj.cdi12}%)`);
// cobertura de proventos entre as ações líquidas que pagaram algo no passado é verificada pelo número de ações líquidas com registro
if (prov && acoes) {
  const com = new Set(prov.map((r) => r.ticker));
  const liq = acoes.filter((r) => r.liq2m_mil >= 5000);
  const cobertura = liq.filter((r) => com.has(r.papel)).length / (liq.length || 1);
  checks.proventos_cobertura = +cobertura.toFixed(3);
  if (cobertura < 0.8) avisos.push(`proventos: só ${(cobertura * 100).toFixed(0)}% das ações líquidas têm histórico de proventos`);
}
// conferência cruzada: indicadores calculados pela CVM x Fundamentus (quando houver o arquivo externo)
const ext = fs.existsSync(path.join(dir, "externo", "acoes_fundamentus.csv")) ? ler(path.join("externo", "acoes_fundamentus.csv")) : null;
if (ext && acoes) {
  const e = Object.fromEntries(ext.map((r) => [r.papel, r]));
  for (const campo of ["pl", "pvp"]) {
    const difs = [];
    for (const r of liquidas) { const x = e[r.papel]; if (x && x[campo] > 0 && r[campo] > 0) difs.push([r.papel, Math.abs(Math.log(r[campo] / x[campo]))]); }
    difs.sort((a, b) => a[1] - b[1]);
    const med = difs.length ? difs[Math.floor(difs.length / 2)][1] : NaN;
    const grandes = difs.filter((d) => d[1] > Math.log(1.5));
    checks[`cruzada_${campo}`] = { comparados: difs.length, mediana_dif_pct: +((Math.exp(med) - 1) * 100).toFixed(1), divergentes_50pct: grandes.length,
      exemplos: grandes.slice(-8).map(([t, d]) => `${t} (${((Math.exp(d) - 1) * 100).toFixed(0)}%)`) };
    if (difs.length > 30 && Math.exp(med) - 1 > 0.25) criticos.push(`conferência ${campo}: mediana da diferença CVM x Fundamentus de ${((Math.exp(med) - 1) * 100).toFixed(0)}%`);
    else if (grandes.length) avisos.push(`conferência ${campo}: ${grandes.length} ação(ões) com diferença > 50% entre CVM e Fundamentus (ex.: ${checks[`cruzada_${campo}`].exemplos.join(", ")})`);
  }
}
const out = { data: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), ok: !criticos.length, criticos, avisos, checks };
fs.writeFileSync(path.join(dir, "qualidade.json"), JSON.stringify(out, null, 1));
console.log(`qualidade: ${criticos.length} crítico(s), ${avisos.length} aviso(s)`);
for (const c of criticos) console.log("  CRÍTICO:", c);
for (const a of avisos) console.log("  aviso:", a);
if (criticos.length) process.exit(1);
