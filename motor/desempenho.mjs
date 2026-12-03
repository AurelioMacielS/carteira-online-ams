// Rentabilidade mensal da carteira modelo, comparada com Ibovespa, IFIX e CDI.
// uso: node motor/desempenho.mjs        (raiz do repositório; precisa do comando "unzip")
//
// Convenção: a carteira_AAAA-MM é montada com os fechamentos do mês anterior (COTAHIST) e vale para o mês AAAA-MM.
// Retorno do mês M = preço no fechamento de M ÷ preço no fechamento de M-1 − 1, ponderado pelos pesos da carteira_M.
//  - ações: preço + dividendos/JCP com data com no mês (dados/proventos.csv, API de proventos da B3); ETFs: preço
//  - FIIs: variação de preço + rendimento do mês informado à CVM (último informe disponível)
//  - fundos: variação da cota (informe diário CVM), que já é líquida de taxas
//  - Ibovespa ≈ BOVA11 (ETF que reinveste os proventos); IFIX = índice oficial da B3 (retorno total); CDI do Banco Central (série 4391)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { lerProventos, retornoTotal, eventosSocietarios, ajustarProventos, lerIfix, precoEm } from "./pit.mjs";
const INDICES = { IFIX: lerIfix(), BDRX: lerIfix("dados/bdrx.csv") };     // índices oficiais da B3 (dados/ifix.csv, dados/bdrx.csv)
import { carregarTesouro, nivelTesouroEm } from "./tesouro.mjs";

