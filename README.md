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
