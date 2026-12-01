// Baixa (com cache) as bases oficiais usadas pelo motor ponto-no-tempo e pelo backtest.
// uso: node backtest/baixar.mjs [AAAA-MM inicial do backtest, padrão 2025-01]
// Guarda tudo em cache/ (fora do git). Arquivos já baixados não são baixados de novo,
// exceto os do ano corrente (que a CVM/B3 atualizam) quando têm mais de 20 horas.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const CACHE = "cache";
const inicio = process.argv[2] || "2025-01";
const anoIni = Number(inicio.slice(0, 4));
const hojeBR = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) + "T12:00:00Z");   // data de Brasília
const anoAtual = hojeBR.getUTCFullYear();
const mesAtual = hojeBR.getUTCMonth() + 1;

async function baixar(url, destinoZip, { atual = false } = {}) {
  const pasta = path.join(CACHE, path.basename(destinoZip, ".zip"));
  const marca = path.join(pasta, ".ok");
  if (fs.existsSync(marca) && !(atual && Date.now() - fs.statSync(marca).mtimeMs > 20 * 3600e3)) return pasta;
  for (let t = 1; t <= 3; t++) {
    try {
      const r = await fetch(url);
      if (r.status === 404) { console.log("  não existe:", url); return null; }
      if (!r.ok) throw new Error("HTTP " + r.status);
      fs.mkdirSync(pasta, { recursive: true });
      const z = path.join(CACHE, path.basename(destinoZip));
      fs.writeFileSync(z, Buffer.from(await r.arrayBuffer()));
      execFileSync("unzip", ["-o", "-q", z, "-d", pasta]);
      fs.rmSync(z);
      fs.writeFileSync(marca, new Date().toISOString());
      console.log("  ok:", path.basename(destinoZip));
      return pasta;
    } catch (e) { console.log(`  tentativa ${t} falhou (${url}): ${e}`); await new Promise((r) => setTimeout(r, 3000 * t)); }
  }
  throw new Error("falha ao baixar " + url);
}