const status = JSON.parse(fs.readFileSync("dados/status.json", "utf8"));
const mesUlt = status.negociacao?.mes_fechamento;              // último mês com fechamento (ex.: 2026-10)
const PREC = "historico/precos";
const lerPrecos = (mes) => {
  const f = path.join(PREC, `${mes}.csv`);
  if (!fs.existsSync(f)) return null;
  return Object.fromEntries(fs.readFileSync(f, "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(";")).map(([k, v]) => [k, Number(v)]));
};
const fimDoMes = (m) => { const [a, b] = m.split("-").map(Number); return new Date(Date.UTC(a, b, 0)).toISOString().slice(0, 10); };
const EVENTOS = eventosSocietarios();
// proventos na base da época (os preços de historico/precos são os do COTAHIST, sem ajuste); só um evento DENTRO do mês
// converte os proventos anteriores a ele para a base nova, junto com o preço inicial (fatorEventos)
const PROV_BRUTO = lerProventos();
const provMes = (t, mes) => { const ev = (EVENTOS[t] || []).filter(([d]) => d.slice(0, 6) === mes.replace("-", ""));
  return (PROV_BRUTO[t] || []).map(([dt, v]) => [dt, ev.reduce((x, [d, f]) => (dt.replace(/-/g, "") < d ? x * f : x), v)]); };
// desdobramento/grupamento dentro do mês: converte o preço inicial para a base nova
const fatorEventos = (t, mes) => (EVENTOS[t] || []).reduce((f, [d, x]) => (d.slice(0, 6) === mes.replace("-", "") ? f * x : f), 1);
const mesAnterior = (m) => { const [a, b] = m.split("-").map(Number); const d = new Date(Date.UTC(a, b - 2, 1)); return d.toISOString().slice(0, 7); };
// CARTEIRA=renda: carteiras e resultado em historico/renda/ (os preços de fechamento são os mesmos)
const HDIR = process.env.CARTEIRA === "renda" ? "historico/renda" : "historico";
const carteiras = Object.fromEntries((fs.existsSync(HDIR) ? fs.readdirSync(HDIR) : []).filter((f) => /^carteira_\d{4}-\d{2}\.json$/.test(f))
  .map((f) => [f.slice(9, 16), JSON.parse(fs.readFileSync(path.join(HDIR, f), "utf8"))]));

// 1) cotas de fundos no fechamento de mesUlt (CVM, informe diário) para todos os fundos que já estiveram na carteira
if (mesUlt) {
  const cnpjs = new Set(Object.values(carteiras).flatMap((c) => c.segmentos.fundos?.ativos.map((a) => a.id) || []));
  const precos = lerPrecos(mesUlt) || {};
  // títulos do Tesouro: nível (PU líquido de custódia) no último dia útil do mês, do arquivo oficial
  const TD = carregarTesouro("cache/tesouro/precos.csv"), fimM = new Date(Date.UTC(+mesUlt.slice(0, 4), +mesUlt.slice(5), 0)).toISOString().slice(0, 10);
  const linhasTD = [...cnpjs].filter((c) => c.startsWith("TD:") && !(c in precos)).map((c) => [c, nivelTesouroEm(TD, c, fimM)]).filter(([, v]) => v > 0);
  if (linhasTD.length) fs.appendFileSync(path.join(PREC, `${mesUlt}.csv`), linhasTD.map(([c, v]) => `${c};${v}`).join(String.fromCharCode(10)) + String.fromCharCode(10));
  const faltam = [...cnpjs].filter((c) => !(c in precos) && !c.startsWith("TD:"));
  if (faltam.length) {
    try {
      const r = await fetch(`https://dados.cvm.gov.br/dados/FI/DOC/INF_DIARIO/DADOS/inf_diario_fi_${mesUlt.replace("-", "")}.zip`);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "infd-"));
      fs.writeFileSync(path.join(tmp, "i.zip"), Buffer.from(await r.arrayBuffer()));
      execFileSync("unzip", ["-o", "-q", path.join(tmp, "i.zip"), "-d", tmp]);
      const txt = fs.readdirSync(tmp).find((f) => /\.csv$/i.test(f));
      const [h, ...rows] = fs.readFileSync(path.join(tmp, txt), "latin1").trim().split(/\r?\n/);
      const c = h.split(";"), iC = c.includes("CNPJ_FUNDO_CLASSE") ? c.indexOf("CNPJ_FUNDO_CLASSE") : c.indexOf("CNPJ_FUNDO"), iS = c.indexOf("ID_SUBCLASSE"), iD = c.indexOf("DT_COMPTC"), iQ = c.indexOf("VL_QUOTA");
      const ult = {};
      for (const l of rows) { const v = l.split(";"); if (!faltam.includes(v[iC]) || (iS >= 0 && v[iS])) continue;
        if (!ult[v[iC]] || v[iD] > ult[v[iC]].d) ult[v[iC]] = { d: v[iD], q: Number(v[iQ]) }; }
      const linhas = Object.entries(ult).map(([k, x]) => `${k};${x.q}`);
      fs.appendFileSync(path.join(PREC, `${mesUlt}.csv`), linhas.join("\n") + (linhas.length ? "\n" : ""));
      fs.rmSync(tmp, { recursive: true, force: true });
      console.log(`cotas de fundos ${mesUlt}: ${linhas.length}/${faltam.length}`);
    } catch (e) { console.log("aviso: cotas de fundos indisponíveis:", String(e).slice(0, 120)); }
  }
}

