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
// pesos: config/pesos.json (ou o arquivo indicado em PESOS=...), para o backtest poder testar variações
import { fileURLToPath } from "node:url";
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PESOS = JSON.parse(fs.readFileSync(process.env.PESOS || path.join(RAIZ, "config", "pesos.json"), "utf8"));
const COMPLETA = process.env.SAIDA_COMPLETA === "1";
// variantes de teste (não usadas no sistema oficial):
//  FILTRO_SARDINHA=1 -> sem estatais (CVM), lucro em todos os últimos 5 anos e Dív.líq/EBITDA < 3 (não financeiras)
//  FILTRO_BAZIN=1    -> ações e bancos só com dividend yield de 12 meses >= 6%
const ESTATAIS = new Set(fs.existsSync(process.env.ESTATAIS || path.join(RAIZ, "dados", "estatais.txt"))
  ? fs.readFileSync(process.env.ESTATAIS || path.join(RAIZ, "dados", "estatais.txt"), "utf8").split(/\r?\n/).filter((l) => l && !l.startsWith("#")) : []);
const passaSardinha = (r) => process.env.FILTRO_SARDINHA !== "1" ||
  (!ESTATAIS.has(r.papel) && r.anos_lucro >= 4.99 && (r.fin || (Number.isFinite(r.dle) && r.dle < 3)));
const passaBazin = (r) => process.env.FILTRO_BAZIN !== "1" || r.dy >= 6;
//  FILTRO_RENDA=1    -> estudo de renda mensal: só ações que pagaram proventos em 4+ dos últimos 12 meses e DY 12m >= 4%
const passaRenda = (r) => process.env.FILTRO_RENDA !== "1" || (r.meses_prov12 >= 4 && r.dy >= 4);      // lista todos os ativos com subnotas (para a calibração)
const optCsv = (arq) => (fs.existsSync(path.join(dir, arq)) ? readCsv(arq) : []);
const NEG = Object.fromEntries(optCsv("negociacao.csv").map((r) => [r.ticker, r]));      // COTAHIST B3, 3 meses
const FUND = Object.fromEntries(optCsv("fundamentos.csv").map((r) => [r.ticker, r]));    // DFP CVM
const temNeg = Object.keys(NEG).length > 0;
// filtros dos índices B3 (Manual de Definições e Procedimentos): presença >= 95% dos pregões e sem penny stock (preço médio < R$ 1)
const filtroB3 = (t) => !temNeg || (NEG[t] && NEG[t].presenca >= 0.95 && NEG[t].preco_medio >= 1);
const MIN_PARES = 5;

function prepAcoes(raw, liqMin) {
  // cópias: a passada das small caps não pode sobrescrever nota/base das ações grandes (usadas em SAIDA_COMPLETA)
  let d = raw.filter((r) => r.liq2m_mil * 1e3 >= liqMin && r.setor > 0).map((r) => ({ ...r }));
  const excl = {
    "lucro negativo/P/L inválido": d.filter((r) => !(r.pl > 0)).length,
    "patrimônio negativo": d.filter((r) => !(r.pl_mil > 0)).length,
  };
  d = d.filter((r) => r.pl > 0 && r.pvp > 0 && r.pl_mil > 0 && r.roe > 0);
  if (temNeg) {
    excl["presença < 95% ou penny stock (critério B3)"] = d.filter((r) => !filtroB3(r.papel)).length;
    d = d.filter((r) => filtroB3(r.papel));
  }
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
    // DY da nota: mediana de 3 janelas de 12 meses (IDIV) quando houver histórico; teto de 12%
    r.dy_c = Math.min(ok(r.dy_idiv) ? r.dy_idiv : r.dy, 12);
    r.roe_c = Math.min(r.roe, 50);
    r.roe_pvp = r.roe_c / r.pvp;                     // retorno "comprado" por real de patrimônio pago
    r.mliq_c = ok(r.mliq) ? Math.max(-50, Math.min(r.mliq, 60)) : NaN;
    r.grupo = SETORES[r.setor];
    const fu = !r.fin && FUND[r.papel];
    r.fscore = fu ? fu.fscore : NaN; r.fmax = fu ? fu.fscore_max : NaN;
    r.qual = fu && fu.fscore_max ? fu.fscore / fu.fscore_max * 100 : NaN;     // Piotroski em 0–100 (absoluto, não percentil)
    r.altman = fu ? fu.altman_z : NaN; r.dle = fu ? fu.divliq_ebitda : NaN;
    r.lliq = Math.log(r.liq2m_mil); r.presenca = NEG[r.papel]?.presenca;
  }
  // grupo de comparação: setor (>=5 pares) senão macrossetor
  const cnt = {};
  d.forEach((r) => (cnt[r.setor] = (cnt[r.setor] || 0) + 1));
  d.forEach((r) => { r.base = cnt[r.setor] >= MIN_PARES ? SETORES[r.setor] : "macro: " + MACRO[r.setor]; });
  return { d, excl };
}

