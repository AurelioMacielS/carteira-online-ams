// Atualização mensal com o MESMO motor do backtest (CVM + B3, ponto no tempo no último pregão disponível).
// uso: node --max-old-space-size=8192 coleta/montar_mes.mjs
// Antes: backtest/baixar.mjs (bases oficiais), coleta/proventos.mjs, coleta/b3.mjs (SMLL oficial) e, se possível,
// coleta/coletar.py (Fundamentus/Funds Explorer, guardados em dados/externo/ só para setor e conferência cruzada).
// Grava em dados/: acoes.csv, fundamentos.csv, negociacao.csv, fiis.csv, fii_cvm.csv, fundos_top.json, etfs.csv, bdrs.csv.
// A carteira do índice SMLL continua sendo a oficial da B3 (dados/smll.txt, de coleta/b3.mjs).
import fs from "node:fs";
import path from "node:path";
import { contexto, gravarDados } from "../backtest/dados_em.mjs";

const ctx = await contexto();
// data-base = último pregão do MÊS ANTERIOR: a carteira do mês M usa só fechamentos até o fim de M-1, e o retorno de M é medido a partir
// desse fechamento (sem olhar os primeiros dias de M). DATA_BASE=AAAA-MM-DD força outra data.
const mesAtual = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).slice(0, 7).replace("-", "");
const serie = ctx.painel.BOVA11, ultAnterior = [...serie].reverse().find((x) => x[0].slice(0, 6) < mesAtual) || serie.at(-1);
const D = process.env.DATA_BASE || ultAnterior[0].replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
const tmp = path.join("saida", "pit_" + D);
const info = gravarDados(ctx, D, tmp);
for (const f of ["acoes.csv", "fundamentos.csv", "negociacao.csv", "fiis.csv", "fii_cvm.csv", "fundos_top.json", "etfs.csv", "tesouro.json", "bdrs.csv"])
  fs.copyFileSync(path.join(tmp, f), path.join("dados", f));
const st = JSON.parse(fs.readFileSync("dados/status.json", "utf8"));
st.motor_pit = { ok: true, data: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), data_base: D, ...info };
fs.writeFileSync("dados/status.json", JSON.stringify(st, null, 1));
console.log(`dados montados para ${D}:`, info);
