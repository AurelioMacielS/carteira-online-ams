// bonificação oficial (CVM) ajusta o preço anterior na data ex, que é o primeiro pregão após a aprovação com salto compatível
import test from "node:test";
import assert from "node:assert/strict";
import { ajustarEventos } from "../motor/pit.mjs";

test("bonificação de 10% ajusta preços anteriores na data ex", () => {
  const s = [["20180522", 10, 1e6, 1e5], ["20180523", 10.1, 1e6, 1e5], ["20180524", 10.0, 1e6, 1e5],
    ["20180525", 9.95, 1e6, 1e5], ["20180528", 9.98, 1e6, 1e5], ["20180601", 9.2, 1e6, 1.1e5], ["20180604", 9.25, 1e6, 1.1e5]];
  const painel = { ITSA4: s.map((x) => [...x]), BOVA11: [] };
  const ev = ajustarEventos(painel, { ITSA4: [{ aprov: "2018-05-24", k: 1.1 }] });
  assert.equal(ev.ITSA4.length, 1);
  assert.equal(ev.ITSA4[0][0], "20180601");
  assert.ok(Math.abs(painel.ITSA4[4][1] - 9.98 / 1.1) < 1e-9);            // antes da data ex: dividido por 1,1
  assert.equal(painel.ITSA4[5][1], 9.2);                                   // a partir da data ex: igual
  const r = painel.ITSA4[5][1] / painel.ITSA4[4][1] - 1;
  assert.ok(Math.abs(r) < 0.02, "sem a falsa queda de ~8%");
});

test("sem salto compatível, o evento não é aplicado", () => {
  const painel = { XPTO3: [["20200102", 10, 1, 1], ["20200103", 10.1, 1, 1], ["20200106", 10.2, 1, 1]], BOVA11: [] };
  const ev = ajustarEventos(painel, { XPTO3: [{ aprov: "2020-01-02", k: 1.1 }] });
  assert.equal(ev.XPTO3, undefined);
  assert.equal(painel.XPTO3[0][1], 10);
});