function notaAcoes(d, small = false) {
  const grupos = {};
  d.forEach((r) => (grupos[r.base] ||= []).push(r));
  for (const g of Object.values(grupos)) {
    const P = (k, hi = true) => pct(g, k, hi);
    const ey = P("ey"), pvp = P("pvp", false), eby = P("ebit_yield"), roe = P("roe_c"), roic = P("roic"),
      ml = P("mliq_c"), dy = P("dy_c"), dl = P("divliq_pl", false), lc = P("lcorr"), cr = P("cresc5a"), roePvp = P("roe_pvp"),
      alt = P("altman"), dle = P("dle", false), lq = P("lliq"), mom = P("mom"), bv = P("vol12", false),
      cAnos = P("anos_lucro"), cDp = P("roe_dp", false), cCresc = P("lucro_cresc");
    g.forEach((r, i) => {
      if (r.fin) { // bancos/seguradoras (Damodaran): ROE/(P/VP) 40, ROE 25, DY 20, P/L 15 -> valuation = (40*roe_pvp + 15*ey)/55
        r.sub = { valuation: (40 * roePvp[i] + 15 * ey[i]) / 55, rentabilidade: roe[i], dividendos: dy[i], saude: 50, crescimento: cr[i], qualidade: 50, liquidez: lq[i], momento: mom[i], baixa_vol: bv[i], consistencia: avg(cAnos[i], cDp[i], cCresc[i]) };
      } else {
        r.sub = { valuation: avg(ey[i], pvp[i], eby[i]), rentabilidade: avg(roe[i], roic[i], ml[i]), dividendos: dy[i],
          saude: avg(dl[i], lc[i], alt[i], dle[i]), crescimento: cr[i], qualidade: ok(r.qual) ? r.qual : 50, liquidez: lq[i],
          momento: mom[i], baixa_vol: bv[i], consistencia: avg(cAnos[i], cDp[i], cCresc[i]) };
      }
      // pesos: financeiras (Damodaran) · demais (fatores valor/qualidade + Piotroski) · small caps (liquidez com peso próprio)
      const W = r.fin ? PESOS.financeiras : small ? PESOS.small : PESOS.acoes;
      let n = 0, tw = 0; for (const k in W) if (W[k]) { n += W[k] * (r.sub[k] ?? 50); tw += W[k]; }
      n = tw ? n / tw : 50;
      // sinais de alerta (cada um tira 5 pontos; transparente e auditável)
      r.alertas = [];
      if (r.pl < 3) r.alertas.push("P/L < 3: lucro possivelmente não recorrente");
      if (r.dy > 15) r.alertas.push("DY > 15%: provável dividendo extraordinário");
      if (!r.fin && r.divliq_pl > 2) r.alertas.push("Dív.líq/PL > 2");
      if (!r.fin && ok(r.lcorr) && r.lcorr < 1) r.alertas.push("liquidez corrente < 1");
      if (r.cresc5a < 0) r.alertas.push("receita caiu em 5 anos");
      if (ok(r.altman) && r.altman < 1.1) r.alertas.push("Altman Z'' < 1,1: zona de risco financeiro");
      if (ok(r.dle) && r.dle > 3.5) r.alertas.push("Dív.líq/EBITDA > 3,5");
      if (ok(r.fscore) && r.fscore <= 2) r.alertas.push("F-Score ≤ 2: fundamentos piorando");
      r.nota = Math.max(0, n - 5 * r.alertas.length);
    });
  }
  return d;
}
const linhaAcao = (r) => ({ papel: r.papel, setor: r.grupo, base: r.base, nota: r2(r.nota), cot: r.cot, pl: r2(r.pl), pvp: r2(r.pvp),
  dy: r2(r.dy), roe: r2(r.roe), roic: r2(r.roic), mliq: r2(r.mliq), divliq_pl: r2(r.divliq_pl), cresc5a: r2(r.cresc5a),
  liq_mi: r2(r.liq2m_mil / 1e3), mcap_bi: r2(r.mcap_bi), fscore: ok(r.fscore) ? `${r.fscore}/${r.fmax}` : null,
  altman: r2(r.altman), dle: r2(r.dle), presenca: ok(r.presenca) ? Math.round(r.presenca * 100) : null,
  // informativo (não entra na nota): selos do "estilo Sardinha" e preço-teto pelo método Bazin (proventos médios de 3 anos ÷ 6%)
  selos: { estatal: ESTATAIS.has(r.papel), lucro_5_anos: ok(r.anos_lucro) ? r.anos_lucro >= 4.99 : null, div_ebitda_menor_3: r.fin ? null : ok(r.dle) ? r.dle < 3 : null },
  teto_bazin: ok(r.dpa3) && r.dpa3 > 0 ? r2(r.dpa3 / 0.06) : null,
  margem_bazin: ok(r.dpa3) && r.dpa3 > 0 && r.cot > 0 ? r2((r.dpa3 / 0.06 / r.cot - 1) * 100) : null, sub: Object.fromEntries(Object.entries(r.sub).map(([k, v]) => [k, Math.round(v)])), alertas: r.alertas });

