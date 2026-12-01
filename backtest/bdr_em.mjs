// BDRs ponto no tempo: indicadores na data D só com balanços já entregues à SEC até D (campo "filed").
// Mesmas colunas de acoes.csv, para o ranking usar a mesma nota das ações (mesmos critérios e pesos).
//  - valor de mercado em dólar = preço da ação lá fora (na época) × ações em circulação (capa do 10-K/10-Q)
//  - P/L, P/VP, ROE, margens, EV/EBIT, dívida: tudo em dólar (não depende do câmbio nem da proporção BDR:ação)
//  - DY: dividendos por ação lá fora ÷ preço lá fora; liquidez, momento e volatilidade: o próprio BDR na B3 (em reais)
//  - retorno do BDR: preço na B3 + dividendos de lá ÷ preço de lá, menos 30% retidos nos EUA
import fs from "node:fs";
import path from "node:path";
import { CACHE, precoEm, negociacao, volatilidade, addMeses } from "../motor/pit.mjs";
import { TAGS } from "../coleta/bdr.mjs";

const ok = (x) => typeof x === "number" && Number.isFinite(x);
const ymd = (D) => D.replace(/-/g, "");
const dias = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
export const RETENCAO_EUA = 0.30;
export const LIBERACAO = "2020-10-22";

export function carregarBdrs(arqMapa = "dados/bdr_mapa.csv") {
  const vazio = { mapa: {}, sec: {}, us: {} };
  if (!fs.existsSync(arqMapa)) return vazio;
  const [h, ...ls] = fs.readFileSync(arqMapa, "utf8").trim().split(/\r?\n/), cols = h.split(";");
  const mapa = {}, sec = {}, us = {};
  for (const l of ls) {
    const o = Object.fromEntries(l.split(";").map((v, i) => [cols[i], v]));
    const fs1 = path.join(CACHE, "bdr", `sec_${String(o.cik).padStart(10, "0")}.json`), fu = path.join(CACHE, "bdr", `eua_${o.ticker_us}.json`);
    if (!fs.existsSync(fs1) || !fs.existsSync(fu)) continue;
    sec[o.cik] ||= JSON.parse(fs.readFileSync(fs1, "utf8"));
    us[o.ticker_us] ||= JSON.parse(fs.readFileSync(fu, "utf8"));
    mapa[o.bdr] = { ...o, setor: Number(o.setor) };
  }
  return { mapa, sec, us };
}

// ---------------------------------------------------------------- balanços conhecidos em D
// entre os campos possíveis de cada grupo (em ordem de preferência), o primeiro que esteja atualizado: empresas trocam de campo
// ao longo dos anos (ex.: Apple deixou "Revenues" em 2018), e campos raros não devem passar na frente do principal
const fatos = (f, grupo) => {
  const cands = TAGS[grupo].map((t) => f[t]).filter((l) => l?.length).map((l) => [l, l.reduce((m, x) => (x[1] > m ? x[1] : m), "")]);
  if (!cands.length) return null;
  const fim = cands.reduce((m, c) => (c[1] > m ? c[1] : m), "");
  return cands.find((c) => dias(c[1], fim) <= 200)[0];
};
// valor de saldo (balanço patrimonial) mais recente entregue até D
function saldo(f, grupo, D) {
  const l = fatos(f, grupo); if (!l) return NaN;
  let melhor = null;
  for (const [s, e, v, filed] of l) { if (s || filed > D) continue; if (!melhor || e > melhor[1] || (e === melhor[1] && filed < melhor[3])) melhor = [s, e, v, filed]; }
  return melhor ? melhor[2] : NaN;
}
// ações em circulação: capa do formulário mais recente (soma as classes informadas na mesma data)
function acoesEm(f, D) {
  const l = fatos(f, "acoes");
  if (l) {
    let ult = null; for (const x of l) if (x[3] <= D && (!ult || x[3] > ult)) ult = x[3];
    // capa com mais de 9 meses de defasagem (empresa passou a informar por classe) não vale: usa a média do balanço
    if (ult && dias(ult, D) < 280) { const ds = l.filter((x) => x[3] === ult), e = ds.reduce((m, x) => (x[1] > m ? x[1] : m), ""); return ds.filter((x) => x[1] === e).reduce((s, x) => s + x[2], 0); }
  }
  // empresas com mais de uma classe (ex.: Alphabet, Meta) não têm o total na capa: média ponderada de ações do período mais recente
  const ps = periodos(f, "acoes_med", D).sort((a, b) => (a.e < b.e ? -1 : a.e > b.e ? 1 : a.d - b.d));
  const u = ps.at(-1);
  return u && dias(u.e, D) < 280 ? u.v : NaN;
}
// fluxos (receita, lucro...) por período. Repetidos: vale a primeira entrega (documentos posteriores às vezes repetem o número
// em milhares; e a primeira entrega é o que se sabia na época)
function periodos(f, grupo, D) {
  const l = fatos(f, grupo); if (!l) return [];
  const m = new Map();
  for (const [s, e, v, filed] of l) { if (!s || filed > D) continue; const k = s + "|" + e; if (!m.has(k) || m.get(k).filed > filed) m.set(k, { s, e, v, filed, d: dias(s, e) }); }
  return [...m.values()];
}
const anuaisDe = (ps) => { const a = ps.filter((p) => p.d >= 340 && p.d <= 380), m = new Map();
  for (const p of a) if (!m.has(p.e) || m.get(p.e).filed > p.filed) m.set(p.e, p); return [...m.values()].sort((x, y) => (x.e < y.e ? -1 : 1)); };
