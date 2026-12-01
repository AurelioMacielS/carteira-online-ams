// Acrescenta ao backtest a "referência equivalente": os mesmos pesos da carteira aplicados aos índices de cada segmento
// (ações e bancos -> BOVA11, small caps -> SMAL11, FIIs -> índice IFIX da B3, fundos -> CDI, internacionais -> IVVB11).
// É a comparação justa: mostra se a SELEÇÃO de ativos agregou, separando o efeito da divisão entre classes.
// uso: node backtest/enriquecer.mjs   (lê e regrava historico/backtest.json)
import fs from "node:fs";
import { painelPrecos, precoEm } from "../motor/pit.mjs";
import { metricas, acumulado } from "../motor/metricas.mjs";

export const REF_SEGMENTO = { acoes: "BOVA11", bancos: "BOVA11", small: "SMAL11", fiis: "IFIX", fundos: "CDI", intl: "IVVB11", bdrs: "BDRX" };
export async function enriquecer(arq = "historico/backtest.json", painel, dir = "historico/backtest") {
  painel ||= await painelPrecos();
  const bt = JSON.parse(fs.readFileSync(arq, "utf8"));
  const resumo = {};
  for (const m of bt.meses) {
    const cart = JSON.parse(fs.readFileSync(`${dir}/carteira_${m.mes}.json`, "utf8"));
    let soma = 0, peso = 0;
    for (const [k, s] of Object.entries(cart.segmentos)) {
      const t = REF_SEGMENTO[k];
      const r = t === "CDI" ? m.cdi : precoEm(painel[t], m.ate) / precoEm(painel[t], m.de) - 1;
      if (!Number.isFinite(r)) continue;
      if (m.segmentos[k]) m.segmentos[k].referencia = r;
      soma += s.peso * r; peso += s.peso;
      if (!m.segmentos[k]) continue;        // segmento sem ativos no mês (ex.: FIIs antes de 2017): fora da comparação
      const a = (resumo[k] ||= { nome: s.nome, referencia: t, sel: [], ref: [] });
      a.sel.push(m.segmentos[k]?.retorno ?? NaN); a.ref.push(r);
    }
    m.referencia = peso ? soma / peso : null;
  }
  bt.segmentos_resumo = Object.fromEntries(Object.entries(resumo).map(([k, a]) => [k, { nome: a.nome, referencia: a.referencia,
    selecao: acumulado(a.sel), indice: acumulado(a.ref), meses_acima: a.sel.filter((x, i) => x > a.ref[i]).length, meses: a.sel.length }]));
  bt.metricas = metricas(bt.meses);
  fs.writeFileSync(arq, JSON.stringify(bt, null, 1));
  return bt;
}
if (process.argv[1]?.endsWith("enriquecer.mjs")) {
  const bt = await enriquecer();
  const p = (x) => ((x * 100).toFixed(1) + "%").padStart(7);
  console.log("referência equivalente acumulada:", p(bt.metricas.referencia.acumulado), "| carteira:", p(bt.metricas.carteira.acumulado));
  for (const s of Object.values(bt.segmentos_resumo)) console.log(`${s.nome.padEnd(22)} ${p(s.selecao)} x ${s.referencia} ${p(s.indice)} · acima em ${s.meses_acima}/${s.meses}`);
}
