// Calibra os pesos dos critérios com o IC (historico/fatores.json) de um período, pela mesma regra da Fase 2:
//   peso novo = peso da Fase 1 × (1 + IC/0,05), limitado a 0,5–2 vezes; critério com peso 0 entra com 0,05 se IC > 0,02.
// Universo com menos de MIN_MESES de IC no período (ex.: FIIs antes de 2020) mantém os pesos atuais.
// uso: node backtest/calibrar.mjs [inicio AAAA-MM] [fim exclusivo AAAA-MM] [saída]
//   padrão: 2012-01 a 2020-01 (só dados anteriores à validação) -> config/pesos_calibrado_2012_2019.json
import fs from "node:fs";

const [INI = "2012-01", FIM = "2020-01", SAIDA = "config/pesos_calibrado_2012_2019.json"] = process.argv.slice(2);
const MIN_MESES = 24;
const BASE = JSON.parse(fs.readFileSync("config/pesos_v1_fase1.json", "utf8"));
const ATUAL = JSON.parse(fs.readFileSync("config/pesos.json", "utf8"));
const FT = JSON.parse(fs.readFileSync("historico/fatores.json", "utf8"));
const UNIV = { acoes: "acoes", small: "small", financeiras: "fin", fii_papel: "fii_papel", fii_tijolo: "fii_tijolo" };

export function calibrarPeso(base, ic) {
  if (!Number.isFinite(ic)) return base;
  if (!base) return ic > 0.02 ? 0.05 : 0;
  return +(base * Math.min(2, Math.max(0.5, 1 + ic / 0.05))).toFixed(3);
}

if (process.argv[1]?.endsWith("calibrar.mjs")) {
  const out = { _nota: `Calibrado com o IC de ${INI} a ${FIM} (exclusive): peso da Fase 1 × (1 + IC/0,05), limitado a 0,5–2x; critério com peso 0 entra com 0,05 se IC > 0,02. Universos com menos de ${MIN_MESES} meses de IC mantêm os pesos atuais.` };
  for (const [cfg, u] of Object.entries(UNIV)) {
    const ks = FT.universos[u] || {};
    const icDe = (k) => { const v = (ks[k]?.meses || []).filter((x) => x.mes >= INI && x.mes < FIM).map((x) => x.ic).filter(Number.isFinite);
      return { media: v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN, n: v.length }; };
    const n = Math.max(0, ...Object.keys(BASE[cfg]).map((k) => icDe(k).n));
    if (n < MIN_MESES) { out[cfg] = { ...ATUAL[cfg] }; console.log(`${cfg.padEnd(12)} ${n} meses de IC: mantém os pesos atuais`); continue; }
    out[cfg] = {};
    for (const k of new Set([...Object.keys(BASE[cfg]), ...Object.keys(ATUAL[cfg])])) out[cfg][k] = calibrarPeso(BASE[cfg][k] ?? 0, icDe(k).media);
    const tw = Object.values(out[cfg]).reduce((a, b) => a + b, 0);
    console.log(`${cfg.padEnd(12)} ${n} meses: ` + Object.entries(out[cfg]).filter(([, w]) => w).map(([k, w]) => `${k} ${(w / tw * 100).toFixed(0)}%`).join(" · "));
  }
  fs.writeFileSync(SAIDA, JSON.stringify(out, null, 2));
  console.log("->", SAIDA);
}