// 2) CDI mensal (BCB SGS 4391, % no mês)
let cdi = {};
try {
  const hojeBR = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const r = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.4391/dados?formato=json&dataInicial=01/01/2024&dataFinal=${hojeBR}`);
  for (const x of await r.json()) { const [d, m, a] = x.data.split("/"); cdi[`${a}-${m}`] = Number(x.valor) / 100; }
} catch (e) { console.log("aviso: CDI indisponível:", String(e).slice(0, 120)); }

// 3) rendimento mensal dos FIIs (CVM): aproximação com o último informe mensal
const dyFii = {};
if (fs.existsSync("dados/fii_cvm.csv"))
  for (const l of fs.readFileSync("dados/fii_cvm.csv", "utf8").trim().split(/\r?\n/).slice(1)) { const v = l.split(";"); if (v[7] !== "") dyFii[v[0]] = Number(v[7]); }

// 4) retorno de cada mês que tem carteira, preços do mês e do mês anterior
const arq = path.join(HDIR, "desempenho.json");
const hist = fs.existsSync(arq) ? JSON.parse(fs.readFileSync(arq, "utf8")) : { meses: [] };
const feitos = new Map(hist.meses.map((m) => [m.mes, m]));
for (const [mes, cart] of Object.entries(carteiras).sort()) {
  // só conta como resultado real a carteira montada com dados até o fim do mês anterior (senão parte do "retorno do mês" já era conhecida)
  const base = cart.data_base || cart.data_ranking;
  if (!base || base >= mes + "-01") { feitos.delete(mes); continue; }
  const p0 = lerPrecos(mesAnterior(mes)), p1 = lerPrecos(mes);
  if (!p0 || !p1) continue;
  const segs = {}; let soma = 0, pesoOk = 0, pesoTot = 0;
  for (const [k, s] of Object.entries(cart.segmentos)) {
    let sr = 0, sw = 0;
    for (const a of s.ativos) {
      pesoTot += a.peso;
      const x0 = p0[a.id] * (a.id in p0 ? fatorEventos(a.id, mes) : 1), x1 = p1[a.id];
      if (!(x0 > 0 && x1 > 0)) continue;
      // FIIs: rendimentos da B3 (valor por cota, data com no mês) quando houver; senão, o DY do informe da CVM
      const PA = provMes(a.id, mes), temProvFii = PA.some(([dt]) => dt >= fimDoMes(mesAnterior(mesAnterior(mes))));
      const r = k === "fiis" ? (temProvFii ? retornoTotal(x0, x1, PA, fimDoMes(mesAnterior(mes)), fimDoMes(mes)) : x1 / x0 - 1 + (dyFii[a.id] || 0))
        : ["acoes", "bancos", "small", "bdrs"].includes(k) ? retornoTotal(x0, x1, PA, fimDoMes(mesAnterior(mes)), fimDoMes(mes))
        : x1 / x0 - 1;
      sr += a.peso * r; sw += a.peso;
    }
    if (sw) segs[k] = { nome: s.nome, retorno: sr / sw };
    soma += sr; pesoOk += sw;
  }
  if (!pesoOk) continue;
  const bench = (t) => { if (INDICES[t]) { const a = precoEm(INDICES[t], fimDoMes(mesAnterior(mes))), b = precoEm(INDICES[t], fimDoMes(mes)); return a > 0 && b > 0 ? b / a - 1 : null; }
    return p0[t] > 0 && p1[t] > 0 ? p1[t] / p0[t] - 1 : null; };
  // referência equivalente: mesmos pesos da carteira nos índices de cada segmento
  const REF = { acoes: "BOVA11", bancos: "BOVA11", small: "SMAL11", fiis: "IFIX", fundos: "CDI", intl: "IVVB11", bdrs: "BDRX" };
  let rs = 0, rw = 0;
  for (const [k, s] of Object.entries(cart.segmentos)) { const w = s.ativos.reduce((t, a) => t + a.peso, 0);
    const r = REF[k] === "CDI" ? cdi[mes] : bench(REF[k]); if (r == null || !Number.isFinite(r)) continue;
    if (segs[k]) segs[k].referencia = r; rs += w * r; rw += w; }
  feitos.set(mes, { mes, carteira: soma / pesoOk, referencia: rw ? rs / rw : null, cobertura: pesoOk / pesoTot, ibov_bova11: bench("BOVA11"), ifix_xfix11: bench("IFIX"),
    cdi: cdi[mes] ?? null, segmentos: segs });
}
const meses = [...feitos.values()].sort((a, b) => a.mes.localeCompare(b.mes));
const acum = (k) => meses.reduce((s, m) => (m[k] == null ? s : s * (1 + m[k])), 1) - 1;
const out = { atualizado: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), meses,
  acumulado: { carteira: acum("carteira"), ibov_bova11: acum("ibov_bova11"), ifix_xfix11: acum("ifix_xfix11"), cdi: acum("cdi") },
  notas: ["Ações: preço + dividendos/JCP; ETFs: preço.", "FIIs: preço + rendimento do último informe mensal da CVM.",
    "Fundos: variação da cota (líquida de taxas).", "Ibovespa medido pelo ETF BOVA11; IFIX pelo índice oficial da B3 (retorno total).", "Não considera custos de corretagem nem impostos."] };
fs.writeFileSync(arq, JSON.stringify(out, null, 1));
console.log(`desempenho: ${meses.length} mês(es) calculado(s)`, meses.length ? out.acumulado : "(o primeiro sai depois do fechamento do mês da primeira carteira)");
