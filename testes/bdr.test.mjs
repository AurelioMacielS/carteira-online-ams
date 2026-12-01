import test from "node:test";
import assert from "node:assert/strict";
import { normalizar, setorPorSic } from "../coleta/bdr.mjs";
import { ttm, precoEua } from "../backtest/bdr_em.mjs";

test("nomes da B3 e da SEC normalizados para o mesmo texto", () => {
  assert.equal(normalizar("Apple Inc."), normalizar("APPLE INC"));
  assert.equal(normalizar("NVIDIA CORP"), "NVIDIA");
  assert.equal(normalizar("Johnson & Johnson"), "JOHNSON AND JOHNSON");
});

test("setor pelo SIC da SEC", () => {
  assert.equal(setorPorSic(3674), 33);   // semicondutores -> Tecnologia
  assert.equal(setorPorSic(6021), 20);   // banco
  assert.equal(setorPorSic(2834), 25);   // farmacêutica
  assert.equal(setorPorSic(9999), 28);
});

test("lucro dos últimos 12 meses: anual + acumulado do ano - mesmo acumulado do ano anterior", () => {
  // [início, fim, valor, entrega, formulário, período]
  const f = { NetIncomeLoss: [
    ["2024-01-01", "2024-12-31", 100, "2025-02-10", "10-K", "FY"],
    ["2024-01-01", "2024-06-30", 40, "2024-08-05", "10-Q", "Q2"],
    ["2025-01-01", "2025-06-30", 70, "2025-08-05", "10-Q", "Q2"],
    ["2024-01-01", "2024-06-30", 40, "2025-08-05", "10-Q", "Q2"],
  ] };
  assert.equal(ttm(f, "lucro", "2025-03-01"), 100);          // só o 10-K entregue
  assert.equal(ttm(f, "lucro", "2025-09-01"), 100 + 70 - 40);  // 10-Q do 2º tri já entregue
  assert.equal(ttm(f, "lucro", "2025-08-01"), 100);          // 10-Q ainda não entregue em D (ponto no tempo)
});

test("preço lá fora da época desfaz desdobramentos posteriores", () => {
  const u = { precos: [["20240101", 10], ["20250101", 20]], splits: [["20240601", 4]] };
  assert.deepEqual(precoEua(u, "2024-03-01"), { ajustado: 10, epoca: 40 });
  assert.deepEqual(precoEua(u, "2025-03-01"), { ajustado: 20, epoca: 20 });
});
