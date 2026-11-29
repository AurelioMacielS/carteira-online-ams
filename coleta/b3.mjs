// Dados oficiais da B3: carteira do índice SMLL e liquidez dos ETFs (arquivo COTAHIST do mês anterior).
// uso: node coleta/b3.mjs   (roda na raiz do repositório; precisa do comando "unzip")
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const DADOS = "dados";
const statusPath = path.join(DADOS, "status.json");
const status = fs.existsSync(statusPath) ? JSON.parse(fs.readFileSync(statusPath, "utf8")) : {};
const hoje = new Date().toISOString().slice(0, 10);

async function tentar(nome, fn) {
  try { const info = await fn(); status[nome] = { ok: true, data: hoje, ...info }; console.log(`[ok] ${nome}`, info || ""); }
  catch (e) { const ant = status[nome]?.data || "desconhecida"; status[nome] = { ...status[nome], ok: false, data: ant, erro: String(e).slice(0, 200) };
    console.log(`[falhou] ${nome}: ${e} (mantido o dado de ${ant})`); }
}

// --- SMLL: carteira do dia, API pública da B3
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

// --- ETFs: volume financeiro médio diário no mês anterior (COTAHIST mensal da B3)
await tentar("etf_liquidez", async () => {
  const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0"), aaaa = d.getUTCFullYear();
  const url = `https://bvmf.bmfbovespa.com.br/InstDados/SerHist/COTAHIST_M${mm}${aaaa}.ZIP`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cotahist-"));
  const zip = path.join(tmp, "c.zip");
  fs.writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
  execFileSync("unzip", ["-o", "-q", zip, "-d", tmp]);
  const txt = fs.readdirSync(tmp).find((f) => /\.txt$/i.test(f));
  const linhas = fs.readFileSync(path.join(tmp, txt), "latin1").split(/\r?\n/);
  // layout oficial: TIPREG 1-2, DATA 3-10, CODNEG 13-24, VOLTOT 171-188 (2 casas decimais)
  const vol = {}, dias = new Set();
  for (const l of linhas) {
    if (!l.startsWith("01")) continue;
    dias.add(l.slice(2, 10));
    const cod = l.slice(12, 24).trim();
    vol[cod] = (vol[cod] || 0) + Number(l.slice(170, 188)) / 100;
  }
  const base = fs.readFileSync(path.join(DADOS, "etfs_base.csv"), "utf8").trim().split(/\r?\n/);
  const out = [base[0]];
  let n = 0;
  for (const l of base.slice(1)) {
    const v = l.replace(/&amp;/g, "&").split(";");
    if (vol[v[0]] !== undefined) { v[5] = "R$ " + (vol[v[0]] / dias.size / 1e6).toFixed(2).replace(".", ","); n++; }
    else v[5] = "R$ 0,00";                                   // sem negócios no mês
    out.push(v.join(";"));
  }
  fs.writeFileSync(path.join(DADOS, "etfs.csv"), out.join("\n") + "\n");
  fs.rmSync(tmp, { recursive: true, force: true });
  return { mes: `${mm}/${aaaa}`, pregoes: dias.size, etfs_com_negocios: n };
});

fs.writeFileSync(statusPath, JSON.stringify(status, null, 1));
