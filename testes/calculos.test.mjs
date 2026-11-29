// Testes das funções de cálculo, com valores conferidos à mão.  Rodar: node --test testes/
import { test } from "node:test";
import assert from "node:assert/strict";
import { acumulado, anualizado, volatilidadeAnual, maiorQueda, sharpe, metricas } from "../motor/metricas.mjs";
import { precoEm, somaProventos, retornoTotal, docsEm, fundamentosAnuais, indicadoresEmpresa } from "../motor/pit.mjs";
import { categoriaFundo, cdiPeriodo } from "../backtest/dados_em.mjs";

const perto = (a, b, tol = 1e-9, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} esperado ${b}, veio ${a}`);

test("métricas: acumulado, anualizado e maior queda", () => {
  perto(acumulado([0.1, -0.1]), -0.01);                       // 1,1 × 0,9 = 0,99
  perto(acumulado([0.1, NaN, null, 0.1]), 0.21);              // ignora meses sem dado
  perto(anualizado(Array(12).fill(0.01)), 1.01 ** 12 - 1);
  perto(anualizado([0.21, 0]), 1.21 ** 6 - 1);                 // 2 meses -> eleva a 12/2
  perto(maiorQueda([0.1, -0.2, 0.05, -0.1]), (1.1 * 0.8 * 1.05 * 0.9) / 1.1 - 1, 1e-12);
  assert.equal(maiorQueda([0.01, 0.02]), 0);
});
test("métricas: volatilidade e Sharpe", () => {
  perto(volatilidadeAnual([0.01, -0.01, 0.01, -0.01]), Math.sqrt((4 * 0.0001) / 3) * Math.sqrt(12));
  assert.equal(volatilidadeAnual([0.01]), null);
  // excesso constante de 1% com desvio zero -> Sharpe indefinido (null), não infinito
  assert.equal(sharpe([0.02, 0.02], [0.01, 0.01]), null);
  const s = sharpe([0.03, 0.01, 0.02], [0.01, 0.01, 0.01]);   // excessos 2%, 0%, 1% -> média 1%, dp 1%
  perto(s, 1 * Math.sqrt(12), 1e-9);
  const m = metricas([{ carteira: 0.02, ibov_bova11: 0.01, cdi: 0.01 }, { carteira: -0.01, ibov_bova11: 0.0, cdi: 0.01 }]);
  assert.equal(m.meses_acima_ibov, 1); assert.equal(m.meses_acima_cdi, 1);
});
test("preço em D: último fechamento até a data", () => {
  const s = [["20250102", 10], ["20250131", 11], ["20250203", 12]];
  assert.equal(precoEm(s, "2025-01-31"), 11);
  assert.equal(precoEm(s, "2025-02-01"), 11);                 // fim de semana: usa a sexta
  assert.equal(precoEm(s, "2025-02-03"), 12);
  assert.ok(Number.isNaN(precoEm(s, "2024-12-31")));
});
test("proventos: janela (ini, fim] e retorno total com data com em [D, F)", () => {
  const p = [["2025-01-31", 1], ["2025-02-15", 2], ["2025-02-28", 4]];
  assert.equal(somaProventos(p, "2025-01-31", "2025-02-28"), 6);
  // carteira formada no fechamento de 31/01 (data com de R$1 nesse dia: o comprador ainda recebe) até 28/02
  // (data com em 28/02 fica para o mês seguinte: o preço de 28/02 ainda inclui esse provento)
  perto(retornoTotal(100, 97, p, "2025-01-31", "2025-02-28"), (97 + 1 + 2) / 100 - 1);
  assert.ok(Number.isNaN(retornoTotal(0, 10, p, "2025-01-31", "2025-02-28")));
});
test("ponto no tempo: só documentos entregues até D, na maior versão entregue até D", () => {
  const docs = [
    { tipo: "ITR", ref: "2025-03-31", versao: 1, receb: "2025-05-10", ult: { a: 1 } },
    { tipo: "ITR", ref: "2025-03-31", versao: 2, receb: "2025-08-01", ult: { a: 2 } },
    { tipo: "ITR", ref: "2025-06-30", versao: 1, receb: "2025-08-10", ult: { a: 3 } },
  ];
  assert.deepEqual(docsEm(docs, "2025-04-30").length, 0);
  assert.equal(docsEm(docs, "2025-06-30").at(-1).ult.a, 1);   // versão 2 ainda não tinha sido entregue
  assert.equal(docsEm(docs, "2025-08-05").at(-1).ult.a, 2);
  assert.equal(docsEm(docs, "2025-08-31").at(-1).ult.a, 3);
});
test("TTM: acumulado do ITR + DFP anterior − mesmo período do ano anterior", () => {
  const dfp = { tipo: "DFP", ref: "2024-12-31", versao: 1, receb: "2025-03-01", ult: { "3.01": 400, "3.11": 40, "3.05": 60, LL: 40, "1": 1000, "2.03": 500 }, pen: {} };
  const itr = { tipo: "ITR", ref: "2025-06-30", versao: 1, receb: "2025-08-01", ult: { "3.01": 220, "3.11": 25, "3.05": 35, LL: 25, "1": 1100, "2.03": 520, PL: 520 },
    pen: { "3.01": 190, "3.11": 18, "3.05": 28, LL: 18 }, acoes: 1000 };
  const ie = indicadoresEmpresa([dfp, itr], "2025-08-15");
  assert.equal(ie.ttm["3.01"], 220 + 400 - 190);
  assert.equal(ie.ttm.LL, 25 + 40 - 18);
  assert.equal(ie.b["1"], 1100);
  const antes = indicadoresEmpresa([dfp, itr], "2025-07-15");  // ITR ainda não entregue: usa o anual
  assert.equal(antes.ttm["3.01"], 400);
});
test("F-Score, Altman Z'' e Dív.líq/EBITDA", () => {
  const u = { "1": 1000, "1.01": 500, "1.01.01": 100, "1.01.02": 0, "2.01": 250, "2.01.04": 50, "2.02": 250, "2.02.01": 150, "2.03": 500,
    "2.03.04": 100, "2.03.05": 0, "3.01": 1200, "3.03": 480, "3.05": 200, "3.11": 120, "6.01": 180, "7.04.01": -50 };
  const p = { "1": 1000, "1.01": 450, "2.01": 250, "2.02.01": 200, "3.01": 1000, "3.03": 380, "3.11": 80 };
  const r = fundamentosAnuais(u, p, 100, 100);
  assert.equal(r.fscore, 9); assert.equal(r.fscore_max, 9);   // todos os 9 testes positivos
  const z = 3.25 + 6.56 * (250 / 1000) + 3.26 * (100 / 1000) + 6.72 * (200 / 1000) + 1.05 * (500 / 500);
  perto(r.altman_z, z, 1e-9);
  perto(r.divliq_ebitda, (50 + 150 - 100) / (200 + 50), 1e-12);
  const sem = fundamentosAnuais(u, p, undefined, undefined);
  assert.equal(sem.fscore_max, 8);                            // sem quantidade de ações: teste não conta
  assert.equal(fundamentosAnuais({ "1": 10 }, {}, 1, 1), null); // sem DRE padrão (banco) -> não calcula
});
test("categoria de fundos", () => {
  assert.equal(categoriaFundo("Renda Fixa", "Renda Fixa Duração Baixa Grau de Invest.", "X DI", "CDI"), "RF baixa duração (pós/DI)");
  assert.equal(categoriaFundo("Renda Fixa", "Renda Fixa Duração Alta Soberano", "FUNDO IMA-B", "IMA-B"), "RF inflação (IPCA)");
  assert.equal(categoriaFundo("Renda Fixa", "Renda Fixa Duração Livre Crédito Livre", "X CP", ""), "RF crédito privado");
  assert.equal(categoriaFundo("Ações", "Ações Livre", "FUNDO S&P 500", ""), "Investimento no exterior");
  assert.equal(categoriaFundo("Multimercado", "Multimercados Macro", "MACRO FIM", ""), "Multimercado");
});
test("CDI do período: capitalização diária em (ini, fim]", () => {
  const cdi = { "2025-01-01": 0.5, "2025-01-02": 0.001, "2025-01-03": 0.002 };
  perto(cdiPeriodo(cdi, "2025-01-01", "2025-01-03"), 1.001 * 1.002 - 1);
});
test("desdobramento: ajusta preços anteriores quando a quantidade negociada sobe na mesma proporção", async () => {
  const { ajustarEventos, ajustarProventos } = await import("../motor/pit.mjs");
  const dias = (n, d0, p, q) => Array.from({ length: n }, (_, i) => [String(d0 + i), p, p * q, q]);
  // desdobramento 1:10: preço 60 -> 6, quantidade 100 -> 1000
  const split = [...dias(12, 20250101, 60, 100), ...dias(12, 20250201, 6, 1000)];
  // queda real de 50%: preço 60 -> 30, quantidade quase igual
  const queda = [...dias(12, 20250101, 60, 100), ...dias(12, 20250201, 30, 120)];
  const ev = ajustarEventos({ SPLT11: split, CRSH3: queda });
  assert.deepEqual(ev.SPLT11, [["20250201", 0.1]]);
  assert.equal(ev.CRSH3, undefined, "queda real não pode ser tratada como desdobramento");
  perto(split[0][1], 6, 1e-9); perto(split[0][2], 6000, 1e-9);   // volume em R$ preservado
  perto(queda[0][1], 60, 1e-9);
  const prov = ajustarProventos({ SPLT11: [["2025-01-15", 0.5], ["2025-02-15", 0.05]] }, ev);
  perto(prov.SPLT11[0][1], 0.05, 1e-12); perto(prov.SPLT11[1][1], 0.05, 1e-12);
});
test("desdobramento: queda em dia de crash do mercado não é ajustada, mesmo com volume alto", async () => {
  const { ajustarEventos } = await import("../motor/pit.mjs");
  const dias = (n, d0, p, q) => Array.from({ length: n }, (_, i) => [String(d0 + i), p, p * q, q]);
  const bova = [...dias(12, 20251001, 200, 1e6), ...dias(12, 20251101, 172, 3e6)];      // −14% no dia
  const small = [...dias(12, 20251001, 5.4, 1e7), ...dias(12, 20251101, 2.8, 4e7)];     // −48% com volume 4x
  const ev = ajustarEventos({ BOVA11: bova, SMLX3: small });
  assert.equal(ev.SMLX3, undefined);
  perto(small[0][1], 5.4, 1e-12);
});
test("units: número de ações por unit a partir da descrição do cadastro da CVM", () => {
  const n = (t) => [...t.matchAll(/(\d+)\s*(?=a[çc][õoã]|ON\b|PN|[A-Z]{4}\d)/gi)].reduce((s, m) => s + Number(m[1]), 0);
  assert.equal(n("1 ON E 2 PN"), 3);
  assert.equal(n("1 ação ordinária e 4 ações preferenciais"), 5);
  assert.equal(n("1 KLBN3 + 4 KLBN4"), 5);     // o "3" de KLBN3 não pode ser somado
  assert.equal(n("1 ON / 2 PN"), 3);
});
test("patrimônio e lucro dos controladores (sem minoritários)", async () => {
  const { indicadoresEmpresa } = await import("../motor/pit.mjs");
  const dfp = { tipo: "DFP", ref: "2025-12-31", versao: 1, receb: "2026-03-01", acoes: 10,
    ult: { "1": 1000, "2.03": 600, PL: 600, "2.03.09": 100, "3.01": 500, "3.05": 80, "3.11": 60, LL: 60, "3.11.01": 50 }, pen: {} };
  const ie = indicadoresEmpresa([dfp], "2026-04-01");
  assert.equal(ie.b.PLc, 500); assert.equal(ie.ttm.LLc, 50);
});
test("Tesouro: título de referência, retorno de 12 meses líquido de custódia e nível ajustado", async () => {
  const { referenciasEm, nivelTesouroEm, CUSTODIA_AA } = await import("../motor/tesouro.mjs");
  const serie = (id, tipo, venc, pts) => ({ id, tipo, venc, nome: id.slice(3), s: pts });
  const S = {
    "TD:Tesouro Selic 2029": serie("TD:Tesouro Selic 2029", "selic", "2029-03-01", [["2025-01-02", 100, 0.1], ["2026-01-02", 114, 0.1]]),
    "TD:Tesouro Selic 2026": serie("TD:Tesouro Selic 2026", "selic", "2026-03-01", [["2025-01-02", 100, 0.1], ["2026-01-02", 114, 0.1]]),
  };
  const r = referenciasEm(S, "2026-01-02");
  assert.equal(r.selic.id, "TD:Tesouro Selic 2029");                 // o de 2026 vence em menos de 1 ano: fica de fora
  perto(r.selic.ret12, 0.14 - CUSTODIA_AA, 1e-9);
  const n0 = nivelTesouroEm(S, "TD:Tesouro Selic 2029", "2025-01-02"), n1 = nivelTesouroEm(S, "TD:Tesouro Selic 2029", "2026-01-02");
  perto(n1 / n0, 1.14 * Math.exp(-CUSTODIA_AA * 365 / 365.25), 1e-6);
});
