# Ranking e carteira modelo – atualização mensal

Triagem por números públicos (B3, CVM, Banco Central e sites de dados de mercado), para estudo.
**Não é recomendação de investimento.**

Todo dia 3 o GitHub Actions:

1. baixa os dados: ações, FIIs e fundos; carteira do SMLL, negociação e preços (COTAHIST) da B3;
   demonstrações das empresas (DFP), informes mensal e trimestral dos FIIs e cotas de fundos da CVM; CDI do Banco Central;
2. refaz o ranking de cada classe (`motor/ranking_v2.mjs`, `motor/etf_v2.mjs`), com filtros dos índices B3
   (presença ≥ 95%, sem penny stock), Piotroski F-Score, Altman Z'', Dív.líq/EBITDA e vacância/inadimplência dos FIIs;
3. compara com a carteira do mês anterior e aplica as regras de troca (`motor/carteira.mjs`);
4. calcula a rentabilidade do mês da carteira contra Ibovespa (BOVA11), IFIX (XFIX11) e CDI (`motor/desempenho.mjs`);
5. salva tudo em `historico/`, publica a página e os CSVs em `docs/` (GitHub Pages) e abre uma issue com o resumo,
   que o GitHub envia por e-mail.

Toda segunda-feira, `alertas.yml` procura fatos relevantes e avisos de recuperação judicial das empresas da carteira na CVM
e abre uma issue se encontrar algo.

Se uma fonte falhar, o dado do mês anterior é mantido e a página avisa no topo.

## Metodologia (desde a Fase 1)

- **Indicadores ponto no tempo** (`motor/pit.mjs`, `backtest/dados_em.mjs`): P/L, P/VP, EV/EBIT, ROE, ROIC, margens, dívida,
  F-Score, Altman Z'' e Dív.líq/EBITDA calculados a partir dos balanços da CVM (ITR/DFP, só documentos entregues até a data),
  preços do COTAHIST da B3 ajustados por desdobramentos/grupamentos e proventos da B3. Patrimônio e lucro dos controladores;
  units convertidas pela composição do cadastro da CVM. Fundamentus/Funds Explorer viram conferência (`dados/externo/`).
- **Backtest** (`backtest/rodar.mjs`): as mesmas regras aplicadas mês a mês desde jan/2012 (179 meses), com retorno total e
  comparação com uma referência equivalente (mesmos pesos nos índices de cada segmento). Refazer: Actions → Backtest.
- **Testes** (`testes/`, `node --test "testes/*.test.mjs"`) e **verificação de dados** (`motor/validar.mjs`): rodam em toda
  atualização; erro crítico impede a publicação e abre uma issue.

## Duas carteiras modelo

- **Principal (crescimento)**: `historico/carteira_AAAA-MM.json`, página `docs/index.html`, app `docs/app.json`.
- **Renda mensal**: `historico/renda/carteira_AAAA-MM.json`, página `docs/renda.html`, app `docs/app_renda.json` (o app alterna entre as duas).
  Seleção com `FILTRO_RENDA=1` (ações, bancos e small caps que pagaram proventos em 4+ dos últimos 12 meses e DY >= 4%) e divisão de
  `config/carteira_renda.json` (40% FIIs, 25% renda fixa, 10% ações, 10% bancos, 5% small caps, 10% BDRs, sem ETFs). Scripts com
  `CARTEIRA=renda` gravam em `historico/renda/`; backtest próprio em `historico/backtest_renda.json`. Regras fixadas pelo estudo de renda
  (`backtest/variantes.mjs`), antes de ver o resultado.

## BDRs (ações estrangeiras na B3)

- `coleta/bdr.mjs`: liga cada BDR da B3 à empresa na SEC (EUA) pelo nome (`config/bdr_manual.json` para nomes que mudaram) e baixa
  os balanços oficiais (XBRL, 10-K/10-Q) e o preço em dólar, dividendos e desdobramentos (Yahoo Finance, fonte não oficial) → `dados/bdr_mapa.csv`.
  A SEC exige um contato: variável `SEC_CONTATO` (segredo do GitHub) ou arquivo local `.sec_contato` (fora do git).
