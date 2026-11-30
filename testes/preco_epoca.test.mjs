// valor de mercado e rendimento de FII em meses antigos usam o preço da época (sem o ajuste de desdobramentos posteriores)
import test from "node:test";
import assert from "node:assert/strict";
import { fatorPosterior } from "../backtest/dados_em.mjs";

test("fator de desdobramentos posteriores a D", () => {
  const ctx = { eventos: { WEGE3: [["20190415", 0.5]], HFOF11: [["20240110", 0.1], ["20250605", 0.5]] } };
  assert.equal(fatorPosterior(ctx, "WEGE3", "2018-12-31"), 0.5);     // preço ajustado = metade do da época
  assert.equal(fatorPosterior(ctx, "WEGE3", "2019-04-15"), 1);       // evento no próprio dia já está no preço
  assert.equal(fatorPosterior(ctx, "HFOF11", "2023-12-31"), 0.05);
  assert.equal(fatorPosterior(ctx, "HFOF11", "2025-01-31"), 0.5);
  assert.equal(fatorPosterior(ctx, "XPTO3", "2020-01-31"), 1);
});

import { addMeses } from "../motor/pit.mjs";
test("soma de meses não estoura o fim do mês", () => {
  assert.equal(addMeses("2025-03-31", -1), "2025-02-28");
  assert.equal(addMeses("2024-02-29", -12), "2023-02-28");
  assert.equal(addMeses("2025-08-31", -6), "2025-02-28");
  assert.equal(addMeses("2024-03-31", -1), "2024-02-29");
  assert.equal(addMeses("2025-01-15", 3), "2025-04-15");
  assert.equal(addMeses("2025-12-31", 2), "2026-02-28");
});
