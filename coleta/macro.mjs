// Contexto macroeconômico (só informativo; não entra na nota): Banco Central (SGS e Boletim Focus).
// uso: node coleta/macro.mjs   -> dados/macro.json
import fs from "node:fs";

const sgs = async (s) => { const r = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${s}/dados/ultimos/1?formato=json`);
  const j = await r.json(); return { valor: Number(j[0].valor), data: j[0].data.split("/").reverse().join("-") }; };
const out = { atualizado: new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }), fonte: "Banco Central do Brasil (SGS e Boletim Focus)" };
try {
  out.selic_meta = await sgs(432);            // % a.a.
  out.ipca_12m = await sgs(13522);            // % acumulado em 12 meses
  out.dolar_ptax = await sgs(1);              // R$/US$
  out.cdi_12m = null;
  const ano = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) + "T12:00:00Z").getUTCFullYear();
  const url = "https://olinda.bcb.gov.br/olinda/servico/Expectativas/versao/v1/odata/ExpectativasMercadoAnuais?%24top=60&%24orderby=Data%20desc" +
    "&%24filter=(Indicador%20eq%20'IPCA'%20or%20Indicador%20eq%20'Selic'%20or%20Indicador%20eq%20'PIB%20Total'%20or%20Indicador%20eq%20'C%C3%A2mbio')%20and%20baseCalculo%20eq%200" +
    "&%24format=json&%24select=Indicador,Data,DataReferencia,Mediana";
  const f = (await (await fetch(url)).json()).value;
  const data = f[0]?.Data;
  out.focus = { data, expectativas: {} };
  for (const x of f.filter((x) => x.Data === data && [String(ano), String(ano + 1)].includes(x.DataReferencia)))
    (out.focus.expectativas[x.Indicador] ||= {})[x.DataReferencia] = x.Mediana;
  out.ok = true;
} catch (e) { out.ok = false; out.erro = String(e).slice(0, 200); }
fs.writeFileSync("dados/macro.json", JSON.stringify(out, null, 1));
console.log(out.ok ? `macro: Selic ${out.selic_meta.valor}% · IPCA 12m ${out.ipca_12m.valor}% · dólar ${out.dolar_ptax.valor} · Focus ${out.focus.data}: ${JSON.stringify(out.focus.expectativas)}` : "macro: falhou " + out.erro);
