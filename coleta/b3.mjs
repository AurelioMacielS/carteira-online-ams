// Dados oficiais da B3:
//  - carteira do índice SMLL (API pública)
//  - COTAHIST dos últimos 3 meses: presença em pregão, volume médio, preço médio (filtros dos índices B3)
//  - fechamento do último mês (historico/precos/AAAA-MM.csv), base da rentabilidade da carteira
//  - liquidez dos ETFs (dados/etfs.csv)
// uso: node coleta/b3.mjs   (raiz do repositório; precisa do comando "unzip")
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const DADOS = "dados";
const statusPath = path.join(DADOS, "status.json");
const status = fs.existsSync(statusPath) ? JSON.parse(fs.readFileSync(statusPath, "utf8")) : {};
const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

async function tentar(nome, fn) {
  try { const info = await fn(); status[nome] = { ok: true, data: hoje, ...info }; console.log(`[ok] ${nome}`, info || ""); }
  catch (e) { const ant = status[nome]?.data || "desconhecida"; status[nome] = { ...status[nome], ok: false, data: ant, erro: String(e).slice(0, 200) };
    console.log(`[falhou] ${nome}: ${e} (mantido o dado de ${ant})`); }
}

// --- SMLL: carteira do dia
await tentar("smll", async () => {
  const q = Buffer.from(JSON.stringify({ language: "pt-br", pageNumber: 1, pageSize: 200, index: "SMLL", segment: "1" })).toString("base64");
  const r = await fetch(`https://sistemaswebb3-listados.b3.com.br/indexProxy/indexCall/GetPortfolioDay/${q}`);
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  const tk = (j.results || []).map((x) => x.cod.trim()).filter(Boolean);
  if (tk.length < 60) throw new Error(`carteira incompleta (${tk.length})`);
  fs.writeFileSync(path.join(DADOS, "smll.txt"), tk.join("\n") + "\n");
  return { ativos: tk.length, carteira: j.header?.date };
});

// --- COTAHIST mensal
async function cotahist(ano, mes) {
  const mm = String(mes).padStart(2, "0");
  const url = `https://bvmf.bmfbovespa.com.br/InstDados/SerHist/COTAHIST_M${mm}${ano}.ZIP`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cotahist-"));
  fs.writeFileSync(path.join(tmp, "c.zip"), Buffer.from(await r.arrayBuffer()));
  execFileSync("unzip", ["-o", "-q", path.join(tmp, "c.zip"), "-d", tmp]);
  const txt = fs.readdirSync(tmp).find((f) => /\.txt$/i.test(f));
  const linhas = fs.readFileSync(path.join(tmp, txt), "latin1").split(/\r?\n/);
  fs.rmSync(tmp, { recursive: true, force: true });
  // layout oficial B3: TIPREG 1-2, DATA 3-10, CODBDI 11-12, CODNEG 13-24, TPMERC 25-27, PREULT 109-121, QUATOT 153-170, VOLTOT 171-188
  const reg = [];
  for (const l of linhas) {
    if (!l.startsWith("01")) continue;
    const tpmerc = l.slice(24, 27);
    if (tpmerc !== "010") continue;                          // só mercado à vista (lote-padrão)
    reg.push({ data: l.slice(2, 10), cod: l.slice(12, 24).trim(), fech: Number(l.slice(108, 121)) / 100,
      qtd: Number(l.slice(152, 170)), vol: Number(l.slice(170, 188)) / 100 });
  }
  return reg;
}
const mesesAtras = (k) => { const d = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) + "T12:00:00Z"); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - k); return [d.getUTCFullYear(), d.getUTCMonth() + 1]; };

let ultimoMes = null;
await tentar("negociacao", async () => {
  const meses = [3, 2, 1].map(mesesAtras);                  // 3 meses fechados, do mais antigo ao mais recente
  const regs = [];
  for (const [a, m] of meses) regs.push(...(await cotahist(a, m)).map((r) => ({ ...r, mes: `${a}-${String(m).padStart(2, "0")}` })));
  const pregoes = new Set(regs.map((r) => r.data));
  const por = {};
  for (const r of regs) {
    const p = (por[r.cod] ||= { dias: new Set(), vol: 0, qtd: 0, fechMes: {} });
    p.dias.add(r.data); p.vol += r.vol; p.qtd += r.qtd;
    const f = p.fechMes[r.mes]; if (!f || r.data > f.data) p.fechMes[r.mes] = { data: r.data, fech: r.fech };
  }
  const out = ["ticker;presenca;vol_medio_mi;preco_medio;fech_ultimo"];
  const mesUlt = `${meses[2][0]}-${String(meses[2][1]).padStart(2, "0")}`;
  const fechamentos = ["ticker;fech"];
  for (const [cod, p] of Object.entries(por)) {
    const pm = p.qtd ? p.vol / p.qtd : 0;
    const ult = p.fechMes[mesUlt]?.fech ?? "";
    out.push([cod, (p.dias.size / pregoes.size).toFixed(3), (p.vol / pregoes.size / 1e6).toFixed(3), pm.toFixed(2), ult].join(";"));
    if (ult !== "") fechamentos.push(`${cod};${ult}`);
  }
  fs.writeFileSync(path.join(DADOS, "negociacao.csv"), out.join("\n") + "\n");
  fs.mkdirSync("historico/precos", { recursive: true });
  // acrescenta (não apaga) para que cotas de fundos gravadas por outro passo continuem no arquivo
  const arq = `historico/precos/${mesUlt}.csv`;
  const antigos = fs.existsSync(arq) ? fs.readFileSync(arq, "utf8").trim().split(/\r?\n/).slice(1).filter((l) => /^\d{2}\.\d{3}/.test(l)) : [];
  fs.writeFileSync(arq, [...fechamentos, ...antigos].join("\n") + "\n");
  ultimoMes = { por, pregoes: pregoes.size, mesUlt };
  return { periodo: `${meses[0][1]}/${meses[0][0]} a ${meses[2][1]}/${meses[2][0]}`, pregoes: pregoes.size, ativos: out.length - 1, mes_fechamento: mesUlt };
});

// --- ETFs: volume médio diário (3 meses) a partir do mesmo COTAHIST
await tentar("etf_liquidez", async () => {
  if (!ultimoMes) throw new Error("COTAHIST indisponível");
  const base = fs.readFileSync(path.join(DADOS, "etfs_base.csv"), "utf8").trim().split(/\r?\n/);
  const out = [base[0] + ";preco"];
  let n = 0;
  for (const l of base.slice(1)) {
    const v = l.replace(/&amp;/g, "&").split(";");
    const p = ultimoMes.por[v[0]];
    v[5] = "R$ " + (p ? (p.vol / ultimoMes.pregoes / 1e6).toFixed(2).replace(".", ",") : "0,00");
    if (p) n++;
    while (v.length < 8) v.push("");
    v[8] = p?.fechMes[ultimoMes.mesUlt]?.fech ?? "";
    out.push(v.join(";"));
  }
  fs.writeFileSync(path.join(DADOS, "etfs.csv"), out.join("\n") + "\n");
  return { meses: 3, etfs_com_negocios: n };
});

fs.writeFileSync(statusPath, JSON.stringify(status, null, 1));
