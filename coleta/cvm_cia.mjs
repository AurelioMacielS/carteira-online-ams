// Fundamentos oficiais das companhias abertas (CVM, dados abertos):
//  - DFP (demonstrações anuais): Piotroski F-Score, Altman Z'' (emergentes), Dívida líquida/EBITDA
//  - FCA (formulário cadastral): ticker -> CNPJ / código CVM (usado também nos alertas semanais)
// uso: node coleta/cvm_cia.mjs   (raiz do repositório; precisa do comando "unzip")
// Bancos e seguradoras usam outro plano de contas: ficam sem esses indicadores (não se aplicam).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const DADOS = "dados", statusPath = path.join(DADOS, "status.json");
const status = fs.existsSync(statusPath) ? JSON.parse(fs.readFileSync(statusPath, "utf8")) : {};
const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const CVM = "https://dados.cvm.gov.br/dados/CIA_ABERTA/DOC";

async function baixarZip(url, dir) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  const z = path.join(dir, path.basename(url));
  fs.writeFileSync(z, Buffer.from(await r.arrayBuffer()));
  execFileSync("unzip", ["-o", "-q", z, "-d", dir]);
}
function csv(f, filtro) {
  if (!fs.existsSync(f)) return [];
  const [h, ...rows] = fs.readFileSync(f, "latin1").trim().split(/\r?\n/);
  const c = h.split(";");
  const out = [];
  for (const l of rows) { const v = l.split(";"); const o = {}; c.forEach((k, i) => (o[k] = v[i])); if (!filtro || filtro(o)) out.push(o); }
  return out;
}

const CONTAS = new Set(["1", "1.01", "1.01.01", "1.01.02", "2.01", "2.01.04", "2.02", "2.02.01", "2.03", "2.03.04", "2.03.05",
  "3.01", "3.03", "3.05", "3.11", "6.01", "7.04.01"]);

