// Carteira modelo a partir do ranking + rebalanceamento mensal por regras fixas.
// uso: node carteira.mjs resultado_v2.json etf_v2.json saida.json [carteira_anterior.json]
// Sem carteira anterior: monta a carteira inicial. Com ela: aplica as regras de troca e registra o que mudou.
import fs from "node:fs";
const [resF, etfF, outF, antF] = process.argv.slice(2);
const R = JSON.parse(fs.readFileSync(resF, "utf8"));
const E = JSON.parse(fs.readFileSync(etfF, "utf8"));
const anterior = antF && fs.existsSync(antF) ? JSON.parse(fs.readFileSync(antF, "utf8")) : null;

// BDRs (ações estrangeiras) fazem parte da classe "exterior" dos perfis: o peso do exterior é dividido ao meio entre ETFs e BDRs.
// Sem BDRs no ranking (ou SEM_BDRS=1), o exterior fica todo com os ETFs, como antes.
function comBdrs(p) {
  if (p.bdrs != null || !R.bdrs?.lista?.length || process.env.SEM_BDRS === "1") return p;
  return { ...p, intl: (p.intl || 0) / 2, bdrs: (p.intl || 0) / 2 };
}
// ---------------------------------------------------------------- REGRAS (ajuste aqui)
export const REGRAS = {
  max_por_segmento: Number(process.env.MAX_SEG) || 5,
  // faixa de tolerância: entra pelo top 10 (vagas e destaques), mas só sai se cair abaixo do top 30. Adotada em 01/12/2026 pela regra
  // fixada antes do teste (menor giro entre as opções que renderam pelo menos o mesmo com custos e IR): backtest/robustez.mjs
  zona_permanencia: Number(process.env.ZONA) || 30,
  margem_troca: 10,
  margem_tesouro: 0.5,
  // categorias de fundos que disputam vaga com o Tesouro. Padrão: só pós-fixados (o risco da renda fixa nos perfis é o do CDI).
  // RF_AMPLA=1 inclui multimercado, inflação e soberano (comparados ao título equivalente).
  rf_categorias: process.env.RF_AMPLA === "1"
    ? ["RF baixa duração (pós/DI)", "RF crédito privado", "Multimercado", "RF inflação (IPCA)", "RF soberano / grau de inv.", "RF soberano / grau de inv. / inflação"]
    : ["RF baixa duração (pós/DI)", "RF crédito privado"],         // pontos percentuais em 12 meses que um fundo precisa render acima do Tesouro equivalente            // novo destaque substitui o mais fraco só se a nota for 10+ pontos maior
  max_alertas: 1,              // 2 ou mais alertas = não entra / sai
  // revisão trimestral (Fase 2: com custos e IR, trocar a cada 3 meses rendeu mais que todo mês). Fora desses meses só sai
  // quem tem 2+ alertas ou deixa de aparecer no ranking; vagas abertas são preenchidas. REVISAO=1 força revisão completa.
  meses_revisao: process.env.REVISAO_MESES ? process.env.REVISAO_MESES.split(",").map(Number) : [1, 4, 7, 10],   // REVISAO_MESES=1,7 para testar
  // divisão entre segmentos: perfil padrão de config/perfis.json (paridade de risco + volatilidade-alvo); sem o arquivo, pesos iguais.
  // PERFIL=conservador|moderado|arrojado|iguais escolhe outro perfil; PERFIL=nenhum força pesos iguais (usado nos testes)
  // CARTEIRA=renda: carteira modelo "Renda mensal" (divisão própria em config/carteira_renda.json; ranking com FILTRO_RENDA=1)
  pesos_segmento: (() => { try { if (process.env.CARTEIRA === "renda") return JSON.parse(fs.readFileSync(new URL("../config/carteira_renda.json", import.meta.url), "utf8")).pesos_segmento;
    if (process.env.PERFIL === "nenhum") throw 0;
    const p = JSON.parse(fs.readFileSync(new URL("../config/perfis.json", import.meta.url), "utf8"));
    return comBdrs(p.perfis[process.env.PERFIL || p.padrao].pesos_segmento); } catch { return comBdrs({ acoes: 1, bancos: 1, small: 1, fiis: 1, fundos: 1, intl: 1 }); } })(),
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
  // lista preenchida abaixo (depende de elegivel)
  fundos: { nome: "Renda fixa (Tesouro e fundos)", lista: [], id: (r) => r.cnpj, grupo: (r) => r.categoria, maxGrupo: 1, ordenar: false },
  intl:   { nome: "Internacionais (ETFs)", lista: E["ações exterior"].top, id: (r) => r.ticker, grupo: (r) => familiaEtf(r.indice), maxGrupo: 1 },
  ...(REGRAS.pesos_segmento.bdrs && R.bdrs?.lista ? { bdrs: { nome: "Ações internacionais (BDRs)", lista: R.bdrs.lista, id: (r) => r.papel, grupo: (r) => r.setor, maxGrupo: 2 } } : {}),
};

// segmento sem peso na divisão (ex.: ETFs na carteira de renda) não entra
for (const k of Object.keys(SEG)) if (!REGRAS.pesos_segmento[k]) delete SEG[k];