const acoesRaw = readCsv("acoes.csv");
const { d: acoes, excl } = prepAcoes(acoesRaw, 5e6); // liquidez mínima R$ 5 mi/dia para o top geral
notaAcoes(acoes);
const listaFin = acoes.filter((r) => r.fin && passaSardinha(r) && passaBazin(r) && passaRenda(r)).sort((a, b) => b.nota - a.nota).map(linhaAcao);
const listaAcoes = acoes.filter((r) => !r.fin && passaSardinha(r) && passaBazin(r) && passaRenda(r)).sort((a, b) => b.nota - a.nota).map(linhaAcao);
const topFin = listaFin.slice(0, 10), topAcoes = listaAcoes.slice(0, 10);

// SMALL CAPS: carteira SMLL (B3) se fornecida; senão, valor de mercado < R$ 10 bi
let smll = null;
if (smllFile && fs.existsSync(smllFile)) smll = new Set(fs.readFileSync(smllFile, "utf8").split(/\W+/).filter(Boolean).map((t) => t.toUpperCase()));
const { d: scBase } = prepAcoes(acoesRaw, 1e6);    // small caps: liquidez mínima R$ 1 mi/dia
const sc = scBase.filter((r) => smll ? smll.has(r.papel) : r.mcap_bi < 10);
notaAcoes(sc, true);
const listaSmall = sc.filter((r) => !r.fin && passaSardinha(r) && passaRenda(r)).sort((a, b) => b.nota - a.nota).map(linhaAcao);
const topSmall = listaSmall.slice(0, 10);

// BDRs (ações estrangeiras na B3, balanços da SEC): mesma nota das ações, comparadas entre si por setor; liquidez mínima R$ 1 mi/dia
const temBdrs = fs.existsSync(path.join(dir, "bdrs.csv"));
const { d: bdrs, excl: bdrExcl } = temBdrs ? prepAcoes(readCsv("bdrs.csv"), 1e6) : { d: [], excl: {} };
notaAcoes(bdrs);
const listaBdrs = bdrs.sort((a, b) => b.nota - a.nota).map((r) => ({ ...linhaAcao(r), ticker_us: r.ticker_us, nome: r.nome }));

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
fExcl["presença < 95% ou penny (critério B3/IFIX)"] = f.filter((r) => r.segmento && !filtroB3(r.papel)).length;
f = f.filter((r) => r.segmento && filtroB3(r.papel) && r.liq_mil >= 1000 && r.pvp >= 0.6 && r.pvp <= 1.3 && r.dy12 > 0 && r.dy12 <= 18 &&
  r.pl_mi >= 500 && (r.cotistas >= 5000 || !ok(r.cotistas)));