fs.mkdirSync(CACHE, { recursive: true });
const CVM = "https://dados.cvm.gov.br/dados";
const B3 = "https://bvmf.bmfbovespa.com.br/InstDados/SerHist";
const tarefas = [];
// preços: ano anterior ao início (liquidez/volatilidade de 12 meses) até hoje
for (let a = anoIni - 1; a <= anoAtual; a++) tarefas.push([`${B3}/COTAHIST_A${a}.ZIP`, `cotahist_${a}.zip`, a === anoAtual]);
// demonstrações: DFP de 6 anos antes (crescimento de 5 anos) e ITR desde o ano anterior ao início
for (let a = anoIni - 6; a < anoAtual; a++) tarefas.push([`${CVM}/CIA_ABERTA/DOC/DFP/DADOS/dfp_cia_aberta_${a}.zip`, `dfp_${a}.zip`, a === anoAtual - 1]);
for (let a = anoIni - 1; a <= anoAtual; a++) tarefas.push([`${CVM}/CIA_ABERTA/DOC/ITR/DADOS/itr_cia_aberta_${a}.zip`, `itr_${a}.zip`, a === anoAtual]);
// cadastro (FCA) de todos os anos: liga tickers antigos (empresas que saíram da bolsa) ao CNPJ
for (let a = Math.max(2010, anoIni - 1); a <= anoAtual; a++) tarefas.push([`${CVM}/CIA_ABERTA/DOC/FCA/DADOS/fca_cia_aberta_${a}.zip`, `fca_${a}.zip`, a === anoAtual]);
// Formulário de Referência (capital social): quantidade de ações antes de 2020 e eventos societários (desdobramentos, grupamentos, bonificações)
for (let a = Math.max(2010, anoIni - 6); a <= anoAtual; a++) tarefas.push([`${CVM}/CIA_ABERTA/DOC/FRE/DADOS/fre_cia_aberta_${a}.zip`, `fre_${a}.zip`, a === anoAtual]);
// FIIs: informes mensal e trimestral
for (let a = anoIni - 1; a <= anoAtual; a++) {
  tarefas.push([`${CVM}/FII/DOC/INF_MENSAL/DADOS/inf_mensal_fii_${a}.zip`, `fii_mensal_${a}.zip`, a === anoAtual]);
  tarefas.push([`${CVM}/FII/DOC/INF_TRIMESTRAL/DADOS/inf_trimestral_fii_${a}.zip`, `fii_trim_${a}.zip`, a === anoAtual]);
}
// fundos: cadastro e cotas diárias (12 meses antes do início até o mês passado)
tarefas.push([`${CVM}/FI/CAD/DADOS/registro_fundo_classe.zip`, `fi_cad.zip`, true]);
// até 2020 a CVM guarda as cotas diárias em arquivos anuais (pasta HIST); os mensais só existem de 2021 em diante
for (let a = anoIni - 1; a <= Math.min(2020, anoAtual); a++) tarefas.push([`${CVM}/FI/DOC/INF_DIARIO/DADOS/HIST/inf_diario_fi_${a}.zip`, `fi_hist_${a}.zip`, false]);
// a métrica de 12 meses da 1ª formação (fim do mês anterior ao início) precisa de 13 meses antes do início
for (let k = 13, a, m; ; k--) {
  const d = new Date(Date.UTC(anoIni, Number(inicio.slice(5)) - 1 - k, 1));
  a = d.getUTCFullYear(); m = d.getUTCMonth() + 1;
  if (a > anoAtual || (a === anoAtual && m >= mesAtual)) break;
  const mm = String(m).padStart(2, "0");
  tarefas.push([`${CVM}/FI/DOC/INF_DIARIO/DADOS/inf_diario_fi_${a}${mm}.zip`, `fi_diario_${a}${mm}.zip`, a === anoAtual && m >= mesAtual - 2]);
}
// o mês corrente ainda não fechou; o mês anterior pode estar só no arquivo mensal do COTAHIST
for (let k = 1; k <= 2; k++) {
  const d = new Date(Date.UTC(anoAtual, mesAtual - 1 - k, 1));
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  tarefas.push([`${B3}/COTAHIST_M${mm}${d.getUTCFullYear()}.ZIP`, `cotahist_m${d.getUTCFullYear()}${mm}.zip`, true]);
}

let falhas = 0;
// cadastro antigo de fundos (inclui os encerrados antes da Resolução CVM 175): CSV direto, sem zip
if (anoIni < 2024) try {
  const pasta = path.join(CACHE, "fi_cad_antigo"), marca = path.join(pasta, ".ok");
  if (!fs.existsSync(marca) || Date.now() - fs.statSync(marca).mtimeMs > 30 * 864e5) {
    const r = await fetch(`${CVM}/FI/CAD/DADOS/cad_fi.csv`); if (!r.ok) throw new Error("HTTP " + r.status);
    fs.mkdirSync(pasta, { recursive: true });
    fs.writeFileSync(path.join(pasta, "cad_fi.csv"), Buffer.from(await r.arrayBuffer()));
    fs.writeFileSync(marca, new Date().toISOString());
    console.log("  ok: cad_fi.csv");
  }
} catch (e) { falhas++; console.log("FALHA: cadastro antigo de fundos", String(e)); }
try { const { baixarTesouro } = await import("../motor/tesouro.mjs"); await baixarTesouro(CACHE); console.log("  ok: Tesouro Direto (preços e taxas)"); }
catch (e) { falhas++; console.log("FALHA: Tesouro", String(e)); }
for (const [url, nome, atual] of tarefas) {
  try { await baixar(url, nome, { atual }); } catch (e) { falhas++; console.log("FALHA:", String(e)); }
}
console.log(`${tarefas.length} arquivos verificados, ${falhas} falha(s)`);
if (falhas) process.exitCode = 1;