// Renda fixa (Fase 3): Tesouro Selic sempre (âncora); em cada categoria, o melhor fundo só entra se rendeu em 12 meses
// pelo menos MARGEM_TD acima do título equivalente do Tesouro (já líquido de custódia); senão, entra o próprio título.
//   DI/baixa duração, crédito privado e multimercado -> Tesouro Selic · inflação -> Tesouro IPCA+ (~5 anos) · soberano -> Prefixado (~3 anos)
function listaRendaFixa() {
  const T = R.tesouro || {}, MARGEM = REGRAS.margem_tesouro;
  const td = (k, cat) => T[k] ? { cnpj: T[k].id, nome: T[k].nome, categoria: cat, nota: 100, ret12: T[k].ret12 != null ? +(T[k].ret12 * 100).toFixed(2) : null,
    alertas: [], tesouro: true } : null;
  const melhorFundo = (cat) => (R.fundos[cat]?.top || []).map((r) => ({ ...r, categoria: cat })).find((r) => elegivel("fundos", r));
  const escolhidos = [], resto = [];
  const selic = td("selic", "Tesouro Selic");
  if (selic) escolhidos.push(selic);
  const regra = [["RF baixa duração (pós/DI)", "selic"], ["RF crédito privado", "selic"], ["Multimercado", "selic"],
    ["RF inflação (IPCA)", "ipca"], ["RF soberano / grau de inv.", "pre"], ["RF soberano / grau de inv. / inflação", "pre"]];
  for (const [cat, k] of regra) {
    if (!R.fundos[cat] || !REGRAS.rf_categorias.includes(cat)) continue;
    const f = melhorFundo(cat), ref = T[k]?.ret12;
    const venceTD = f && (ref == null || f.ret12 >= (ref * 100) + MARGEM);
    if (venceTD) escolhidos.push({ ...f, motivo_rf: ref == null ? "sem título de referência" : `rendeu ${f.ret12}% x ${(ref * 100).toFixed(1)}% do ${T[k].nome}` });
    else if (k !== "selic") { const t = td(k, cat); if (t && !escolhidos.some((e) => e.cnpj === t.cnpj)) escolhidos.push(t); }
    // os demais fundos da categoria ficam só como referência de permanência (não preenchem vaga nova)
    for (const r of R.fundos[cat]?.top || []) if (!f || r.cnpj !== f.cnpj || !venceTD) resto.push({ ...r, categoria: cat, so_permanencia: true });
  }
  // sem dados do Tesouro (arquivos antigos): comportamento anterior, só fundos
  if (!R.tesouro) return fundosCats.flatMap((cat) => (R.fundos[cat]?.top || []).map((r) => ({ ...r, categoria: cat })));
  return [...escolhidos, ...resto.filter((r) => !escolhidos.some((e) => e.cnpj === r.cnpj))];
}
const elegivel = (seg, r) => {
  const al = r.alertas || [];
  if (seg === "fundos") return !al.some((a) => ALERTA_FUNDO_BLOQUEIA.test(a));
  return al.length <= REGRAS.max_alertas;
};
SEG.fundos.lista = listaRendaFixa();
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
  if (k === "fundos") { lista.forEach((r, i) => pos.set(r.cnpj, i + 1)); }
  else lista.forEach((r, i) => pos.set(S.id(r), i + 1));
  const atual = lista.filter((r) => !usados.has(S.id(r)) && elegivel(k, r) && (reservado.get(S.id(r)) ?? k) === k && !r.so_permanencia);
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
      if (novo && p <= zona && elegivel(k, novo) && !usados.has(h.id) && cabe(novo) && !(revisao && novo.so_permanencia)) add(novo, "mantido");
      else mudancas.push({ segmento: S.nome, tipo: "sai", ativo: h.nome,
        motivo: !novo || !p ? "saiu do ranking" : revisao && novo.so_permanencia ? "rendeu menos que o Tesouro equivalente + margem" : p > zona ? `caiu para #${p} (fora do top ${zona})`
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
const out = { data_ranking: R.gerado_em, data_base: R.data_base ?? null, revisao_completa: revisao, regras: REGRAS, segmentos: {}, mudancas };
for (const [k, lst] of Object.entries(carteira)) {
  const ws = lst.length ? REGRAS.pesos_segmento[k] / somaSeg : 0;     // segmento vazio não leva peso
  out.segmentos[k] = { nome: SEG[k].nome, peso: Math.round(ws * 1000) / 10, ativos: lst.map((r) => ({
    id: r._id, nome: nomeAtivo(r), grupo: SEG[k].grupo(r), nota: r.nota, posicao: r._pos, situacao: r._motivo,
    peso: Math.round(ws / lst.length * 1000) / 10, alertas: r.alertas || [],
    preco: k === "fundos" ? null : (r.cot ?? r.preco ?? null) })) };
}
fs.writeFileSync(outF, JSON.stringify(out, null, 1));
for (const [k, s] of Object.entries(out.segmentos)) console.log(`${s.nome} (${s.peso}%):`, s.ativos.map((a) => `${a.nome.slice(0, 28)} #${a.posicao} ${a.peso}%`).join(" | "));
console.log("mudanças:", mudancas.length ? mudancas.map((m) => `${m.tipo} ${m.ativo} (${m.motivo})`).join("; ") : "nenhuma");