for (const r of f) {
  r.taxa = (ok(r.tx_gestao) ? r.tx_gestao : 0) + (ok(r.tx_adm) ? r.tx_adm : 0) || NaN;
  if (r.taxa > 3) r.taxa = NaN;
  r.consist = ok(r.dy12med) && r.dy12 > 0 ? -Math.abs(r.dy12med * 12 / r.dy12 - 1) : NaN; // média mensal coerente com o acumulado
  r.dy_c = Math.min(r.dy12, 14);
  r.lliq = Math.log(r.liq_mil); r.lpl = Math.log(r.pl_mi); r.lcot = ok(r.cotistas) ? Math.log(r.cotistas) : NaN;
  const c = cvm[r.papel] || {};
  r.vac = c.vacancia; r.inad = c.inadimplencia; r.conc = c.concentracao;
}
const fg = {};
f.forEach((r) => (fg[r.segmento] ||= []).push(r));
for (const g of Object.values(fg)) {
  const dy = pct(g, "dy_c"), pvp = pct(g, "pvp", false), lq = pct(g, "lliq"), vol = pct(g, "vol", false), pl = pct(g, "lpl"),
    at = pct(g, "ativos"), tx = pct(g, "taxa", false), ct = pct(g, "lcot"),
    vac = pct(g, "vac", false), inad = pct(g, "inad", false), conc = pct(g, "conc", false), mom = pct(g, "mom");
  g.forEach((r, i) => {
    const papel = PAPEL.has(r.segmento);
    // papel: DY 25 · P/VP 20 · liquidez 15 · taxa 15 · volatilidade 15 · patrimônio 10
    // tijolo: DY 20 · P/VP 15 · vacância 15 · inadimplência 10 · concentração 10 · liquidez 15 · taxa 10 · patrimônio 5 (informe trimestral CVM)
    const W = papel ? PESOS.fii_papel : PESOS.fii_tijolo;
    const s = { dy: dy[i], pvp: pvp[i], liq: lq[i], vol: vol[i], pl: pl[i], ativos: at[i], taxa: tx[i], cot: ct[i], vac: vac[i], inad: inad[i], conc: conc[i], momento: mom[i] };
    let n = 0, tw = 0; for (const k in W) if (W[k]) { n += W[k] * (s[k] ?? 50); tw += W[k]; }
    n = tw ? n / tw : 50;
    r.sub = s;
    r.alertas = [];
    if (r.dy12 > 15) r.alertas.push("DY 12m > 15%: checar recorrência");
    if (!papel && (ok(r.conc) ? r.conc > 0.5 : r.ativos <= 2)) r.alertas.push("um imóvel responde por mais da metade da receita");
    if (!papel && r.vac > 0.15) r.alertas.push("vacância > 15%");
    if (!papel && r.inad > 0.05) r.alertas.push("inadimplência > 5%");
    if (r.pvp < 0.7) r.alertas.push("desconto > 30%: investigar motivo");
    r.nota = Math.max(0, n - 5 * r.alertas.length);
  });
}
const linhaFii = (r) => ({ papel: r.papel, segmento: r.segmento, nota: r2(r.nota), cot: r.cot, pvp: r.pvp, dy12: r.dy12, liq_mi: r2(r.liq_mil / 1e3),
  pl_mi: r.pl_mi, ativos: PAPEL.has(r.segmento) ? null : r.ativos, vol: r.vol, taxa: r2(r.taxa), cotistas: r.cotistas, vacancia: ok(r.vac) && !PAPEL.has(r.segmento) ? r2(r.vac * 100) : null,
  inadimplencia: ok(r.inad) && !PAPEL.has(r.segmento) ? r2(r.inad * 100) : null, alertas: r.alertas });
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
  gerado_em: process.env.DATA_REF || new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), cotas_fundos: fj.data,
  // data-base dos preços e balanços (último pregão usado): no backtest é a pasta do mês; na atualização mensal, dados/status.json
  data_base: process.env.DATA_BASE || (/\d{4}-\d{2}-\d{2}$/.test(path.basename(path.resolve(dir))) ? path.basename(path.resolve(dir))
    : (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8")).motor_pit?.data_base ?? null; } catch { return null; } })()),
  cdi12: fj.cdi12, tesouro: fs.existsSync(path.join(dir, "tesouro.json")) ? JSON.parse(fs.readFileSync(path.join(dir, "tesouro.json"), "utf8")).titulos : null, acoes: { universo: acoes.length, excluidas: excl, top: topAcoes, financeiras: topFin, lista: listaAcoes, lista_fin: listaFin },
  small: { criterio: smll ? `carteira SMLL B3 (${smll.size} tickers)` : "valor de mercado < R$ 10 bi (proxy)", universo: sc.length, top: topSmall, lista: listaSmall },
  fiis: { universo: f.length, excluidos: fExcl, top: topFiis, lista: [...f].sort((a, b) => b.nota - a.nota).map(linhaFii), segmentos: fiisPorSeg }, fundos,
  ...(temBdrs ? { bdrs: { universo: bdrs.length, excluidas: bdrExcl, top: listaBdrs.slice(0, 10), lista: listaBdrs } } : {}),
  ...(COMPLETA ? { todas: {
    acoes: acoes.map((r) => ({ papel: r.papel, fin: r.fin, base: r.base, nota: r2(r.nota), alertas: r.alertas.length, sub: r.sub })),
    small: sc.filter((r) => !r.fin).map((r) => ({ papel: r.papel, base: r.base, nota: r2(r.nota), alertas: r.alertas.length, sub: r.sub })),
    fiis: f.map((r) => ({ papel: r.papel, segmento: r.segmento, papelOuFof: PAPEL.has(r.segmento), nota: r2(r.nota), alertas: r.alertas.length, sub: r.sub })),
  } } : {}),
}, null, COMPLETA ? 0 : 1));
console.log("acoes", acoes.length, "small", sc.length, "fiis", f.length);
console.log("TOP ações:", topAcoes.map((r) => `${r.papel} ${r.nota}`).join(", "));
console.log("TOP small:", topSmall.map((r) => `${r.papel} ${r.nota} (${r.mcap_bi}bi)`).join(", "));
console.log("TOP FIIs:", topFiis.map((r) => `${r.papel} ${r.nota}`).join(", "));
if (temBdrs) console.log("TOP BDRs:", listaBdrs.slice(0, 10).map((r) => `${r.papel} ${r.nota}`).join(", "), `(${bdrs.length} no universo)`);
