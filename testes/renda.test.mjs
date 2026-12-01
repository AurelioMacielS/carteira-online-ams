import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("carteira de renda: pesos somam 100% e não há ETFs", () => {
  const c = JSON.parse(fs.readFileSync("config/carteira_renda.json", "utf8"));
  const soma = Object.values(c.pesos_segmento).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(soma - 1) < 1e-9, `soma ${soma}`);
  assert.equal(c.pesos_segmento.intl, 0);
  assert.ok(c.pesos_segmento.fiis >= 0.4);
});
