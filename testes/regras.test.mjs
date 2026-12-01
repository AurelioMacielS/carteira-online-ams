// Testes de ponta a ponta do ranking e das regras da carteira, com dados de exemplo controlados.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { fileURLToPath } from "node:url";
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rodar = (script, args) => execFileSync(process.execPath, [path.join(raiz, script), ...args], { cwd: raiz, stdio: ["ignore", "pipe", "pipe"] }).toString();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "teste-"));

// ------------------------------------------------------------------ RANKING
function dadosExemplo(dir, extra = {}) {
  const cab = "papel;setor;cot;pl;pvp;dy;evebit;evebitda;mebit;mliq;lcorr;roic;roe;liq2m_mil;pl_mil;divliq_pl;cresc5a";
  const base = { setor: 14, cot: 20, pl: 10, pvp: 1.5, dy: 6, evebit: 8, evebitda: 6, mebit: 20, mliq: 12, lcorr: 1.5, roic: 12, roe: 15, liq2m_mil: 20000, pl_mil: 5e6, divliq_pl: 0.8, cresc5a: 5 };
  const acoes = [
    { papel: "BOAA3", pl: 5, pvp: 0.8, evebit: 4, roe: 25, roic: 20, mliq: 20, dy: 9, divliq_pl: 0.2, lcorr: 2.5, cresc5a: 12 },  // melhor em tudo
    { papel: "MEDA3" }, { papel: "MEDB3", pl: 12 }, { papel: "MEDC3", roe: 12 }, { papel: "RUIM3", pl: 30, pvp: 4, evebit: 25, roe: 6, roic: 4, mliq: 3, dy: 1, divliq_pl: 1.8, lcorr: 1.1, cresc5a: 1 },
    { papel: "PREJ3", pl: -5, roe: -3 },                      // prejuízo: excluída
    { papel: "ILIQ3", liq2m_mil: 50 },                        // liquidez baixa: excluída
    { papel: "PENY3", cot: 0.5 },                             // penny stock: excluída pelo filtro B3
    ...(extra.acoes || []),
  ].map((a) => ({ ...base, ...a }));
  fs.writeFileSync(path.join(dir, "acoes.csv"), [cab, ...acoes.map((a) => cab.split(";").map((c) => a[c]).join(";"))].join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "negociacao.csv"), ["ticker;presenca;vol_medio_mi;preco_medio;fech_ultimo",
    ...acoes.map((a) => `${a.papel};1;20;${a.papel === "PENY3" ? 0.5 : a.cot};${a.cot}`),
    ...["LOGA11", "LOGB11", "PAPA11", "CARO11"].map((t) => `${t};1;5;100;100`)].join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "fiis.csv"), "papel;setor;cot;liq_mil;pvp;dy12;dy12med;pl_mi;ativos;vol;cotistas;tx_gestao;tx_adm\n" +
    ["LOGA11;Imóveis Industriais e Logísticos;100;5000;0.9;11;0.9;2000;20;10;50000;;0.6", "LOGB11;Imóveis Industriais e Logísticos;100;3000;1.0;9;0.75;1500;10;12;30000;;0.8",
     "PAPA11;Papéis;100;8000;0.95;13;1.08;3000;0;9;200000;;1.0", "CARO11;Imóveis Industriais e Logísticos;100;3000;1.4;9;0.75;1500;10;12;30000;;0.8"].join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "fundos_top.json"), JSON.stringify({ data: "2026-01-01", cdi12: 14, cols: ["nome", "cnpj", "ret12", "vol", "mdd", "cotistas", "nota"], cats: {} }));
}
test("ranking: melhor empresa em 1º, filtros de prejuízo, liquidez e penny stock", () => {
  const d = tmp(); dadosExemplo(d);
  rodar("motor/ranking_v2.mjs", [d, path.join(d, "r.json")]);
  const r = JSON.parse(fs.readFileSync(path.join(d, "r.json"), "utf8"));
  const tickers = r.acoes.lista.map((x) => x.papel);
  assert.equal(tickers[0], "BOAA3");
  assert.equal(tickers.at(-1), "RUIM3");
  for (const t of ["PREJ3", "ILIQ3", "PENY3"]) assert.ok(!tickers.includes(t), t + " deveria ter sido excluída");
  assert.ok(r.acoes.lista.every((x) => x.nota >= 0 && x.nota <= 100));
  // FIIs: P/VP 1,4 fica fora do filtro (máx. 1,3); demais ranqueados no seu segmento
  const f = r.fiis.lista.map((x) => x.papel);
  assert.ok(!f.includes("CARO11")); assert.ok(f.includes("LOGA11") && f.includes("PAPA11"));
});
test("ranking: alerta de dividendo extraordinário reduz a nota", () => {
  const d = tmp(); dadosExemplo(d, { acoes: [{ papel: "DIVX3", dy: 25 }] });
  rodar("motor/ranking_v2.mjs", [d, path.join(d, "r.json")]);
  const r = JSON.parse(fs.readFileSync(path.join(d, "r.json"), "utf8"));
  const x = r.acoes.lista.find((a) => a.papel === "DIVX3"), m = r.acoes.lista.find((a) => a.papel === "MEDA3");
  assert.ok(x.alertas.some((a) => a.includes("DY > 15%")));
  assert.ok(x.nota < m.nota + 5, "o teto de DY e o alerta não podem premiar o dividendo extraordinário");
});

