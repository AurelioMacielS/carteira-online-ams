// Ranking v2 (metodologia revisada) – lê os CSVs coletados e gera resultado_v2.json
// uso: node ranking_v2.mjs <pasta_dados> <saida.json> [smll.txt]
import fs from "node:fs";
import path from "node:path";

const [dir, outFile, smllFile] = process.argv.slice(2);
const readCsv = (f) => {
  const [h, ...rows] = fs.readFileSync(path.join(dir, f), "utf8").trim().split(/\r?\n/);
  const cols = h.split(";");
  return rows.map((l) => {
    const v = l.split(";"), o = {};
    cols.forEach((c, i) => { const x = v[i]; o[c] = x === "" || x === undefined ? NaN : (isNaN(+x) ? x : +x); });
    return o;
  });
};
const ok = (x) => typeof x === "number" && Number.isFinite(x);
// percentil 0..100 entre os valores válidos; NaN -> 50 (neutro)
function pct(arr, key, hi = true) {
  const vals = arr.map((r) => r[key]).filter(ok).sort((a, b) => a - b);
  const n = vals.length;
  return arr.map((r) => {
    const x = r[key];
    if (!ok(x) || n <= 1) return 50;
    let lt = 0, eq = 0;
    for (const v of vals) { if (v < x) lt++; else if (v === x) eq++; }
    const p = (lt + (eq - 1) / 2) / (n - 1) * 100;
    return hi ? p : 100 - p;
  });
}
const avg = (...xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const r2 = (x) => (ok(x) ? Math.round(x * 100) / 100 : null);

// ------------------------------------------------------------------ AÇÕES
const SETORES = {1:"Agropecuária",2:"Água e Saneamento",3:"Alimentos Processados",4:"Saúde",5:"Automóveis e Motocicletas",6:"Bebidas",7:"Comércio (varejo)",8:"Comércio e Distribuição",9:"Computadores e Equipamentos",10:"Construção Civil",11:"Construção e Engenharia",12:"Diversos",13:"Embalagens",14:"Energia Elétrica",15:"Equipamentos",16:"Exploração de Imóveis",17:"Gás",18:"Holdings Diversificadas",19:"Hotéis e Restaurantes",20:"Bancos",21:"Madeira e Papel",22:"Máquinas e Equipamentos",23:"Materiais Diversos",24:"Material de Transporte",25:"Medicamentos",26:"Mídia",27:"Mineração",28:"Outros",29:"Outros Títulos",30:"Petróleo e Gás",31:"Previdência e Seguros",32:"Uso Pessoal e Limpeza",33:"Tecnologia",34:"Químicos",35:"Securitizadoras",36:"Serviços Diversos",37:"Serviços Financeiros",38:"Siderurgia e Metalurgia",39:"Tecidos e Vestuário",40:"Telecomunicações",41:"Transporte",42:"Utilidades Domésticas",43:"Viagens e Lazer"};
// macrossetor (agrupa setores pequenos em vez de comparar com o mercado todo)
const MACRO = {1:"Consumo não cíclico",3:"Consumo não cíclico",6:"Consumo não cíclico",32:"Consumo não cíclico",4:"Saúde",25:"Saúde",
  2:"Utilidade pública",14:"Utilidade pública",17:"Utilidade pública",
  5:"Bens industriais",9:"Bens industriais",11:"Bens industriais",15:"Bens industriais",22:"Bens industriais",24:"Bens industriais",41:"Bens industriais",36:"Bens industriais",
  7:"Consumo cíclico",8:"Consumo cíclico",10:"Consumo cíclico",16:"Consumo cíclico",19:"Consumo cíclico",39:"Consumo cíclico",42:"Consumo cíclico",43:"Consumo cíclico",26:"Consumo cíclico",
  13:"Materiais básicos",21:"Materiais básicos",23:"Materiais básicos",27:"Materiais básicos",34:"Materiais básicos",38:"Materiais básicos",
  30:"Petróleo e gás",33:"Tecnologia e telecom",40:"Tecnologia e telecom",
  20:"Financeiro",31:"Financeiro",37:"Financeiro",12:"Outros",18:"Outros",28:"Outros",29:"Outros",35:"Financeiro"};
const FIN = new Set([20, 31, 37, 35]);
const MIN_PARES = 5;

function prepAcoes(raw, liqMin) {
  let d = raw.filter((r) => r.liq2m_mil * 1e3 >= liqMin && r.setor > 0);
  const excl = {
    "lucro negativo/P/L inválido": d.filter((r) => !(r.pl > 0)).length,
    "patrimônio negativo": d.filter((r) => !(r.pl_mil > 0)).length,
  };
  d = d.filter((r) => r.pl > 0 && r.pvp > 0 && r.pl_mil > 0 && r.roe > 0);
  // uma ação por empresa (a mais líquida)
  d.sort((a, b) => b.liq2m_mil - a.liq2m_mil);
  const seen = new Set();
  d = d.filter((r) => { const e = r.papel.slice(0, 4); if (seen.has(e)) return false; seen.add(e); return true; });
  for (const r of d) {
    r.fin = FIN.has(r.setor);
    r.mcap_bi = r.pvp * r.pl_mil / 1e6;             // valor de mercado (R$ bi) = P/VP × PL
    if (r.fin) for (const c of ["evebit", "mebit", "mliq", "lcorr", "roic", "divliq_pl"]) r[c] = NaN;
    if (r.cresc5a === 0) r.cresc5a = NaN;            // 0,0 = dado ausente na fonte
    r.ey = 1 / r.pl;
    r.ebit_yield = r.evebit > 0 ? 1 / r.evebit : (ok(r.evebit) ? -1 : NaN); // EV/EBIT negativo = pior
    r.dy_c = Math.min(r.dy, 12);                     // DY acima de 12% não ganha pontos extras
    r.roe_c = Math.min(r.roe, 50);
    r.roe_pvp = r.roe_c / r.pvp;                     // retorno "comprado" por real de patrimônio pago
    r.mliq_c = ok(r.mliq) ? Math.max(-50, Math.min(r.mliq, 60)) : NaN;
    r.grupo = SETORES[r.setor];
  }
  // grupo de comparação: setor (>=5 pares) senão macrossetor
  const cnt = {};
  d.forEach((r) => (cnt[r.setor] = (cnt[r.setor] || 0) + 1));
  d.forEach((r) => { r.base = cnt[r.setor] >= MIN_PARES ? SETORES[r.setor] : "macro: " + MACRO[r.setor]; });
  return { d, excl };
}

function notaAcoes(d) {
  const grupos = {};
  d.forEach((r) => (grupos[r.base] ||= []).push(r));
  for (const g of Object.values(grupos)) {
    const P = (k, hi = true) => pct(g, k, hi);
    const ey = P("ey"), pvp = P("pvp", false), eby = P("ebit_yield"), roe = P("roe_c"), roic = P("roic"),
      ml = P("mliq_c"), dy = P("dy_c"), dl = P("divliq_pl", false), lc = P("lcorr"), cr = P("cresc5a"), roePvp = P("roe_pvp");
    g.forEach((r, i) => {
      if (r.fin) { // bancos/seguradoras (Damodaran): ROE/(P/VP) 40, ROE 25, DY 20, P/L 15 -> valuation = (40*roe_pvp + 15*ey)/55
        r.sub = { valuation: (40 * roePvp[i] + 15 * ey[i]) / 55, rentabilidade: roe[i], dividendos: dy[i], saude: 50, crescimento: cr[i] };
      } else {
        r.sub = { valuation: avg(ey[i], pvp[i], eby[i]), rentabilidade: avg(roe[i], roic[i], ml[i]), dividendos: dy[i],
          saude: avg(dl[i], lc[i]), crescimento: cr[i] };
      }
      const W = r.fin ? { valuation: .55, rentabilidade: .25, dividendos: .20, saude: 0, crescimento: 0 }
                      : { valuation: .30, rentabilidade: .30, dividendos: .15, saude: .15, crescimento: .10 };
      let n = 0; for (const k in W) n += W[k] * r.sub[k];
      // sinais de alerta (cada um tira 5 pontos; transparente e auditável)
      r.alertas = [];
      if (r.pl < 3) r.alertas.push("P/L < 3: lucro possivelmente não recorrente");
      if (r.dy > 15) r.alertas.push("DY > 15%: provável dividendo extraordinário");
      if (!r.fin && r.divliq_pl > 2) r.alertas.push("Dív.líq/PL > 2");
      if (!r.fin && ok(r.lcorr) && r.lcorr < 1) r.alertas.push("liquidez corrente < 1");
      if (r.cresc5a < 0) r.alertas.push("receita caiu em 5 anos");
      r.nota = Math.max(0, n - 5 * r.alertas.length);
    });
  }
  return d;
}
const linhaAcao = (r) => ({ papel: r.papel, setor: r.grupo, base: r.base, nota: r2(r.nota), cot: r.cot, pl: r2(r.pl), pvp: r2(r.pvp),
  dy: r2(r.dy), roe: r2(r.roe), roic: r2(r.roic), mliq: r2(r.mliq), divliq_pl: r2(r.divliq_pl), cresc5a: r2(r.cresc5a),
  liq_mi: r2(r.liq2m_mil / 1e3), mcap_bi: r2(r.mcap_bi), sub: Object.fromEntries(Object.entries(r.sub).map(([k, v]) => [k, Math.round(v)])), alertas: r.alertas });

const acoesRaw = readCsv("acoes.csv");
const { d: acoes, excl } = prepAcoes(acoesRaw, 5e6); // liquidez mínima R$ 5 mi/dia para o top geral
notaAcoes(acoes);
const listaFin = acoes.filter((r) => r.fin).sort((a, b) => b.nota - a.nota).slice(0, 30).map(linhaAcao);
const listaAcoes = acoes.filter((r) => !r.fin).sort((a, b) => b.nota - a.nota).slice(0, 30).map(linhaAcao);
const topFin = listaFin.slice(0, 10), topAcoes = listaAcoes.slice(0, 10);

// SMALL CAPS: carteira SMLL (B3) se fornecida; senão, valor de mercado < R$ 10 bi
let smll = null;
if (smllFile && fs.existsSync(smllFile)) smll = new Set(fs.readFileSync(smllFile, "utf8").split(/\W+/).filter(Boolean).map((t) => t.toUpperCase()));
const { d: scBase } = prepAcoes(acoesRaw, 1e6);    // small caps: liquidez mínima R$ 1 mi/dia
const sc = scBase.filter((r) => smll ? smll.has(r.papel) : r.mcap_bi < 10);
notaAcoes(sc);
const listaSmall = sc.filter((r) => !r.fin).sort((a, b) => b.nota - a.nota).slice(0, 30).map(linhaAcao);
const topSmall = listaSmall.slice(0, 10);

// ------------------------------------------------------------------ FIIs
const SEG = { "Papéis": "Papel (CRI)", "Imóveis Industriais e Logísticos": "Logística", "Lajes Corporativas": "Lajes corporativas",
  "Shoppings": "Shoppings", "Misto": "Híbrido/renda urbana", "Imóveis Comerciais - Outros": "Híbrido/renda urbana", "Varejo": "Híbrido/renda urbana",
  "Agências de Bancos": "Híbrido/renda urbana", "Fundo de Fundos": "Fundo de fundos" };
const PAPEL = new Set(["Papel (CRI)", "Fundo de fundos"]);
const fRaw = readCsv("fiis.csv");
const opt = (arq) => (fs.existsSync(path.join(dir, arq)) ? readCsv(arq) : []);
const segFixo = Object.fromEntries(opt("fii_segmentos.csv").map((r) => [r.ticker, r.setor]));   // classificação Funds Explorer (base)
const cvm = Object.fromEntries(opt("fii_cvm.csv").map((r) => [r.ticker, r]));                     // informe mensal CVM
let f = fRaw.map((r) => {
  const c = cvm[r.papel] || {};
  let setor = segFixo[r.papel];
  if (!setor) setor = c.pct_recebiveis >= 0.6 ? "Papéis" : c.pct_fii >= 0.6 ? "Fundo de Fundos" : r.setor;
  const cotistas = ok(r.cotistas) ? r.cotistas : (c.cotistas > 0 ? c.cotistas : NaN);
  const semTaxa = !ok(r.tx_gestao) && !ok(r.tx_adm);
  return { ...r, setor, cotistas, tx_adm: semTaxa && ok(c.tx_adm_12m) ? c.tx_adm_12m : r.tx_adm, segmento: SEG[setor] || null };
});
const fExcl = { "segmento não classificado/desenvolvimento": f.filter((r) => !r.segmento).length };
f = f.filter((r) => r.segmento && r.liq_mil >= 1000 && r.pvp >= 0.6 && r.pvp <= 1.3 && r.dy12 > 0 && r.dy12 <= 18 &&
  r.pl_mi >= 500 && (r.cotistas >= 5000 || !ok(r.cotistas)));
for (const r of f) {
  r.taxa = (ok(r.tx_gestao) ? r.tx_gestao : 0) + (ok(r.tx_adm) ? r.tx_adm : 0) || NaN;
  if (r.taxa > 3) r.taxa = NaN;
  r.consist = ok(r.dy12med) && r.dy12 > 0 ? -Math.abs(r.dy12med * 12 / r.dy12 - 1) : NaN; // média mensal coerente com o acumulado
  r.dy_c = Math.min(r.dy12, 14);
  r.lliq = Math.log(r.liq_mil); r.lpl = Math.log(r.pl_mi); r.lcot = ok(r.cotistas) ? Math.log(r.cotistas) : NaN;
}
const fg = {};
f.forEach((r) => (fg[r.segmento] ||= []).push(r));
for (const g of Object.values(fg)) {
  const dy = pct(g, "dy_c"), pvp = pct(g, "pvp", false), lq = pct(g, "lliq"), vol = pct(g, "vol", false), pl = pct(g, "lpl"),
    at = pct(g, "ativos"), tx = pct(g, "taxa", false), ct = pct(g, "lcot");
  g.forEach((r, i) => {
    const papel = PAPEL.has(r.segmento);
    const W = { dy: .25, pvp: .20, liq: .15, vol: .15, pl: .10, ativos: papel ? 0 : .10, taxa: .05, cot: papel ? .10 : 0 };
    const s = { dy: dy[i], pvp: pvp[i], liq: lq[i], vol: vol[i], pl: pl[i], ativos: at[i], taxa: tx[i], cot: ct[i] };
    let n = 0; for (const k in W) n += W[k] * s[k];
    r.alertas = [];
    if (r.dy12 > 15) r.alertas.push("DY 12m > 15%: checar recorrência");
    if (!papel && r.ativos <= 2) r.alertas.push("1-2 imóveis: concentração");
    if (r.pvp < 0.7) r.alertas.push("desconto > 30%: investigar motivo");
    r.nota = Math.max(0, n - 5 * r.alertas.length);
  });
}
const linhaFii = (r) => ({ papel: r.papel, segmento: r.segmento, nota: r2(r.nota), cot: r.cot, pvp: r.pvp, dy12: r.dy12, liq_mi: r2(r.liq_mil / 1e3),
  pl_mi: r.pl_mi, ativos: PAPEL.has(r.segmento) ? null : r.ativos, vol: r.vol, taxa: r2(r.taxa), cotistas: r.cotistas, alertas: r.alertas });
const topFiis = [...f].sort((a, b) => b.nota - a.nota).slice(0, 10).map(linhaFii);
const fiisPorSeg = Object.fromEntries(Object.entries(fg).map(([k, g]) => [k, { n: g.length, top: [...g].sort((a, b) => b.nota - a.nota).slice(0, 5).map(linhaFii) }]));

// ------------------------------------------------------------------ FUNDOS (top da CVM já calculado; reaplica filtros v2)
const fj = JSON.parse(fs.readFileSync(path.join(dir, "fundos_top.json"), "utf8"));
const fundos = {};
for (const [cat, v] of Object.entries(fj.cats)) {
  const rows = v.top.map((row) => Object.fromEntries(fj.cols.map((c, i) => [c, row[i]])));
  for (const r of rows) {
    r.pct_cdi = Math.round(r.ret12 / fj.cdi12 * 100);
    r.calmar = r.mdd < 0 ? r2(r.ret12 / -r.mdd) : null;
    r.alertas = [];
    if (cat === "Multimercado" && r.vol < 1) r.alertas.push("vol < 1% a.a.: comportamento de renda fixa/CDI, não de multimercado");
    if (r.cotistas < 300) r.alertas.push("poucos cotistas");
    if (/PRIVATE|EXCLUSIVE|PRIME|VIP|INSTITUC/i.test(r.nome)) r.alertas.push("pode ter aplicação mínima alta/público restrito");
    if (r.mdd < -15) r.alertas.push("queda máxima > 15% em 12m");
  }
  fundos[cat] = { n: v.n, top: rows };
}

fs.writeFileSync(outFile, JSON.stringify({
  gerado_em: process.env.DATA_REF || new Date().toISOString().slice(0, 10), cotas_fundos: fj.data,
  cdi12: fj.cdi12, acoes: { universo: acoes.length, excluidas: excl, top: topAcoes, financeiras: topFin, lista: listaAcoes, lista_fin: listaFin },
  small: { criterio: smll ? `carteira SMLL B3 (${smll.size} tickers)` : "valor de mercado < R$ 10 bi (proxy)", universo: sc.length, top: topSmall, lista: listaSmall },
  fiis: { universo: f.length, excluidos: fExcl, top: topFiis, lista: [...f].sort((a, b) => b.nota - a.nota).slice(0, 30).map(linhaFii), segmentos: fiisPorSeg }, fundos,
}, null, 1));
console.log("acoes", acoes.length, "small", sc.length, "fiis", f.length);
console.log("TOP ações:", topAcoes.map((r) => `${r.papel} ${r.nota}`).join(", "));
console.log("TOP small:", topSmall.map((r) => `${r.papel} ${r.nota} (${r.mcap_bi}bi)`).join(", "));
console.log("TOP FIIs:", topFiis.map((r) => `${r.papel} ${r.nota}`).join(", "));
