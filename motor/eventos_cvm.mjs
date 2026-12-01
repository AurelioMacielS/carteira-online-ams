// Desdobramentos, grupamentos e bonificações oficiais (CVM, Formulário de Referência: capital_social_desdobramento),
// por ticker. O COTAHIST não ajusta preços; com estes eventos o painel ajusta inclusive bonificações pequenas (ex.: 10%),
// que a detecção por salto de preço não pega.
// Saída: { TICKER: [{ aprov: "AAAA-MM-DD", k: fator de quantidade (depois/antes; 2 = desdobramento 1:2), tipo }] }
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

async function* linhas(f) { const rl = readline.createInterface({ input: fs.createReadStream(f, "latin1"), crlfDelay: Infinity }); for await (const l of rl) yield l; }
async function lerCsv(f, filtro) {
  const out = []; let h = null; if (!fs.existsSync(f)) return out;
  for await (const l of linhas(f)) { const v = l.split(";"); if (!h) { h = v; continue; } const o = {}; h.forEach((k, i) => (o[k] = v[i])); if (!filtro || filtro(o)) out.push(o); }
  return out;
}
const classe = (t) => (/11$/.test(t) ? "tot" : /3$/.test(t) ? "on" : "pn");

// CNPJ -> tickers de ações em todos os anos do FCA (inclui códigos antigos, ex.: TRPL4 e ISAE4 na mesma companhia)
export async function tickersPorCnpj(CACHE = "cache") {
  const tickersDe = {};
  if (!fs.existsSync(CACHE)) return tickersDe;
  for (const d of fs.readdirSync(CACHE).filter((f) => /^fca_\d{4}$/.test(f)))
    for (const o of await lerCsv(path.join(CACHE, d, `fca_cia_aberta_valor_mobiliario_${d.slice(-4)}.csv`), (o) => o.Codigo_Negociacao && o.Mercado === "Bolsa")) {
      const t = o.Codigo_Negociacao.trim().toUpperCase();
      if (/^[A-Z0-9]{4}(3|4|5|6|7|8|11)$/.test(t)) (tickersDe[o.CNPJ_Companhia] ||= new Set()).add(t);
    }
  return tickersDe;
}

export async function eventosCvm(CACHE = "cache") {
  if (!fs.existsSync(CACHE)) return {};
  const pastas = fs.readdirSync(CACHE);
  const tickersDe = await tickersPorCnpj(CACHE);
  // eventos: um por (CNPJ, data de aprovação, tipo), da versão mais recente do formulário
  const ev = new Map();
  for (const d of pastas.filter((f) => /^fre_\d{4}$/.test(f)).sort())
    for (const o of await lerCsv(path.join(CACHE, d, `fre_cia_aberta_capital_social_desdobramento_${d.slice(-4)}.csv`))) {
      if (!o.Data_Aprovacao) continue;
      const k = `${o.CNPJ_Companhia}|${o.Data_Aprovacao}|${o.Tipo_Evento}`, ordem = o.Data_Referencia + String(o.Versao).padStart(4, "0");
      if (!ev.has(k) || ev.get(k).ordem < ordem) ev.set(k, { ...o, ordem });
    }
  const out = {};
  const fator = (a, b) => { const x = Number(a), y = Number(b); return x > 0 && y > 0 ? y / x : NaN; };
  for (const o of ev.values()) {
    const k = { on: fator(o.Quantidade_Acoes_Ordinarias_Antes_Aprovacao, o.Quantidade_Acoes_Ordinarias_Depois_Aprovacao),
      pn: fator(o.Quantidade_Acoes_Preferenciais_Antes_Aprovacao, o.Quantidade_Acoes_Preferenciais_Depois_Aprovacao),
      tot: fator(o.Quantidade_Total_Acoes_Antes_Aprovacao, o.Quantidade_Total_Acoes_Depois_Aprovacao) };
    for (const t of tickersDe[o.CNPJ_Companhia] || []) {
      // fator do total de ações (o por classe às vezes vem com erro de preenchimento); por classe só se faltar o total
      const f = Number.isFinite(k.tot) ? k.tot : k[classe(t)];
      // fatores fora de 1:1000 são erro de digitação no formulário; variação < 0,5% não mexe no preço
      if (!(f > 0.001 && f < 1000) || Math.abs(f - 1) < 0.005) continue;
      (out[t] ||= []).push({ aprov: o.Data_Aprovacao, k: f, tipo: o.Tipo_Evento.normalize("NFD").replace(/[^\x00-\x7f]/g, "") });
    }
  }
  for (const l of Object.values(out)) l.sort((a, b) => (a.aprov < b.aprov ? -1 : 1));
  return out;
}