// ------------------------------------------------------------------ CARTEIRA
const ativo = (papel, nota, setor, alertas = []) => ({ papel, nota, setor, alertas });
function resultado({ acoes, small = [], fiis = [] } = {}) {
  return { gerado_em: "2026-01-01",
    acoes: { top: acoes, lista: acoes, financeiras: [], lista_fin: [] }, small: { top: small, lista: small },
    fiis: { top: fiis, lista: fiis }, fundos: {} };
}
const etf = { "ações exterior": { top: [] } };
function carteira(res, anterior) {
  const d = tmp(), r = path.join(d, "r.json"), e = path.join(d, "e.json"), o = path.join(d, "c.json");
  fs.writeFileSync(r, JSON.stringify(res)); fs.writeFileSync(e, JSON.stringify(etf));
  const args = [r, e, o]; if (anterior) { const a = path.join(d, "a.json"); fs.writeFileSync(a, JSON.stringify(anterior)); args.push(a); }
  execFileSync(process.execPath, [path.join(raiz, "motor/carteira.mjs"), ...args], { cwd: raiz, env: { ...process.env, PERFIL: "nenhum" }, stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(fs.readFileSync(o, "utf8"));
}
const nomes = (c, k) => c.segmentos[k].ativos.map((a) => a.nome);
const base = () => [ativo("A1", 90, "S1"), ativo("A2", 85, "S1"), ativo("B1", 80, "S2"), ativo("C1", 75, "S3"), ativo("D1", 70, "S4"),
  ativo("E1", 65, "S5"), ativo("F1", 60, "S6"), ativo("G1", 55, "S7"), ativo("H1", 50, "S8"), ativo("I1", 45, "S9"), ativo("J1", 40, "S10"), ativo("K1", 35, "S11")];
test("carteira: até 5 por segmento, 1 ação por setor, pesos somam 100%", () => {
  const c = carteira(resultado({ acoes: base() }));
  assert.deepEqual(nomes(c, "acoes"), ["A1", "B1", "C1", "D1", "E1"]);   // A2 fica fora: mesmo setor de A1
  const soma = Object.values(c.segmentos).reduce((s, g) => s + g.ativos.reduce((t, a) => t + a.peso, 0), 0);
  perto(soma, 100, 0.6);
});
function perto(a, b, tol) { assert.ok(Math.abs(a - b) <= tol, `esperado ~${b}, veio ${a}`); }
test("carteira: mesma entrada gera zero trocas (estabilidade)", () => {
  const c1 = carteira(resultado({ acoes: base() }));
  const c2 = carteira(resultado({ acoes: base() }), c1);
  assert.equal(c2.mudancas.length, 0);
  assert.deepEqual(nomes(c2, "acoes"), nomes(c1, "acoes"));
});
test("carteira: ativo com 2 alertas sai e a vaga vai para o melhor elegível", () => {
  const c1 = carteira(resultado({ acoes: base() }));
  const l = base(); l[2] = ativo("B1", 80, "S2", ["x", "y"]);
  const c2 = carteira(resultado({ acoes: l }), c1);
  assert.ok(!nomes(c2, "acoes").includes("B1"));
  assert.ok(nomes(c2, "acoes").includes("F1"));
  assert.ok(c2.mudancas.some((m) => m.tipo === "sai" && m.ativo === "B1" && m.motivo.startsWith("alertas")));
});
test("carteira: troca por destaque só com 10+ pontos de vantagem", () => {
  const c1 = carteira(resultado({ acoes: base() }));
  const quase = [...base(), ativo("NOVO", 74.9, "S20")];          // 9,9 acima do mais fraco (E1 = 65): não troca
  assert.equal(carteira(resultado({ acoes: quase }), c1).mudancas.length, 0);
  const forte = [...base(), ativo("NOVO", 75.5, "S20")];          // 10,5 acima: troca E1 por NOVO
  const c3 = carteira(resultado({ acoes: forte }), c1);
  assert.ok(nomes(c3, "acoes").includes("NOVO") && !nomes(c3, "acoes").includes("E1"));
});
test("carteira: faixa de tolerância — entre o 11º e o 30º fica; abaixo do 30º sai", () => {
  const c1 = carteira(resultado({ acoes: base() }));
  const l = base().filter((a) => a.papel !== "C1"); l.push(ativo("C1", 1, "S3"));   // C1 vai para a 12ª posição: continua
  const c2 = carteira(resultado({ acoes: l }), c1);
  // no 12º lugar ainda está dentro do top 30: não sai por posição (pode sair por "destaque", se outro tiver 10+ pontos a mais)
  assert.ok(!c2.mudancas.some((m) => m.ativo === "C1" && m.motivo.includes("fora do top")), "não sai por posição");
  const muitos = [...base().filter((a) => a.papel !== "C1"), ...Array.from({ length: 25 }, (_, i) => ativo("X" + i, 34 - i, "SX" + i)), ativo("C1", 1, "S3")];
  const c3 = carteira(resultado({ acoes: muitos }), c1);                          // C1 vai para a 37ª posição: sai
  assert.ok(!nomes(c3, "acoes").includes("C1"));
  assert.ok(c3.mudancas.some((m) => m.ativo === "C1" && m.motivo.includes("fora do top 30")));
});
test("carteira: um ativo não aparece em dois segmentos e fica reservado ao segmento de origem", () => {
  const small = [ativo("A1", 99, "S1"), ativo("SM1", 80, "T1"), ativo("SM2", 70, "T2"), ativo("SM3", 60, "T3"), ativo("SM4", 50, "T4"), ativo("SM5", 40, "T5"), ativo("SM6", 30, "T6")];
  const c1 = carteira(resultado({ acoes: base(), small }));
  assert.ok(!nomes(c1, "small").includes("A1"), "A1 já está em Ações");
  // mês seguinte: SM1 também aparece no topo de Ações; continua em Small caps, sem ser "roubado"
  const c2 = carteira(resultado({ acoes: [ativo("SM1", 99, "S99"), ...base()], small }), c1);
  assert.ok(nomes(c2, "small").includes("SM1") && !nomes(c2, "acoes").includes("SM1"));
});
test("carteira: fora dos meses de revisão, queda no ranking não tira ninguém; 2 alertas tiram", () => {
  const d = tmp(), r = path.join(d, "r.json"), e = path.join(d, "e.json"), a = path.join(d, "a.json"), o = path.join(d, "carteira_2026-02.json");
  fs.writeFileSync(e, JSON.stringify(etf));
  fs.writeFileSync(a, JSON.stringify(carteira(resultado({ acoes: base() }))));
  const l = base().filter((x) => x.papel !== "C1"); l.push(ativo("C1", 1, "S3"));        // C1 cai para a 12ª posição
  l[l.findIndex((x) => x.papel === "B1")] = ativo("B1", 80, "S2", ["x", "y"]);            // B1 com 2 alertas
  fs.writeFileSync(r, JSON.stringify(resultado({ acoes: l })));
  execFileSync(process.execPath, [path.join(raiz, "motor/carteira.mjs"), r, e, o, a], { cwd: raiz, env: { ...process.env, PERFIL: "nenhum" } });
  const c = JSON.parse(fs.readFileSync(o, "utf8"));
  assert.equal(c.revisao_completa, false);
  assert.ok(nomes(c, "acoes").includes("C1"), "fevereiro não é mês de revisão: C1 fica");
  assert.ok(!nomes(c, "acoes").includes("B1"), "2 alertas: sai em qualquer mês");
});
test("renda fixa: Tesouro Selic sempre; fundo só entra se render 0,5 ponto acima do Selic; multimercado fora por padrão", () => {
  const fundo = (cnpj, ret12) => ({ cnpj, nome: "FUNDO " + cnpj, ret12, alertas: [], nota: 80 });
  const res = resultado({ acoes: base() });
  res.tesouro = { selic: { id: "TD:Tesouro Selic 2029", nome: "Tesouro Selic 2029", ret12: 0.14 } };
  res.fundos = { "RF baixa duração (pós/DI)": { top: [fundo("11.111.111/0001-11", 14.6)] },     // +0,6 ponto: entra
    "RF crédito privado": { top: [fundo("22.222.222/0001-22", 14.3)] },                             // +0,3 ponto: não entra
    "Multimercado": { top: [fundo("33.333.333/0001-33", 20)] } };                                   // fora por padrão
  const c = carteira(res);
  const rf = c.segmentos.fundos.ativos.map((a) => a.id);
  assert.ok(rf.includes("TD:Tesouro Selic 2029"));
  assert.ok(rf.includes("11.111.111/0001-11"));
  assert.ok(!rf.includes("22.222.222/0001-22"));
  assert.ok(!rf.includes("33.333.333/0001-33"));
});
