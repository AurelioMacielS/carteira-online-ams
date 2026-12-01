// Backtest mensal com os MESMOS scripts do sistema (ranking_v2, etf_v2, carteira).
// uso: node --max-old-space-size=8192 backtest/rodar.mjs [inicio AAAA-MM, padrão 2025-01]
// Para cada fim de mês D (dez/2024 em diante): monta os dados conhecidos em D, gera o ranking e a carteira
// (com as regras de troca aplicadas sobre a carteira anterior) e mede o retorno total do mês seguinte.
// Saída: historico/backtest.json (mês a mês + métricas) e historico/backtest/carteira_AAAA-MM.json.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { contexto, gravarDados, dyFiiNoMes, cotaFundoEm, cdiPeriodo, ultimaCotaFundo } from "./dados_em.mjs";
import { retornoBdr } from "./bdr_em.mjs";
import { precoEm, retornoTotal } from "../motor/pit.mjs";
import { metricas } from "../motor/metricas.mjs";

const inicio = process.argv[2] || "2025-01";
const diaMenos = (d, n) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() - n); return x.toISOString().slice(0, 10); };
const fimMes = (a, m) => new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);   // último dia do mês m (1-12)
const ctx = await contexto();
// último pregão disponível no COTAHIST
const ultPregao = ctx.painel.BOVA11.at(-1)[0].replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
// datas de formação: fim do mês anterior ao início ... último fim de mês antes do último pregão
const datas = [];
for (let a = +inicio.slice(0, 4), m = +inicio.slice(5) - 1; ; m++) {
  if (m === 0) { a--; m = 12; }
  if (m > 12) { a++; m = 1; }
  const D = fimMes(a, m);
  if (D >= ultPregao) break;
  datas.push(D);
}
console.log(`formações: ${datas[0]} … ${datas.at(-1)} · último pregão ${ultPregao}`);

// variações (calibração): BT_DIR/BT_JSON mudam a saída; PESOS muda os pesos; REUSAR=1 reaproveita os dados já montados de cada mês
const OUT = process.env.BT_DIR || "historico/backtest"; fs.mkdirSync(OUT, { recursive: true });
const JSON_OUT = process.env.BT_JSON || "historico/backtest.json";
const TMP = "saida/backtest"; fs.mkdirSync(TMP, { recursive: true });
const node = (args) => execFileSync(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] }).toString();
let anterior = null;
const meses = [];
for (let i = 0; i < datas.length; i++) {
  const D = datas[i], mesCart = (i + 1 < datas.length ? datas[i + 1] : ultPregao).slice(0, 7);
  const dir = path.join(TMP, D);
  const info = process.env.REUSAR === "1" && fs.existsSync(path.join(dir, "acoes.csv"))
    ? { acoes: 0, fiis: 0, smll: 0, reutilizado: true } : gravarDados(ctx, D, dir);
  node(["motor/ranking_v2.mjs", dir, path.join(dir, "resultado.json"), path.join(dir, "smll.txt")]);
  node(["motor/etf_v2.mjs", path.join(dir, "etfs.csv"), path.join(dir, "etf.json")]);
  const cart = path.join(OUT, `carteira_${mesCart}.json`);
  node(["motor/carteira.mjs", path.join(dir, "resultado.json"), path.join(dir, "etf.json"), cart, ...(anterior ? [anterior] : [])]);
  anterior = cart;
  // retorno do período D -> fim do mês seguinte (ou último pregão)
  const F = i + 1 < datas.length ? datas[i + 1] : ultPregao;
  const C = JSON.parse(fs.readFileSync(cart, "utf8"));
  const segs = {}; let soma = 0, peso = 0, pesoTot = 0;
  for (const [k, s] of Object.entries(C.segmentos)) {
    let sr = 0, sw = 0;
    for (const a of s.ativos) {
      pesoTot += a.peso;
      let r;
      if (k === "fundos" && !a.id.startsWith("TD:") && ultimaCotaFundo(ctx, a.id) < diaMenos(F, 7)) r = NaN;   // CVM ainda não publicou as cotas do mês
      else if (k === "fundos") { const q0 = cotaFundoEm(ctx, a.id, D), q1 = cotaFundoEm(ctx, a.id, F); r = q0 > 0 && q1 > 0 ? q1 / q0 - 1 : NaN; }
      else {
        const p0 = precoEm(ctx.painel[a.id], D), p1 = precoEm(ctx.painel[a.id], F);
        if (!(p0 > 0 && p1 > 0)) r = NaN;
        else if (k === "fiis") r = p1 / p0 - 1 + dyFiiNoMes(ctx, a.id, D.slice(0, 7), p0);
        else if (k === "bdrs") r = retornoBdr(ctx, a.id, D, F);
        else r = retornoTotal(p0, p1, ctx.prov[a.id], D, F);
      }
      if (!Number.isFinite(r)) continue;
      sr += a.peso * r; sw += a.peso;
    }
    if (sw) segs[k] = { nome: s.nome, retorno: sr / sw };
    soma += sr; peso += sw;
  }
  const bench = (t) => { const p0 = precoEm(ctx.painel[t], D), p1 = precoEm(ctx.painel[t], F); return p0 > 0 && p1 > 0 ? p1 / p0 - 1 : null; };
  const mes = { mes: mesCart, de: D, ate: F, parcial: F === ultPregao && !/-(2[89]|3[01])$/.test(F), carteira: soma / peso, cobertura: peso / pesoTot,
    ibov_bova11: bench("BOVA11"), ifix_xfix11: bench("IFIX"), cdi: cdiPeriodo(ctx.cdi, D, F), segmentos: segs,
    trocas: C.mudancas.length, universo: info };
  meses.push(mes);
  const p = (x) => (x == null ? "  –  " : ((x >= 0 ? "+" : "") + (x * 100).toFixed(2) + "%").padStart(7));
  console.log(`${mesCart}${mes.parcial ? "*" : " "} carteira ${p(mes.carteira)} | Ibov ${p(mes.ibov_bova11)} | IFIX ${p(mes.ifix_xfix11)} | CDI ${p(mes.cdi)} | trocas ${String(C.mudancas.length).padStart(2)} | cobertura ${(mes.cobertura * 100).toFixed(0)}% | ações ${info.acoes} FIIs ${info.fiis} small ${info.smll}`);
}
const out = { gerado_em: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), inicio: meses[0]?.mes, fim: meses.at(-1)?.mes, ultimo_pregao: ultPregao, meses,
  metricas: metricas(meses),
  notas: ["Simulação: regras atuais aplicadas ao passado, só com dados publicados até cada data (balanços pela data de entrega à CVM).",
    "Retorno total: ações com dividendos/JCP (data com no mês), FIIs com rendimento informado à CVM, fundos pela cota, ETFs pelo preço.",
    "Pesos iguais por segmento; sem custos de corretagem, emolumentos e impostos.", "Ibovespa medido pelo ETF BOVA11; IFIX pelo índice oficial da B3 (retorno total).",
    "Setores das ações e taxas/patrimônio dos ETFs usam a classificação atual (pequeno viés)."] };
fs.writeFileSync(JSON_OUT, JSON.stringify(out, null, 1));
const { enriquecer } = await import("./enriquecer.mjs");
out.metricas = (await enriquecer(JSON_OUT, ctx.painel, OUT)).metricas;     // referência equivalente por segmento
console.log("métricas:", JSON.stringify(out.metricas, null, 1));
