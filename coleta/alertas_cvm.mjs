// Alerta semanal: fatos relevantes e avisos de recuperação judicial publicados na CVM pelas empresas da carteira.
// uso: node coleta/alertas_cvm.mjs URL_DA_PAGINA   -> grava saida/alerta.md e saida/alerta_title.txt se houver algo
// Fonte: CVM dados abertos, IPE (documentos eventuais das companhias abertas). FIIs e fundos não publicam nesse conjunto.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const url = process.argv[2] || "";
const DIAS = 8;
const ult = fs.readdirSync("historico").filter((f) => /^carteira_\d{4}-\d{2}\.json$/.test(f)).sort().at(-1);
const C = JSON.parse(fs.readFileSync(path.join("historico", ult), "utf8"));
const tickers = new Set(["acoes", "bancos", "small"].flatMap((k) => C.segmentos[k]?.ativos.map((a) => a.id) || []));
const cnpjDe = {};
for (const l of fs.readFileSync("dados/empresas.csv", "utf8").trim().split(/\r?\n/).slice(1)) { const [t, cnpj] = l.split(";"); if (tickers.has(t)) cnpjDe[cnpj] = t; }

const ano = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) + "T12:00:00Z").getUTCFullYear();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ipe-"));
const r = await fetch(`https://dados.cvm.gov.br/dados/CIA_ABERTA/DOC/IPE/DADOS/ipe_cia_aberta_${ano}.zip`);
if (!r.ok) { console.log("IPE indisponível: HTTP", r.status); process.exit(0); }
fs.writeFileSync(path.join(tmp, "i.zip"), Buffer.from(await r.arrayBuffer()));
execFileSync("unzip", ["-o", "-q", path.join(tmp, "i.zip"), "-d", tmp]);
const [h, ...rows] = fs.readFileSync(path.join(tmp, `ipe_cia_aberta_${ano}.csv`), "latin1").trim().split(/\r?\n/);
const c = h.split(";");
const desde = new Date(Date.now() - DIAS * 864e5).toISOString().slice(0, 10);
const RELEVANTE = /Fato Relevante|Recupera[çc][ãa]o Judicial|Fal[êe]ncia/i;
const achados = [];
for (const l of rows) {
  const v = l.split(";"), o = Object.fromEntries(c.map((k, i) => [k, v[i]]));
  if (!cnpjDe[o.CNPJ_Companhia] || o.Data_Entrega < desde) continue;
  if (!RELEVANTE.test(`${o.Categoria} ${o.Assunto}`)) continue;
  achados.push({ ticker: cnpjDe[o.CNPJ_Companhia], data: o.Data_Entrega, cat: o.Categoria, assunto: o.Assunto || o.Tipo || "", link: o.Link_Download });
}
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync("saida", { recursive: true });
for (const f of ["saida/alerta.md", "saida/alerta_title.txt"]) if (fs.existsSync(f)) fs.rmSync(f);
if (!achados.length) { console.log(`nenhum fato relevante desde ${desde} para ${tickers.size} ações da carteira`); process.exit(0); }
achados.sort((a, b) => b.data.localeCompare(a.data));
const md = [`Documentos publicados na CVM desde ${desde.split("-").reverse().join("/")} por empresas da carteira modelo.`, "", `Painel: ${url}`, "",
  "| Data | Ativo | Tipo | Assunto | Documento |", "|---|---|---|---|---|",
  ...achados.map((a) => `| ${a.data.split("-").reverse().join("/")} | ${a.ticker} | ${a.cat} | ${a.assunto.replace(/\|/g, "/")} | [abrir](${a.link}) |`),
  "", "Aviso automático para acompanhamento. Leia o documento antes de tirar conclusões; não é recomendação de investimento."];
fs.writeFileSync("saida/alerta.md", md.join("\n") + "\n");
fs.writeFileSync("saida/alerta_title.txt", `Alerta CVM: ${achados.length} documento(s) de ${[...new Set(achados.map((a) => a.ticker))].join(", ")}`);
console.log(fs.readFileSync("saida/alerta_title.txt", "utf8"));