// últimos 12 meses: anual mais recente, ou anual anterior + acumulado do ano - mesmo acumulado do ano anterior
export function ttm(f, grupo, D) {
  const ps = periodos(f, grupo, D); if (!ps.length) return NaN;
  const an = anuaisDe(ps), ultA = an.at(-1);
  const ytd = ps.filter((p) => p.d >= 80 && p.d < 340).sort((a, b) => (a.e < b.e ? -1 : a.e > b.e ? 1 : b.d - a.d))
    .filter((p, i, arr) => !arr.slice(i + 1).some((q) => q.e === p.e));          // no mesmo fim, o maior acumulado
  const ultY = ytd.at(-1);
  if (!ultY || (ultA && ultA.e >= ultY.e)) return ultA ? ultA.v : NaN;
  const A = an.find((a) => Math.abs(dias(a.e, ultY.s)) <= 20 || Math.abs(dias(a.e, ultY.e) + ultY.d) <= 20);
  const P = ps.find((p) => Math.abs(dias(p.e, ultY.e) - 365) <= 20 && Math.abs(p.d - ultY.d) <= 20);
  if (A && P) return A.v + ultY.v - P.v;
  return ultA ? ultA.v : NaN;
}

// preço da ação lá fora em D: o Yahoo ajusta por desdobramentos; para o valor de mercado, volta ao preço da época
export function precoEua(u, D) {
  const k = ymd(D); let p = NaN;
  for (const [d, c] of u.precos) { if (d > k) break; p = c; }
  const fator = (u.splits || []).reduce((x, [d, r]) => (d > k ? x * r : x), 1);
  return { ajustado: p, epoca: p * fator };
}
const divsEntre = (u, a, b) => (u.divs || []).reduce((s, [d, v]) => (d > ymd(a) && d <= ymd(b) ? s + v : s), 0);

