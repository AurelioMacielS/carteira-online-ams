// Texto do aviso mensal (issue no GitHub, que chega por e-mail): trocas da carteira, fontes com problema e rentabilidade.
// uso: node motor/resumo_issue.mjs historico/carteira_AAAA-MM.json URL_DA_PAGINA
import fs from "node:fs";
const [cartF, url] = process.argv.slice(2);
const C = JSON.parse(fs.readFileSync(cartF, "utf8"));
const st = JSON.parse(fs.readFileSync("dados/status.json", "utf8"));
const D = fs.existsSync("historico/desempenho.json") ? JSON.parse(fs.readFileSync("historico/desempenho.json", "utf8")) : { meses: [] };
const mes = cartF.match(/(\d{4}-\d{2})/)[1];
const pct = (x) => (x == null ? "–" : (x >= 0 ? "+" : "") + (x * 100).toFixed(2).replace(".", ",") + "%");

const falhas = Object.entries(st).filter(([, v]) => !v.ok);
const L = [`Revisão mensal da carteira modelo · ${mes}`, "", C.revisao_completa === false
  ? "Mês de acompanhamento: a revisão completa é trimestral (jan, abr, jul, out). Só saem ativos com 2+ alertas ou que deixaram de ser negociados." : "**Revisão completa (trimestral).**",
  "", `Painel: ${url}`, ""];
if (C.mudancas.length) {
  L.push(`## Trocas (${C.mudancas.length})`, "", "| Segmento | Movimento | Ativo | Motivo |", "|---|---|---|---|");
  for (const m of C.mudancas) L.push(`| ${m.segmento} | ${m.tipo} | ${m.ativo} | ${m.motivo} |`);
} else L.push("## Trocas", "", "Nenhuma: todos os ativos continuam dentro das regras.");
L.push("", "## Carteira", "");
for (const s of Object.values(C.segmentos)) L.push(`- **${s.nome}** (${s.peso}%): ${s.ativos.map((a) => a.nome.length > 30 ? a.nome.slice(0, 30) + "…" : a.nome).join(", ")}`);
const ult = D.meses?.at(-1);
if (ult) {
  L.push("", `## Rentabilidade de ${ult.mes}`, "", "| Carteira | Ibovespa (BOVA11) | IFIX (XFIX11) | CDI |", "|---|---|---|---|",
    `| ${pct(ult.carteira)} | ${pct(ult.ibov_bova11)} | ${pct(ult.ifix_xfix11)} | ${pct(ult.cdi)} |`,
    "", `Acumulado desde o início: carteira ${pct(D.acumulado.carteira)} · Ibovespa ${pct(D.acumulado.ibov_bova11)} · IFIX ${pct(D.acumulado.ifix_xfix11)} · CDI ${pct(D.acumulado.cdi)}`);
}
if (falhas.length) {
  L.push("", "## ⚠️ Fontes não atualizadas nesta rodada", "");
  for (const [k, v] of falhas) L.push(`- ${k}: mantido o dado de ${v.data} (${(v.erro || "").slice(0, 120)})`);
}
L.push("", "---", "Triagem mecânica por números públicos, para estudo. Não é recomendação de investimento.");
fs.mkdirSync("saida", { recursive: true });
fs.writeFileSync("saida/issue.md", L.join("\n") + "\n");
const titulo = `Carteira ${mes}: ${C.mudancas.filter((m) => m.tipo === "entra").length} entrada(s), ${C.mudancas.filter((m) => m.tipo === "sai").length} saída(s)` + (falhas.length ? " ⚠️ fontes com falha" : "");
fs.writeFileSync("saida/issue_title.txt", titulo);
console.log(titulo);