- `backtest/bdr_em.mjs`: indicadores ponto no tempo (só balanços entregues até a data) nas mesmas colunas das ações; mesma nota e pesos.
- Na carteira, o exterior de cada perfil é dividido ao meio entre ETFs e BDRs; BDRs só desde nov/2020 (liberação ao investidor comum).
  Referência: índice BDRX da B3. Ficam de fora as empresas que só entregam 20-F (IFRS, outra moeda).

## Fase 2 (calibração, perfis, risco e custos)

- `backtest/fatores.mjs`: poder de previsão (IC) de cada critério; no histórico longo, antes de 2020 x desde 2020 → `historico/fatores.json`. `backtest/calibrar.mjs` refaz os pesos pela regra da Fase 2 para qualquer período.
- `config/pesos.json`: pesos calibrados (os da Fase 1 ficam em `config/pesos_v1_fase1.json`).
- `backtest/perfis.mjs`: perfis por paridade de risco + volatilidade-alvo (índices desde 2011; FIIs pelo IFIX oficial) → `config/perfis.json`; padrão: Moderado.
- `motor/carteira.mjs`: revisão completa trimestral (jan/abr/jul/out); nos outros meses só saem ativos com 2+ alertas.
- `backtest/simular.mjs`: custos, IR e frequência de troca → `historico/simulacoes.json`.
- `motor/risco.mjs`: risco da carteira atual (volatilidade, perda num mês ruim, contribuição por segmento, crises) → `historico/risco.json`.

## Fase 3 (Tesouro, consistência, macro e fichas)

- `motor/tesouro.mjs`: preços e taxas oficiais do Tesouro Direto (Tesouro Transparente). Na renda fixa da carteira, o Tesouro Selic
  entra sempre; fundos DI e de crédito privado só entram se renderam 0,5 ponto acima dele em 12 meses (`RF_AMPLA=1` inclui as demais categorias).
- Consistência de 5 anos (anos com lucro, estabilidade do ROE, anos com lucro crescente): medida, com peso 0 até a evidência justificar.
- `coleta/macro.mjs`: Selic, IPCA, dólar e Boletim Focus (informativo) → `dados/macro.json`.
- `motor/fichas.mjs`: ficha de cada ativo (clique no ticker na página) → `docs/fichas.json`.

## App no celular (PWA)

`motor/app.mjs` gera `docs/app.html` (enxuto: carteira, respostas da pesquisa e gráfico comparativo), `docs/app.json`,
manifesto, ícones e `sw.js` (funciona sem internet com os últimos dados). No celular: abra
https://aureliomaciels.github.io/carteira-online-ams/app.html e use "Adicionar à tela inicial" (iPhone: Compartilhar → Adicionar à Tela de Início).

## Pastas

| Pasta | Conteúdo |
|---|---|
| `coleta/` | Download dos dados (`coletar.py` usa `ranking_investimentos.py`; `b3.mjs` usa a B3) |
| `motor/` | Ranking, carteira, modelo da página |
| `dados/` | Último dado bruto de cada fonte e `status.json` (data e sucesso de cada coleta) |
| `historico/` | `carteira_AAAA-MM.json` (com as trocas e motivos) e `ranking_AAAA-MM.json` |
| `docs/` | Página publicada |

## Ajustes

- Regras da carteira (tamanho, margem de troca, zona de permanência, pesos por segmento): topo de `motor/carteira.mjs`.
- Filtros e pesos do ranking: `motor/ranking_v2.mjs` e `motor/etf_v2.mjs`.
- Taxa e patrimônio dos ETFs: `dados/etfs_base.csv` (atualização manual; a liquidez é automática).

## Rodar agora

Aba **Actions** → **Atualização mensal** → **Run workflow**.

## Rodar no computador

```
pip install requests pandas lxml openpyxl
python coleta/coletar.py
node coleta/b3.mjs
```
e depois os comandos do passo "Ranking, carteira e página" em `.github/workflows/mensal.yml`.
