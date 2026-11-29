// Carteira modelo a partir do ranking + rebalanceamento mensal por regras fixas.
// uso: node carteira.mjs resultado_v2.json etf_v2.json saida.json [carteira_anterior.json]
// Sem carteira anterior: monta a carteira inicial. Com ela: aplica as regras de troca e registra o que mudou.
import fs from "node:fs";
const [resF, etfF, outF, antF] = process.argv.slice(2);
const R = JSON.parse(fs.readFileSync(resF, "utf8"));
const E = JSON.parse(fs.readFileSync(etfF, "utf8"));
const anterior = antF && fs.existsSync(antF) ? JSON.parse(fs.readFileSync(antF, "utf8")) : null;

// ---------------------------------------------------------------- REGRAS (ajuste aqui)
export const REGRAS = {
  max_por_segmento: 5,
  zona_permanencia: 10,        // ativo da carteira fica enquanto estiver no top 10 do segmento
  margem_troca: 10,            // novo destaque substitui o mais fraco só se a nota for 10+ pontos maior
  max_alertas: 1,              // 2 ou mais alertas = não entra / sai
  // revisão trimestral (Fase 2: com custos e IR, trocar a cada 3 meses rendeu mais que todo mês). Fora desses meses só sai
  // quem tem 2+ alertas ou deixa de aparecer no ranking; vagas abertas são preenchidas. REVISAO=1 força revisão completa.
  meses_revisao: [1, 4, 7, 10],
  // divisão entre segmentos: perfil padrão de config/perfis.json (paridade de risco + volatilidade-alvo); sem o arquivo, pesos iguais.
  // PERFIL=conservador|moderado|arrojado|iguais escolhe outro perfil; PERFIL=nenhum força pesos iguais (usado nos testes)
  pesos_segmento: (() => { try { if (process.env.PERFIL === "nenhum") throw 0;
    const p = JSON.parse(fs.readFileSync(new URL("../config/perfis.json", import.meta.url), "utf8"));
    return p.perfis[process.env.PERFIL || p.padrao].pesos_segmento; } catch { return { acoes: 1, bancos: 1, small: 1, fiis: 1, fundos: 1, intl: 1 }; } })(),
};
const ALERTA_FUNDO_BLOQUEIA = /público restrito|poucos cotistas|comportamento de renda fixa/;
const familiaEtf = (i) => /S&P ?500/i.test(i) ? "S&P 500" : /Nasdaq-100/i.test(i) ? "Nasdaq-100"
  : /FTSE (Global|All-World)|World/i.test(i) ? "Global" : i;

// cada segmento: lista ordenada pela nota + chave de diversificação + limite por chave
// categorias de fundos (as antigas ficam para ler carteiras/arquivos anteriores à divisão RF soberano x inflação)
const fundosCats = ["RF baixa duração (pós/DI)", "RF soberano / grau de inv.", "RF inflação (IPCA)", "RF soberano / grau de inv. / inflação", "RF crédito privado", "Multimercado"]
  .filter((c, i, a) => R.fundos[c] && !(c.endsWith("/ inflação") && (R.fundos["RF soberano / grau de inv."] || R.fundos["RF inflação (IPCA)"])));
const SEG = {
  acoes:  { nome: "Ações", lista: R.acoes.lista || R.acoes.top, id: (r) => r.papel, grupo: (r) => r.setor, maxGrupo: 1 },
  bancos: { nome: "Bancos e seguros", lista: R.acoes.lista_fin || R.acoes.financeiras, id: (r) => r.papel, grupo: (r) => r.setor, maxGrupo: 3 },
  small:  { nome: "Small caps", lista: R.small.lista || R.small.top, id: (r) => r.papel, grupo: (r) => r.setor, maxGrupo: 1 },
  fiis:   { nome: "FIIs", lista: R.fiis.lista || R.fiis.top, id: (r) => r.papel, grupo: (r) => r.segmento, maxGrupo: 2 },
  fundos: { nome: "Fundos", lista: fundosCats.flatMap((c) => (R.fundos[c]?.top || []).map((r) => ({ ...r, categoria: c }))),
            id: (r) => r.cnpj, grupo: (r) => r.categoria, maxGrupo: 1, ordenar: false },
  intl:   { nome: "Internacionais (ETFs)", lista: E["ações exterior"].top, id: (r) => r.ticker, grupo: (r) => familiaEtf(r.indice), maxGrupo: 1 },
};

const elegivel = (seg, r) => {
  const al = r.alertas || [];
  if (seg === "fundos") return !al.some((a) => ALERTA_FUNDO_BLOQUEIA.test(a));
  return al.length <= REGRAS.max_alertas;
};
const nomeAtivo = (r) => r.papel || r.ticker || r.nome;

