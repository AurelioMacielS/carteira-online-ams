// Monta docs/index.html (GitHub Pages) a partir do template e dos resultados do mês.
// uso: node motor/montar_pagina.mjs saida/resultado.json saida/etf.json historico/carteira_AAAA-MM.json
import fs from "node:fs";
const [resF, etfF, cartF] = process.argv.slice(2);
const ler = (f) => fs.readFileSync(f, "utf8");
const seguro = (s) => s.replace(/<\//g, "<\\/");
const R = JSON.parse(ler(resF));
const st = fs.existsSync("dados/status.json") ? JSON.parse(ler("dados/status.json")) : {};
const br = (iso) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split("-").reverse().join("/") : iso || "–");
const NOMES = { acoes: "ações", fiis: "FIIs", fundos: "fundos", smll: "SMLL", etf_liquidez: "liquidez ETFs", fii_cvm: "informe CVM dos FIIs" };
const falhas = Object.entries(st).filter(([, v]) => !v.ok).map(([k, v]) => `${NOMES[k] || k} (mantido de ${br(v.data)})`);
const notas = st.fiis?.fonte?.includes("plano B") ? " · FIIs: Fundamentus (plano B), cotistas e taxa pela CVM" : "";
const statusTxt = (falhas.length ? "Atenção: não atualizados nesta rodada: " + falhas.join(", ") : "todas as fontes atualizadas") + notas;

let t = ler("motor/template.html")
  .replace("__DATA__", seguro(ler(resF))).replace("__ETF__", seguro(ler(etfF))).replace("__CARTEIRA__", seguro(ler(cartF)))
  .replaceAll("{{DATA}}", br(R.gerado_em)).replaceAll("{{STATUS}}", statusTxt)
  .replaceAll("{{SMLL_DATA}}", st.smll?.carteira || br(st.smll?.data) || "–")
  .replaceAll("{{ETF_LIQ}}", st.etf_liquidez?.mes ? "média de " + st.etf_liquidez.mes : "base manual")
  .replaceAll("{{CDI}}", String(R.cdi12).replace(".", ",")).replaceAll("{{COTAS}}", br(R.cotas_fundos));
// GitHub Pages serve uma página completa: adiciona o esqueleto que o artifact acrescentava sozinho
t = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>
${t}</html>`;
fs.mkdirSync("docs", { recursive: true });
fs.writeFileSync("docs/index.html", t);
console.log("docs/index.html", t.length, "bytes ·", statusTxt);
