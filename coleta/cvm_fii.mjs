// Informe mensal dos FIIs na CVM (dados abertos): cotistas, taxa de administração em 12 meses e composição.
// uso: node coleta/cvm_fii.mjs   (raiz do repositório; precisa do comando "unzip")
// Ticker vem do ISIN (BRxxxxCTFnnn -> xxxx11).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const DADOS = "dados", statusPath = path.join(DADOS, "status.json");
const status = fs.existsSync(statusPath) ? JSON.parse(fs.readFileSync(statusPath, "utf8")) : {};
const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

async function baixar(ano, tmp) {
  const r = await fetch(`https://dados.cvm.gov.br/dados/FII/DOC/INF_MENSAL/DADOS/inf_mensal_fii_${ano}.zip`);
  if (!r.ok) throw new Error(`HTTP ${r.status} (${ano})`);
  const z = path.join(tmp, `${ano}.zip`);
  fs.writeFileSync(z, Buffer.from(await r.arrayBuffer()));
  execFileSync("unzip", ["-o", "-q", z, "-d", tmp]);
}
function csv(f) {
  if (!fs.existsSync(f)) return [];
  const [h, ...rows] = fs.readFileSync(f, "latin1").trim().split(/\r?\n/);
  const c = h.split(";");
  return rows.map((l) => Object.fromEntries(l.split(";").map((v, i) => [c[i], v])));
}

