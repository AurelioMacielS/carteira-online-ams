# Ranking e carteira modelo – atualização mensal

Triagem por números públicos (B3, CVM, Banco Central e sites de dados de mercado), para estudo.
**Não é recomendação de investimento.**

Todo dia 3 o GitHub Actions:

1. baixa os dados (ações, FIIs, fundos, carteira do índice SMLL e volume dos ETFs no COTAHIST da B3);
2. refaz o ranking de cada classe (`motor/ranking_v2.mjs`, `motor/etf_v2.mjs`);
3. compara com a carteira do mês anterior e aplica as regras de troca (`motor/carteira.mjs`);
4. salva tudo em `historico/` e publica a página em `docs/index.html` (GitHub Pages).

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
