// Testa regras inspiradas em critérios públicos de educadores e casas de análise, com o mesmo backtest e a mesma
// disciplina (calibração x validação). uso: node --max-old-space-size=12288 backtest/variantes.mjs  -> historico/variantes.json
// Pressupõe os dados mensais já montados em saida/backtest/<data>/ (rodar.mjs ou fatores.mjs) e o backtest oficial pronto.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { metricas } from "../motor/metricas.mjs";
import { simular, carregarCarteiras, pesosComBdrs } from "./simular.mjs";

const SELECAO = [
  ["oficial", "Sistema atual", {}],
  ["sardinha", "Estilo Sardinha: sem estatais, lucro nos 5 anos, Dív.líq/EBITDA < 3", { FILTRO_SARDINHA: "1" }],
  ["bazin", "Estilo Bazin: ações e bancos com dividendo ≥ 6%", { FILTRO_BAZIN: "1" }],
  ["tres", "Menos ativos: 3 por segmento", { MAX_SEG: "3" }],
  ["pesos1219", "Pesos recalibrados só com 2012–2019 (regra da Fase 2)", { PESOS: "config/pesos_calibrado_2012_2019.json" }],
];
// mesmo início do backtest oficial; períodos: até o corte (calibração) e depois dele (validação)
const INICIO = JSON.parse(fs.readFileSync("historico/backtest.json", "utf8")).inicio || "2025-01";
const CORTE = INICIO < "2020" ? "2020" : "2026";
const ROT = [INICIO < "2020" ? `${INICIO.slice(0, 4)}–2019` : "2025", INICIO < "2020" ? "2020–2026" : "2026"];
for (const [id, , env] of SELECAO.slice(1)) {
  console.log("rodando", id, "…");
  execFileSync(process.execPath, ["--max-old-space-size=14336", "backtest/rodar.mjs", INICIO],
    { env: { ...process.env, ...env, REUSAR: "1", BT_DIR: `saida/var_${id}`, BT_JSON: `saida/var_${id}.json` }, stdio: ["ignore", "ignore", "inherit"] });
}
const de = await import("./dados_em.mjs");
const ctx = await de.contexto();
const deps = { dyFiiNoMes: de.dyFiiNoMes, cotaFundoEm: de.cotaFundoEm, ultimaCotaFundo: de.ultimaCotaFundo };
const perfis = JSON.parse(fs.readFileSync("config/perfis.json", "utf8")).perfis;
const oficialMeses = carregarCarteiras();
const mod = pesosComBdrs(perfis.moderado.pesos_segmento, oficialMeses), arr = pesosComBdrs(perfis.arrojado.pesos_segmento, oficialMeses);
const resumo = (meses) => { const r = (f) => metricas(meses.filter(f)).carteira.acumulado;
  return { r2025: r((m) => m.mes < CORTE), r2026: r((m) => m.mes >= CORTE), total: metricas(meses).carteira }; };