try {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cvmfii-"));
  const ano = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) + "T12:00:00Z").getUTCFullYear();
  await baixar(ano, tmp);
  try { await baixar(ano - 1, tmp); } catch { /* ano anterior é opcional */ }
  const geral = [ano - 1, ano].flatMap((a) => csv(path.join(tmp, `inf_mensal_fii_geral_${a}.csv`)));
  // o mesmo fundo/mês pode vir em várias versões (reapresentações): fica a de maior Versao
  const ultVersao = (rows) => Object.values(rows.reduce((m, r) => { const k = r.CNPJ_Fundo_Classe + "|" + r.Data_Referencia;
    if (!m[k] || Number(r.Versao) > Number(m[k].Versao)) m[k] = r; return m; }, {}));
  const comp = ultVersao([ano - 1, ano].flatMap((a) => csv(path.join(tmp, `inf_mensal_fii_complemento_${a}.csv`))));
  const atv = ultVersao([ano - 1, ano].flatMap((a) => csv(path.join(tmp, `inf_mensal_fii_ativo_passivo_${a}.csv`))));

  // CNPJ -> ticker (último ISIN informado)
  const tk = {};
  for (const g of geral) { const m = /^BR([A-Z]{4})CTF/.exec(g.Codigo_ISIN || ""); if (m) tk[g.CNPJ_Fundo_Classe] = m[1] + "11"; }
  const datas = [...new Set(comp.map((r) => r.Data_Referencia))].sort();
  const ult = datas.at(-1), janela = new Set(datas.slice(-12));
  const n = (v) => (v === undefined || v === "" ? 0 : Number(v));
  const porFundo = {};
  for (const r of comp) {
    const t = tk[r.CNPJ_Fundo_Classe]; if (!t) continue;
    const f = (porFundo[t] ||= { txMes: {} });   // por mês: um ticker pode ter 2 CNPJs (migração para a CVM 175)
    if (janela.has(r.Data_Referencia)) f.txMes[r.Data_Referencia] = n(r.Percentual_Despesas_Taxa_Administracao);
    if (r.Data_Referencia === ult || !f.cot) f.cot = n(r.Total_Numero_Cotistas);
    if (r.Data_Referencia === ult) f.dyMes = n(r.Percentual_Dividend_Yield_Mes);   // usado na rentabilidade da carteira
  }
  for (const f of Object.values(porFundo)) { const v = Object.values(f.txMes); f.meses = v.length; f.tx = v.reduce((a, b) => a + b, 0); }
  for (const r of atv) {
    const t = tk[r.CNPJ_Fundo_Classe]; if (!t || r.Data_Referencia !== ult || !porFundo[t]) continue;
    const tot = n(r.Total_Investido); if (!tot) continue;
    // Direitos_Bens_Imoveis já é o subtotal de terrenos e imóveis
    const imov = ["Direitos_Bens_Imoveis", "Acoes_Sociedades_Atividades_FII", "Cotas_Sociedades_Atividades_FII"].reduce((s, k) => s + n(r[k]), 0);
    const rec = ["CRI", "CRI_CRA", "LCI", "LCI_LCA", "Letras_Hipotecarias", "LIG"].reduce((s, k) => s + n(r[k]), 0);
    Object.assign(porFundo[t], { imov: imov / tot, rec: rec / tot, fii: n(r.FII) / tot });
  }
  // informe TRIMESTRAL: vacância, inadimplência e concentração por imóvel (ponderadas pela receita de cada imóvel)
  let refTri = null;
  try {
    for (const a of [ano - 1, ano]) {
      const r = await fetch(`https://dados.cvm.gov.br/dados/FII/DOC/INF_TRIMESTRAL/DADOS/inf_trimestral_fii_${a}.zip`);
      if (!r.ok) continue;
      const z = path.join(tmp, `tri${a}.zip`);
      fs.writeFileSync(z, Buffer.from(await r.arrayBuffer()));
      execFileSync("unzip", ["-o", "-q", z, "-d", tmp]);
    }
    const imv = [ano - 1, ano].flatMap((a) => csv(path.join(tmp, `inf_trimestral_fii_imovel_${a}.csv`)));
    const ultPorFundo = {};    // última data e versão de cada fundo
    for (const r of imv) { const u = ultPorFundo[r.CNPJ_Fundo_Classe];
      if (!u || r.Data_Referencia > u.d || (r.Data_Referencia === u.d && Number(r.Versao) > u.v)) ultPorFundo[r.CNPJ_Fundo_Classe] = { d: r.Data_Referencia, v: Number(r.Versao) }; }
    const agg = {};
    for (const r of imv) {
      const u = ultPorFundo[r.CNPJ_Fundo_Classe]; if (r.Data_Referencia !== u.d || Number(r.Versao) !== u.v) continue;
      if (!/renda/i.test(r.Classe || "")) continue;            // só imóveis para renda
      const t = tk[r.CNPJ_Fundo_Classe]; if (!t) continue;
      // fundos informam em fração (0,01) ou em percentual (1 = 1%): imóvel com receita não tem 100% de vacância, então >= 1 vira percentual
      const fr = (x) => { const v = n(x); return v >= 1 ? v / 100 : v; };
      const w = n(r.Percentual_Receitas_FII);
      const a = (agg[t] ||= { w: 0, vac: 0, inad: 0, max: 0, n: 0, sv: 0, si: 0, d: u.d });
      a.w += w; a.vac += w * fr(r.Percentual_Vacancia); a.inad += w * fr(r.Percentual_Inadimplencia); a.max = Math.max(a.max, w); a.n++;
      a.sv += fr(r.Percentual_Vacancia); a.si += fr(r.Percentual_Inadimplencia);   // média simples, se a receita por imóvel vier em branco
    }
    for (const [t, a] of Object.entries(agg)) {
      if (!porFundo[t] || !a.n) continue;
      const pond = a.w > 0;
      Object.assign(porFundo[t], { vac: pond ? a.vac / a.w : a.sv / a.n, inad: pond ? a.inad / a.w : a.si / a.n,
        conc: pond ? a.max / a.w : 1 / a.n, nImov: a.n, refTri: a.d });
      if (!refTri || a.d > refTri) refTri = a.d;
    }
  } catch (e) { console.log("  aviso: informe trimestral indisponível:", String(e).slice(0, 120)); }

  const linhas = ["ticker;cotistas;tx_adm_12m;meses;pct_imoveis;pct_recebiveis;pct_fii;dy_mes;vacancia;inadimplencia;concentracao;n_imoveis_cvm"];
  for (const [t, f] of Object.entries(porFundo)) {
    const tx12 = f.meses ? (f.tx / f.meses) * 12 * 100 : NaN;  // % a.a. (média mensal × 12)
    const p = (x) => (x === undefined || !Number.isFinite(x) ? "" : x.toFixed(3));
    linhas.push([t, f.cot || "", Number.isFinite(tx12) ? tx12.toFixed(3) : "", f.meses, p(f.imov), p(f.rec), p(f.fii),
      p(f.dyMes), p(f.vac), p(f.inad), p(f.conc), f.nImov ?? ""].join(";"));
  }
  fs.writeFileSync(path.join(DADOS, "fii_cvm.csv"), linhas.join("\n") + "\n");
  fs.rmSync(tmp, { recursive: true, force: true });
  status.fii_cvm = { ok: true, data: hoje, referencia: ult, trimestral: refTri, fundos: linhas.length - 1 };
  console.log("[ok] fii_cvm", status.fii_cvm);
} catch (e) {
  status.fii_cvm = { ...status.fii_cvm, ok: false, data: status.fii_cvm?.data || "desconhecida", erro: String(e).slice(0, 200) };
  console.log("[falhou] fii_cvm", String(e));
}
fs.writeFileSync(statusPath, JSON.stringify(status, null, 1));