const mesCart = (outF.match(/(\d{4})-(\d{2})/) || [])[2];
const revisao = !anterior || !mesCart || REGRAS.meses_revisao.includes(Number(mesCart)) || process.env.REVISAO === "1";
const usados = new Set();               // um ativo só aparece em um segmento
const reservado = new Map();            // ativos já na carteira ficam reservados ao segmento de origem
if (anterior) for (const [k, s] of Object.entries(anterior.segmentos)) s.ativos.forEach((a) => reservado.set(a.id, k));
const carteira = {}, mudancas = [];
for (const [k, S] of Object.entries(SEG)) {
  const lista = S.ordenar === false ? S.lista : [...S.lista].sort((a, b) => b.nota - a.nota);
  // posição do ativo no ranking do seu segmento (fundos: dentro da categoria)
  const pos = new Map();
  if (k === "fundos") fundosCats.forEach((c) => (R.fundos[c]?.top || []).forEach((r, i) => pos.set(r.cnpj, i + 1)));
  else lista.forEach((r, i) => pos.set(S.id(r), i + 1));
  const atual = lista.filter((r) => !usados.has(S.id(r)) && elegivel(k, r) && (reservado.get(S.id(r)) ?? k) === k);
  const cont = {}, escolhidos = [];
  const cabe = (r) => (cont[S.grupo(r)] || 0) < S.maxGrupo;
  const add = (r, motivo) => { escolhidos.push({ ...r, _id: S.id(r), _pos: pos.get(S.id(r)), _motivo: motivo });
    cont[S.grupo(r)] = (cont[S.grupo(r)] || 0) + 1; usados.add(S.id(r)); };

  if (anterior?.segmentos?.[k]) {
    // zona de permanência = top N, ou até onde a seleção normal precisa descer por causa dos limites de diversificação
    const c0 = {}; let fundo = 0, n0 = 0;
    for (const c of atual) { if (n0 >= REGRAS.max_por_segmento) break;
      if ((c0[S.grupo(c)] || 0) < S.maxGrupo) { c0[S.grupo(c)] = (c0[S.grupo(c)] || 0) + 1; n0++; fundo = Math.max(fundo, pos.get(S.id(c))); } }
    const zona = revisao ? Math.max(REGRAS.zona_permanencia, fundo) : Infinity;   // fora da revisão, a posição no ranking não tira ninguém
    // 1) mantém quem continua na zona e sem alertas excessivos; registra saídas
    for (const h of anterior.segmentos[k].ativos) {
      const novo = lista.find((r) => S.id(r) === h.id);
      const p = pos.get(h.id);
      if (novo && p <= zona && elegivel(k, novo) && !usados.has(h.id) && cabe(novo)) add(novo, "mantido");
      else mudancas.push({ segmento: S.nome, tipo: "sai", ativo: h.nome,
        motivo: !novo || !p ? "saiu do ranking" : p > zona ? `caiu para #${p} (fora do top ${zona})`
          : !elegivel(k, novo) ? "alertas: " + novo.alertas.join("; ") : usados.has(h.id) ? "já está em outro segmento" : "limite de diversificação" });
    }
    // 2) troca por destaque: candidato com nota ≥ mais fraco + margem (só nos meses de revisão)
    for (const c of revisao ? atual : []) {
      if (escolhidos.some((e) => e._id === S.id(c)) || usados.has(S.id(c))) continue;
      if (escolhidos.length < REGRAS.max_por_segmento) continue; // vagas abertas são preenchidas no passo 3
      const fraco = [...escolhidos].filter((e) => S.grupo(e) === S.grupo(c) || cabe(c)).sort((a, b) => a.nota - b.nota)[0];
      if (fraco && c.nota >= fraco.nota + REGRAS.margem_troca && k !== "fundos") {
        escolhidos.splice(escolhidos.indexOf(fraco), 1); cont[S.grupo(fraco)]--; usados.delete(fraco._id);
        mudancas.push({ segmento: S.nome, tipo: "sai", ativo: nomeAtivo(fraco), motivo: `substituído por ${nomeAtivo(c)} (nota ${c.nota} vs ${fraco.nota})` });
        add(c, "destaque"); mudancas.push({ segmento: S.nome, tipo: "entra", ativo: nomeAtivo(c), motivo: `destaque: nota ${REGRAS.margem_troca}+ pontos acima` });
      }
    }
  }
  // 3) preenche vagas na ordem do ranking
  for (const c of atual) {
    if (escolhidos.length >= REGRAS.max_por_segmento) break;
    if (usados.has(S.id(c)) || !cabe(c)) continue;
    add(c, anterior ? "vaga" : "inicial");
    if (anterior) mudancas.push({ segmento: S.nome, tipo: "entra", ativo: nomeAtivo(c), motivo: "vaga aberta: melhor elegível do ranking" });
  }
  carteira[k] = escolhidos;
}

// pesos: segmento × (1/n dentro do segmento)
const somaSeg = Object.entries(REGRAS.pesos_segmento).filter(([k]) => carteira[k]?.length).reduce((s, [, w]) => s + w, 0);
const out = { data_ranking: R.gerado_em, revisao_completa: revisao, regras: REGRAS, segmentos: {}, mudancas };
for (const [k, lst] of Object.entries(carteira)) {
  const ws = REGRAS.pesos_segmento[k] / somaSeg;
  out.segmentos[k] = { nome: SEG[k].nome, peso: Math.round(ws * 1000) / 10, ativos: lst.map((r) => ({
    id: r._id, nome: nomeAtivo(r), grupo: SEG[k].grupo(r), nota: r.nota, posicao: r._pos, situacao: r._motivo,
    peso: Math.round(ws / lst.length * 1000) / 10, alertas: r.alertas || [],
    preco: k === "fundos" ? null : (r.cot ?? r.preco ?? null) })) };
}
fs.writeFileSync(outF, JSON.stringify(out, null, 1));
for (const [k, s] of Object.entries(out.segmentos)) console.log(`${s.nome} (${s.peso}%):`, s.ativos.map((a) => `${a.nome.slice(0, 28)} #${a.posicao} ${a.peso}%`).join(" | "));
console.log("mudanças:", mudancas.length ? mudancas.map((m) => `${m.tipo} ${m.ativo} (${m.motivo})`).join("; ") : "nenhuma");