try {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cvmcia-"));
  const anoAtual = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) + "T12:00:00Z").getUTCFullYear();
  // DFP mais recente disponível (a do ano anterior sai até março/abril)
  let ano = anoAtual - 1;
  try { await baixarZip(`${CVM}/DFP/DADOS/dfp_cia_aberta_${ano}.zip`, tmp); }
  catch { ano--; await baixarZip(`${CVM}/DFP/DADOS/dfp_cia_aberta_${ano}.zip`, tmp); }
  const tmpAnt = fs.mkdtempSync(path.join(os.tmpdir(), "cvmcia-ant-"));
  try { await baixarZip(`${CVM}/DFP/DADOS/dfp_cia_aberta_${ano - 1}.zip`, tmpAnt); } catch { /* sem ações em circulação do ano anterior */ }
  let fcaAno = anoAtual;
  try { await baixarZip(`${CVM}/FCA/DADOS/fca_cia_aberta_${fcaAno}.zip`, tmp); }
  catch { fcaAno--; await baixarZip(`${CVM}/FCA/DADOS/fca_cia_aberta_${fcaAno}.zip`, tmp); }

  // valores por empresa: v[cnpj][ULT|PEN][conta]; consolidado tem prioridade sobre individual
  const v = {}, nomes = {}, cvmCod = {};
  for (const tipo of ["ind", "con"]) {
    for (const dem of ["BPA", "BPP", "DRE", "DFC_MI", "DVA"]) {
      const rows = csv(path.join(tmp, `dfp_cia_aberta_${dem}_${tipo}_${ano}.csv`), (o) => CONTAS.has(o.CD_CONTA));
      const versao = {};
      for (const o of rows) versao[o.CNPJ_CIA] = Math.max(versao[o.CNPJ_CIA] || 0, Number(o.VERSAO));
      for (const o of rows) {
        if (Number(o.VERSAO) !== versao[o.CNPJ_CIA]) continue;
        const per = o.ORDEM_EXERC.startsWith("ÚLT") || o.ORDEM_EXERC.startsWith("ÚLT") ? "ULT" : "PEN";
        ((v[o.CNPJ_CIA] ||= { ULT: {}, PEN: {} })[per][o.CD_CONTA] = Number(o.VL_CONTA));
        nomes[o.CNPJ_CIA] = o.DENOM_CIA; cvmCod[o.CNPJ_CIA] = o.CD_CVM;
      }
    }
  }
  const acoesEmCirc = (dir, a) => Object.fromEntries(csv(path.join(dir, `dfp_cia_aberta_composicao_capital_${a}.csv`))
    .map((o) => [o.CNPJ_CIA, Number(o.QT_ACAO_TOTAL_CAP_INTEGR) - Number(o.QT_ACAO_TOTAL_TESOURO || 0)]));
  const qtd = acoesEmCirc(tmp, ano), qtdAnt = acoesEmCirc(tmpAnt, ano - 1);

  // ticker -> CNPJ (valores mobiliários negociados em bolsa e ainda ativos)
  const vm = csv(path.join(tmp, `fca_cia_aberta_valor_mobiliario_${fcaAno}.csv`),
    (o) => o.Codigo_Negociacao && o.Mercado === "Bolsa" && !o.Data_Fim_Negociacao);
  const empresas = ["ticker;cnpj;codigo_cvm;nome"], tickersPorCnpj = {};
  for (const o of vm) {
    const t = o.Codigo_Negociacao.trim().toUpperCase();
    (tickersPorCnpj[o.CNPJ_Companhia] ||= new Set()).add(t);
  }
  for (const [cnpj, ts] of Object.entries(tickersPorCnpj))
    for (const t of ts) empresas.push([t, cnpj, cvmCod[cnpj] || "", (nomes[cnpj] || vm.find((o) => o.CNPJ_Companhia === cnpj)?.Nome_Empresarial || "").replace(/;/g, ",")].join(";"));
  fs.writeFileSync(path.join(DADOS, "empresas.csv"), empresas.join("\n") + "\n");

  const div = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b !== 0 ? a / b : NaN);
  const out = ["ticker;cnpj;exercicio;fscore;fscore_max;altman_z;divliq_ebitda;roa"];
  let n = 0;
  for (const [cnpj, { ULT: u, PEN: p }] of Object.entries(v)) {
    if (!u["1"] || !u["3.01"] || u["3.05"] === undefined) continue;        // sem DRE/BP padrão (bancos, seguradoras)
    const at = u["1"], atP = p["1"];
    const roa = div(u["3.11"], at), roaP = div(p["3.11"], atP), cfo = div(u["6.01"], at);
    const alav = div(u["2.02.01"] ?? 0, at), alavP = div(p["2.02.01"] ?? 0, atP);
    const lc = div(u["1.01"], u["2.01"]), lcP = div(p["1.01"], p["2.01"]);
    const mb = div(u["3.03"], u["3.01"]), mbP = div(p["3.03"], p["3.01"]);
    const giro = div(u["3.01"], at), giroP = div(p["3.01"], atP);
    // Piotroski (2000): 9 testes binários
    const testes = [roa > 0, cfo > 0, roa > roaP, cfo > roa, alav <= alavP, lc > lcP,
      qtd[cnpj] && qtdAnt[cnpj] ? qtd[cnpj] <= qtdAnt[cnpj] : null, mb > mbP, giro > giroP];
    const validos = testes.filter((t) => t !== null && t !== undefined);
    const fscore = validos.filter(Boolean).length;
    // Altman Z'' (mercados emergentes): 3,25 + 6,56·X1 + 3,26·X2 + 6,72·X3 + 1,05·X4
    const passivo = (u["2.01"] || 0) + (u["2.02"] || 0);
    const z = 3.25 + 6.56 * div(u["1.01"] - u["2.01"], at) + 3.26 * div((u["2.03.04"] || 0) + (u["2.03.05"] || 0), at)
      + 6.72 * div(u["3.05"], at) + 1.05 * div(u["2.03"], passivo);
    // Dívida líquida / EBITDA (EBITDA = EBIT + depreciação e amortização da DVA)
    const dl = (u["2.01.04"] || 0) + (u["2.02.01"] || 0) - (u["1.01.01"] || 0) - (u["1.01.02"] || 0);
    const ebitda = u["3.05"] + Math.abs(u["7.04.01"] || 0);
    const dle = ebitda > 0 ? dl / ebitda : NaN;
    for (const t of tickersPorCnpj[cnpj] || []) {
      out.push([t, cnpj, ano, fscore, validos.length, Number.isFinite(z) ? z.toFixed(2) : "", Number.isFinite(dle) ? dle.toFixed(2) : "",
        Number.isFinite(roa) ? (roa * 100).toFixed(2) : ""].join(";"));
      n++;
    }
  }
  fs.writeFileSync(path.join(DADOS, "fundamentos.csv"), out.join("\n") + "\n");
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(tmpAnt, { recursive: true, force: true });
  status.cvm_cia = { ok: true, data: hoje, exercicio: ano, tickers: n };
  console.log("[ok] cvm_cia", status.cvm_cia);
} catch (e) {
  status.cvm_cia = { ...status.cvm_cia, ok: false, data: status.cvm_cia?.data || "desconhecida", erro: String(e).slice(0, 200) };
  console.log("[falhou] cvm_cia", String(e));
}
fs.writeFileSync(statusPath, JSON.stringify(status, null, 1));
