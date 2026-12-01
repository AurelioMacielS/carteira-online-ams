import test from "node:test";
import assert from "node:assert/strict";
import { aliquotaJcp, tabelaRegressiva, irJcp } from "../backtest/simular.mjs";
import { calibrarPeso } from "../backtest/calibrar.mjs";

test("JCP: 15% até 2025, 17,5% desde 2026", () => {
  assert.equal(aliquotaJcp("2025-12-31"), 0.15);
  assert.equal(aliquotaJcp("2026-01-02"), 0.175);
});

test("tabela regressiva da renda fixa", () => {
  assert.equal(tabelaRegressiva(3), 0.225);
  assert.equal(tabelaRegressiva(12), 0.20);
  assert.equal(tabelaRegressiva(18), 0.175);
  assert.equal(tabelaRegressiva(30), 0.15);
});

test("IR do JCP só conta JCP com data com dentro do período", () => {
  const prov = [["2025-03-10", 1, true], ["2025-03-15", 2, false], ["2025-05-10", 1, true]];
  // período 28/02 a 31/03: só o JCP de 10/03 (R$ 1 × 15%), sobre preço de R$ 10
  assert.ok(Math.abs(irJcp(prov, "2025-02-28", "2025-03-31", 10) - 0.015) < 1e-12);
  assert.equal(irJcp(prov, "2025-02-28", "2025-03-31", 0), 0);
});

test("calibração: regra da Fase 2", () => {
  assert.equal(calibrarPeso(0.25, 0.04), 0.45);     // 0,25 × 1,8
  assert.equal(calibrarPeso(0.25, 0.10), 0.5);      // limite de 2x
  assert.equal(calibrarPeso(0.2, -0.05), 0.1);      // limite de 0,5x
  assert.equal(calibrarPeso(0, 0.03), 0.05);        // critério novo com IC > 0,02
  assert.equal(calibrarPeso(0, 0.01), 0);
});