const out = { gerado_em: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), capital: 100000, aporte: 2000, periodos: ROT, inicio: INICIO, selecao: [], alocacao: [] };
// 1) variantes de seleção: backtest (antes de custos) + simulação com custos, IR, trimestral, perfil Moderado, aportes de R$ 2 mil
for (const [id, nome] of SELECAO) {
  const dir = id === "oficial" ? "historico/backtest" : `saida/var_${id}`, arq = id === "oficial" ? "historico/backtest.json" : `saida/var_${id}.json`;
  const bt = JSON.parse(fs.readFileSync(arq, "utf8"));
  const sim = simular(ctx, carregarCarteiras(dir, arq), { freq: 3, pesosSeg: mod, deps, aporte: 2000 });
  const ativos = JSON.parse(fs.readFileSync(`${dir}/carteira_${bt.meses.at(-1).mes}.json`, "utf8"));
  out.selecao.push({ id, nome, ...resumo(bt.meses), referencia: bt.metricas.referencia.acumulado,
    com_custos_ir: { acumulado: sim.metricas.carteira.acumulado, final_liquido: sim.final_liquido, aportado: sim.aportado, giro_anual: sim.giro_anual, ir_pago: sim.ir_pago, custos: sim.custos },
    n_ativos: Object.values(ativos.segmentos).reduce((s, g) => s + g.ativos.length, 0) });
}
// 2) variantes de alocação e de rebalanceamento (carteiras do sistema oficial)
const oficial = carregarCarteiras();
const arca15 = Object.fromEntries(Object.entries(arr).map(([k, w]) => [k, k === "fundos" ? 0.15 : w * 0.85]));
const arca25 = pesosComBdrs({ acoes: 0.125, bancos: 0.125, small: 0, fiis: 0.25, intl: 0.25, fundos: 0.25 }, oficialMeses);
for (const [id, nome, op] of [
  ["moderado_rebal", "Moderado · rebalanceia vendendo e comprando (atual)", { freq: 3, pesosSeg: mod }],
  ["moderado_aportes", "Moderado · estilo AUVP: rebalanceia só com aportes", { freq: 3, pesosSeg: mod, modo: "aportes" }],
  ["arrojado", "Arrojado (0% em renda fixa)", { freq: 3, pesosSeg: arr }],
  ["arrojado_arca15", "Arrojado com mínimo de 15% em caixa (regra ARCA)", { freq: 3, pesosSeg: arca15 }],
  ["arca25", "ARCA puro: 25% ações, 25% FIIs, 25% caixa, 25% exterior", { freq: 3, pesosSeg: arca25 }],
]) {
  const sim = simular(ctx, oficial, { ...op, deps, aporte: 2000 });
  const m = sim.metricas.carteira;
  out.alocacao.push({ id, nome, r2025: metricas(sim.serie.filter((x) => x.mes < CORTE)).carteira.acumulado, r2026: metricas(sim.serie.filter((x) => x.mes >= CORTE)).carteira.acumulado,
    acumulado: m.acumulado, volatilidade: m.volatilidade, maior_queda: m.maior_queda, final_liquido: sim.final_liquido, aportado: sim.aportado,
    giro_anual: sim.giro_anual, ir_pago: sim.ir_pago, custos: sim.custos });
}
fs.writeFileSync("historico/variantes.json", JSON.stringify(out, null, 1));
const p = (x) => (x == null ? "  –  " : ((x >= 0 ? "+" : "") + (x * 100).toFixed(1) + "%").padStart(7));
console.log(`\nSELEÇÃO (backtest, antes de custos)        ${ROT[0]}  ${ROT[1]}    total   vol   queda | c/ custos+IR+aportes: retorno  líquido final  giro/ano  ativos`);
for (const v of out.selecao) console.log(`${v.nome.slice(0, 44).padEnd(44)} ${p(v.r2025)} ${p(v.r2026)} ${p(v.total.acumulado)} ${p(v.total.volatilidade)} ${p(v.total.maior_queda)} | ${p(v.com_custos_ir.acumulado)}   R$ ${v.com_custos_ir.final_liquido.toFixed(0)} (aportado ${v.com_custos_ir.aportado})  ${(v.com_custos_ir.giro_anual * 100).toFixed(0)}%  ${v.n_ativos}`);
console.log(`\nALOCAÇÃO / REBALANCEAMENTO (c/ custos, IR, aportes de R$ 2 mil)  ${ROT[0]}  ${ROT[1]}    total   vol    queda   líquido final   IR pago  giro`);
for (const v of out.alocacao) console.log(`${v.nome.slice(0, 56).padEnd(56)} ${p(v.r2025)} ${p(v.r2026)} ${p(v.acumulado)} ${p(v.volatilidade)} ${p(v.maior_queda)}  R$ ${v.final_liquido.toFixed(0)}  R$ ${v.ir_pago.toFixed(0)}  ${(v.giro_anual * 100).toFixed(0)}%`);