export function bdrsEm(ctx, D) {
  const { mapa, sec, us } = ctx.bdr || {}; if (!mapa) return [];
  // BDRs não patrocinados só ficaram abertos ao investidor comum em 22/10/2020 (CVM): antes disso, fora do estudo
  if (D < LIBERACAO) return [];
  const neg2 = negociacao(ctx.painel, D, 2), linhas = [];
  const ptax = ctx.ptax ? cambioEm(ctx.ptax, D) : NaN;
  for (const [t, m] of Object.entries(mapa)) {
    if (!neg2[t]) continue;
    const f = sec[m.cik], u = us[m.ticker_us]; if (!f || !u) continue;
    const cot = precoEm(ctx.painel[t], D); if (!(cot > 0)) continue;
    const { ajustado, epoca } = precoEua(u, D); if (!(epoca > 0)) continue;
    const acoes = acoesEm(f, D); if (!(acoes > 0)) continue;
    const mcap = epoca * acoes;
    const ll = ttm(f, "lucro", D), rec = ttm(f, "receita", D), ebit = ttm(f, "ebit", D), da = ttm(f, "da", D);
    const pl = saldo(f, "pl", D), caixa = (saldo(f, "caixa", D) || 0) + (saldo(f, "aplic", D) || 0);
    const divida = (saldo(f, "divida_lp", D) || 0) + (saldo(f, "divida_cp", D) || 0);
    const ac = saldo(f, "ativo_circ", D), pc = saldo(f, "passivo_circ", D);
    // P/VP acima de 60 ou valor de mercado absurdo = ações/preço em bases diferentes: fora do mês (como nas ações)
    if (pl > 0 && mcap / pl > 60) continue;
    const ev = mcap + divida - caixa;
    const dy12 = ajustado > 0 ? divsEntre(u, addMeses(D, -12), D) / ajustado * 100 : NaN;
    const janelas = [0, 1, 2].map((k) => { const fim = addMeses(D, -12 * k), p = precoEua(u, fim).ajustado; return p > 0 ? divsEntre(u, addMeses(fim, -12), fim) / p * 100 : NaN; });
    // crescimento e consistência pelos 10-K (até 5 exercícios)
    const anR = anuaisDe(periodos(f, "receita", D)), anL = anuaisDe(periodos(f, "lucro", D)).slice(-5);
    const r0 = anR.at(-1), r5 = anR.find((a) => Math.abs(dias(a.e, r0?.e || a.e) - 5 * 365) <= 40) || (anR.length >= 4 ? anR.at(-4) : null);
    const anos = r0 && r5 ? dias(r5.e, r0.e) / 365 : 0;
    const cresc = r0 && r5 && anos >= 2.5 && r0.v > 0 && r5.v > 0 ? ((r0.v / r5.v) ** (1 / anos) - 1) * 100 : NaN;
    const roes = anL.map((a) => { const p = saldoNaData(f, "pl", a.e, D); return p > 0 ? a.v / p * 100 : NaN; }).filter(ok);
    const mr = roes.length ? roes.reduce((a, b) => a + b, 0) / roes.length : NaN;
    const roeDp = roes.length >= 3 ? Math.sqrt(roes.reduce((s, x) => s + (x - mr) ** 2, 0) / (roes.length - 1)) : NaN;
    linhas.push({ papel: t, setor: m.setor, cot, pl: mcap / ll, pvp: mcap / pl, dy: dy12, dy_idiv: janelas.every(ok) ? [...janelas].sort((a, b) => a - b)[1] : NaN,
      evebit: ev / ebit, evebitda: ok(da) ? ev / (ebit + Math.abs(da)) : NaN, mebit: ebit / rec * 100, mliq: ll / rec * 100, lcorr: ac / pc,
      roic: ebit * 0.79 / (pl + divida) * 100, roe: ll / pl * 100, liq2m_mil: neg2[t].vol_dia / 1e3,
      pl_mil: ok(ptax) ? pl * ptax / 1e3 : NaN, divliq_pl: (divida - caixa) / pl, cresc5a: cresc,
      mom: momentoBdr(ctx.painel[t], D), vol12: volatilidade(ctx.painel[t], D),
      anos_lucro: anL.length >= 3 ? anL.filter((a) => a.v > 0).length / anL.length * 5 : NaN, roe_dp: roeDp,
      lucro_cresc: anL.length >= 3 ? anL.slice(1).filter((a, i) => a.v > anL[i].v).length / (anL.length - 1) * 4 : NaN, dpa3: NaN,
      ticker_us: m.ticker_us, nome: m.nome });
  }
  return linhas;
}
function saldoNaData(f, grupo, e, D) {
  const l = fatos(f, grupo); if (!l) return NaN;
  let v = NaN, fl = ""; for (const x of l) if (!x[0] && x[1] === e && x[3] <= D && x[3] > fl) { v = x[2]; fl = x[3]; }
  return v;
}
const momentoBdr = (s, D) => { const a = precoEm(s, addMeses(D, -12)), b = precoEm(s, addMeses(D, -1)); return a > 0 && b > 0 ? (b / a - 1) * 100 : NaN; };

// dividendos do BDR de D a F em fração do preço (líquidos da retenção dos EUA): a parte "renda" do retorno
export function rendaBdr(ctx, t, D, F) {
  const m = ctx.bdr?.mapa?.[t], u = m && ctx.bdr.us[m.ticker_us]; if (!u) return 0;
  const pu = precoEua(u, D).ajustado; return pu > 0 ? divsEntre(u, D, F) / pu * (1 - RETENCAO_EUA) : 0;
}
// retorno total do BDR de D a F: preço na B3 + dividendos de lá (data ex no período) ÷ preço de lá, líquidos da retenção dos EUA
export function retornoBdr(ctx, t, D, F) {
  const p0 = precoEm(ctx.painel[t], D), p1 = precoEm(ctx.painel[t], F);
  if (!(p0 > 0 && p1 > 0)) return NaN;
  const m = ctx.bdr?.mapa?.[t], u = m && ctx.bdr.us[m.ticker_us];
  const pu = u ? precoEua(u, D).ajustado : NaN;
  const dy = u && pu > 0 ? divsEntre(u, D, F) / pu * (1 - RETENCAO_EUA) : 0;
  return p1 / p0 - 1 + dy;
}

// dólar PTAX (Banco Central, SGS 1), com cache de 20 horas
export async function carregarPtax() {
  const arq = path.join(CACHE, "ptax.json");
  if (fs.existsSync(arq) && Date.now() - fs.statSync(arq).mtimeMs < 20 * 3600e3) return JSON.parse(fs.readFileSync(arq, "utf8"));
  const hoje = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }), out = {};
  try {
    for (const [ini, fim] of [["01/01/2010", "31/12/2017"], ["01/01/2018", hoje]]) {
      const r = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.1/dados?formato=json&dataInicial=${ini}&dataFinal=${fim}`);
      for (const x of await r.json()) out[x.data.split("/").reverse().join("-")] = Number(x.valor);
    }
    fs.writeFileSync(arq, JSON.stringify(out));
  } catch { if (fs.existsSync(arq)) return JSON.parse(fs.readFileSync(arq, "utf8")); }
  return out;
}
function cambioEm(ptax, D) { let v = NaN; for (const [d, x] of Object.entries(ptax)) { if (d > D) break; v = x; } return v; }
