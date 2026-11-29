#!/usr/bin/env python3
"""
Ranking de investimentos (ações, FIIs e fundos) por critérios objetivos.

Fontes (públicas e gratuitas):
  - Ações ........ Fundamentus (tabela geral + setores)
  - FIIs ......... Funds Explorer (ranking)
  - Fundos ....... CVM Dados Abertos (cadastro + cotas diárias) e Banco Central (CDI)

Como funciona (resumo):
  Cada ativo recebe uma nota de 0 a 100 dentro do seu setor/segmento/categoria.
  A nota é a média ponderada dos PERCENTIS de cada indicador, ou seja: "em quanto
  % dos pares este ativo é melhor neste indicador". Nada de opinião, só números.
  O resultado é uma TRIAGEM para estudo, não recomendação de compra.

Uso:
  pip install requests pandas lxml openpyxl
  python ranking_investimentos.py                 # baixa tudo e gera relatorio
  python ranking_investimentos.py --so acoes fiis # só algumas classes
  python ranking_investimentos.py --offline data  # usa CSVs já baixados

Saídas (na pasta "saida/"):
  ranking_AAAA-MM-DD.xlsx  e  ranking_AAAA-MM-DD.html  e  resultado.json
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import math
import re
import sys
import time
import zipfile
from pathlib import Path

import pandas as pd

# ============================================================================
# PARÂMETROS (ajuste à vontade)
# ============================================================================
TOP_N = 10

ACOES = dict(
    liquidez_min=1_000_000,          # R$/dia (média 2 meses)
    min_pares_setor=5,               # abaixo disso, percentil é contra o mercado todo
    dy_teto=15.0,                    # DY acima disso conta como 15 e gera alerta
    pesos={                          # soma = 1
        "valuation": 0.30,           # 1/PL, P/VP, EV/EBIT
        "rentabilidade": 0.30,       # ROE, ROIC, margem líquida
        "dividendos": 0.15,          # DY
        "saude": 0.15,               # dív. líq./PL, liquidez corrente
        "crescimento": 0.10,         # crescimento da receita 5 anos
    },
)

FIIS = dict(
    liquidez_min=500_000,            # R$/dia
    pvp_min=0.5, pvp_max=1.5,        # fora disso: alerta (estresse ou ágio exagerado)
    dy_max=20.0,                     # DY 12m acima disso: provável evento não recorrente
    pl_min_mi=200,                   # patrimônio mínimo (R$ milhões)
    cotistas_min=1_000,
    pesos={
        "dy12": 0.25, "pvp": 0.20, "liquidez": 0.15, "volatilidade": 0.15,
        "patrimonio": 0.10, "ativos": 0.10, "taxa": 0.05,
    },
)

FUNDOS = dict(
    pl_min=100e6, cotistas_min=100, meses=12,
    vol_piso=0.0025,                 # evita Sharpe explosivo em fundos DI
    pesos={"sharpe": 0.35, "ret12": 0.30, "mdd": 0.20, "pl": 0.15},
)

SETORES_ACOES = {
    1: "Agropecuária", 2: "Água e Saneamento", 3: "Alimentos Processados",
    4: "Saúde (hospitais e diagnósticos)", 5: "Automóveis e Motocicletas",
    6: "Bebidas", 7: "Comércio (varejo)", 8: "Comércio e Distribuição",
    9: "Computadores e Equipamentos", 10: "Construção Civil",
    11: "Construção e Engenharia", 12: "Diversos", 13: "Embalagens",
    14: "Energia Elétrica", 15: "Equipamentos", 16: "Exploração de Imóveis",
    17: "Gás", 18: "Holdings Diversificadas", 19: "Hotéis e Restaurantes",
    20: "Bancos e Intermediários Financeiros", 21: "Madeira e Papel",
    22: "Máquinas e Equipamentos", 23: "Materiais Diversos",
    24: "Material de Transporte", 25: "Medicamentos", 26: "Mídia",
    27: "Mineração", 28: "Outros", 29: "Outros Títulos",
    30: "Petróleo, Gás e Biocombustíveis", 31: "Previdência e Seguros",
    32: "Uso Pessoal e Limpeza", 33: "Programas e Serviços (tecnologia)",
    34: "Químicos", 35: "Securitizadoras", 36: "Serviços Diversos",
    37: "Serviços Financeiros Diversos", 38: "Siderurgia e Metalurgia",
    39: "Tecidos, Vestuário e Calçados", 40: "Telecomunicações",
    41: "Transporte", 42: "Utilidades Domésticas", 43: "Viagens e Lazer",
}
SETORES_FINANCEIROS = {20, 31, 37}   # EV/EBIT, margens, ROIC e dívida não se aplicam

SEGMENTO_FII = {
    "Papéis": "Papel (CRI / recebíveis)",
    "Imóveis Industriais e Logísticos": "Logística e industrial",
    "Lajes Corporativas": "Lajes corporativas",
    "Shoppings": "Shoppings",
    "Misto": "Híbrido / renda urbana",
    "Imóveis Comerciais - Outros": "Híbrido / renda urbana",
    "Varejo": "Híbrido / renda urbana",
    "Agências de Bancos": "Híbrido / renda urbana",
    "Fundo de Fundos": "Fundo de fundos",
    "Fundo de Desenvolvimento": "Desenvolvimento / outros",
    "Incorporações": "Desenvolvimento / outros",
    "Imóveis Residenciais": "Desenvolvimento / outros",
}
SEGMENTO_FII_SEM_IMOVEIS = {"Papel (CRI / recebíveis)", "Fundo de fundos",
                            "Fiagro / infra / não classificado"}

HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                         "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"}


# ============================================================================
# FERRAMENTAS DE NOTA
# ============================================================================
def percentil(s: pd.Series, maior_melhor: bool = True) -> pd.Series:
    """0..100: % de pares que este valor supera (empates contam meio). NaN -> 50."""
    s = s.astype(float)
    r = s.rank(pct=False, method="average", ascending=maior_melhor)
    n = s.notna().sum()
    if n <= 1:
        return pd.Series(50.0, index=s.index)
    out = (r - 1) / (n - 1) * 100
    return out.fillna(50.0)


def media_ponderada(df: pd.DataFrame, pesos: dict[str, float]) -> pd.Series:
    tot = sum(pesos.values())
    return sum(df[k] * w for k, w in pesos.items()) / tot


# ============================================================================
# AÇÕES
# ============================================================================
def _num_br(x):
    if isinstance(x, (int, float)):
        return x
    x = str(x).strip().replace("%", "").replace(".", "").replace(",", ".")
    try:
        return float(x)
    except ValueError:
        return math.nan


def baixar_acoes() -> pd.DataFrame:
    import requests
    s = requests.Session()
    s.headers.update(HEADERS)

    def tabela(url):
        for tentativa in range(5):
            r = s.get(url, timeout=30)
            if r.ok and len(r.content) > 0:
                r.encoding = "iso-8859-1"
                return pd.read_html(io.StringIO(r.text), decimal=",", thousands=".")[0]
            time.sleep(5)
        raise RuntimeError(f"Falha ao baixar {url}")

    print("  Ações: tabela geral…")
    geral = tabela("https://www.fundamentus.com.br/resultado.php")
    setor = {}
    for i, nome in SETORES_ACOES.items():
        print(f"  Ações: setor {i:>2} {nome}…")
        try:
            t = tabela(f"https://www.fundamentus.com.br/resultado.php?setor={i}")
            for p in t["Papel"]:
                setor[p] = i
        except Exception as e:  # setor vazio ou bloqueio momentâneo
            print("    aviso:", e)
        time.sleep(2.5)          # o site limita requisições rápidas

    g = geral
    df = pd.DataFrame({
        "papel": g["Papel"],
        "setor": g["Papel"].map(setor).fillna(0).astype(int),
        "cot": g["Cotação"].map(_num_br),
        "pl": g["P/L"].map(_num_br),
        "pvp": g["P/VP"].map(_num_br),
        "dy": g["Div.Yield"].map(_num_br),
        "evebit": g["EV/EBIT"].map(_num_br),
        "evebitda": g["EV/EBITDA"].map(_num_br),
        "mebit": g["Mrg Ebit"].map(_num_br),
        "mliq": g["Mrg. Líq."].map(_num_br),
        "lcorr": g["Liq. Corr."].map(_num_br),
        "roic": g["ROIC"].map(_num_br),
        "roe": g["ROE"].map(_num_br),
        "liq2m_mil": g["Liq.2meses"].map(_num_br) / 1e3,
        "pl_mil": g["Patrim. Líq"].map(_num_br) / 1e3,
        "divliq_pl": g["Dív.Líq/ Patrim."].map(_num_br),
        "cresc5a": g["Cresc. Rec.5a"].map(_num_br),
    })
    # read_html às vezes já converte; os percentuais vêm como texto
    return df


def ranquear_acoes(df: pd.DataFrame) -> dict:
    P = ACOES
    d = df.copy()
    d = d[d["liq2m_mil"] * 1e3 >= P["liquidez_min"]]
    excluidas = {
        "prejuízo ou P/L inválido": int((d["pl"] <= 0).sum()),
        "patrimônio negativo": int((d["pl_mil"] <= 0).sum()),
    }
    d = d[(d["pl"] > 0) & (d["pvp"] > 0) & (d["pl_mil"] > 0) & (d["roe"] > 0)]
    d = d[d["setor"] > 0]

    # uma ação por empresa (mantém o ticker mais líquido: PETR4 x PETR3)
    d["empresa"] = d["papel"].str[:4]
    d = d.sort_values("liq2m_mil", ascending=False).drop_duplicates("empresa")

    fin = d["setor"].isin(SETORES_FINANCEIROS)
    for c in ["evebit", "mebit", "mliq", "lcorr", "roic", "divliq_pl"]:
        d.loc[fin & (d[c] == 0), c] = math.nan
    d["ey"] = 1 / d["pl"]
    d["evebit_ok"] = d["evebit"].where(d["evebit"] > 0)     # EV/EBIT negativo = ruim
    d.loc[d["evebit"] <= 0, "evebit_ok"] = d["evebit"].max() * 2
    d["dy_c"] = d["dy"].clip(upper=P["dy_teto"])
    d["roe_c"] = d["roe"].clip(upper=60)
    d["mliq_c"] = d["mliq"].clip(-50, 80)

    def notas(g: pd.DataFrame, ref: pd.DataFrame) -> pd.DataFrame:
        # ref = universo contra o qual o percentil é calculado
        def pc(col, hi=True):
            allv = pd.concat([ref[col], g[col]]).reset_index(drop=True)
            p = percentil(allv, hi)
            return p.iloc[len(ref):].set_axis(g.index)
        out = pd.DataFrame(index=g.index)
        out["valuation"] = (pc("ey") + pc("pvp", False) + pc("evebit_ok", False)) / 3
        out["rentabilidade"] = (pc("roe_c") + pc("roic") + pc("mliq_c")) / 3
        out["dividendos"] = pc("dy_c")
        out["saude"] = (pc("divliq_pl", False) + pc("lcorr")) / 2
        out["crescimento"] = pc("cresc5a")
        return out

    partes = []
    for s, g in d.groupby("setor"):
        ref = d.iloc[0:0] if len(g) >= P["min_pares_setor"] else d.drop(g.index)
        n = notas(g, ref)
        partes.append(g.join(n))
    d = pd.concat(partes)
    d["nota"] = media_ponderada(d, P["pesos"])

    def alertas(r):
        a = []
        if r["pl"] < 3: a.append("P/L muito baixo: lucro pode ser pontual")
        if r["dy"] > P["dy_teto"]: a.append("DY alto: pode haver dividendo extraordinário")
        if r["divliq_pl"] > 2: a.append("dívida alta")
        if r["cresc5a"] < 0: a.append("receita caiu em 5 anos")
        if r["lcorr"] and r["lcorr"] < 1 and r["setor"] not in SETORES_FINANCEIROS:
            a.append("liquidez corrente < 1")
        return a

    setores = {}
    for s, g in d.groupby("setor"):
        g = g.sort_values("nota", ascending=False).head(TOP_N)
        setores[SETORES_ACOES.get(s, str(s))] = {
            "n": int((d["setor"] == s).sum()),
            "comparado_com": "setor" if (d["setor"] == s).sum() >= P["min_pares_setor"] else "mercado",
            "top": [_linha_acao(r, alertas) for _, r in g.iterrows()],
        }
    ordem = sorted(setores, key=lambda k: -setores[k]["top"][0]["nota"])
    return {"universo": int(len(d)), "excluidas": excluidas,
            "setores": {k: setores[k] for k in ordem}}


def _linha_acao(r, alertas):
    f = lambda v: None if (v is None or (isinstance(v, float) and math.isnan(v))) else round(float(v), 2)
    return {
        "papel": r["papel"], "nota": round(r["nota"], 1), "cot": f(r["cot"]),
        "pl": f(r["pl"]), "pvp": f(r["pvp"]), "dy": f(r["dy"]), "roe": f(r["roe"]),
        "roic": f(r["roic"]), "mliq": f(r["mliq"]), "divliq_pl": f(r["divliq_pl"]),
        "evebit": f(r["evebit"]), "cresc5a": f(r["cresc5a"]),
        "liq_mi": round(r["liq2m_mil"] / 1e3, 1),
        "sub": {k: int(round(r[k])) for k in ACOES["pesos"]},
        "alertas": alertas(r),
    }


# ============================================================================
# FIIs
# ============================================================================
def baixar_fiis() -> pd.DataFrame:
    """Funds Explorer (mais completo). Se o site bloquear o acesso automático,
    cai para o Fundamentus (sem cotistas, volatilidade e taxas; esses critérios
    ficam neutros) — ou use --fiis-csv com a tabela exportada manualmente."""
    import requests
    try:
        r = requests.get("https://www.fundsexplorer.com.br/ranking", headers=HEADERS, timeout=60)
        r.raise_for_status()
        t = pd.read_html(io.StringIO(r.text), decimal=",", thousands=".")[0]
        if len(t) < 100:
            raise RuntimeError("tabela incompleta (carregada por JavaScript)")
    except Exception as e:
        print(f"  FIIs: Funds Explorer indisponível ({e}); usando Fundamentus.")
        return baixar_fiis_fundamentus()

    def n(col):
        return t[col].astype(str).str.replace(r"[%a-zA-Z\s.]", "", regex=True) \
                     .str.replace(",", ".").replace({"": None, "/": None}).astype(float)
    return pd.DataFrame({
        "papel": t["Fundos"], "setor": t["Setor"],
        "cot": n("Preço Atual (R$)"), "liq_mil": n("Liquidez Diária (R$)") / 1e3,
        "pvp": n("P/VP"), "dy12": n("DY (12M) Acumulado"), "dy12med": n("DY (12M) média"),
        "pl_mi": n("Patrimônio Líquido") / 1e6, "ativos": n("Quant. Ativos"),
        "vol": n("Volatilidade"), "cotistas": n("Num. Cotistas"),
        "tx_gestao": n("Tax. Gestão"), "tx_adm": n("Tax. Administração"),
    })


SEG_FUNDAMENTUS = {
    "Títulos e Val. Mob.": "Papéis", "Logística": "Imóveis Industriais e Logísticos",
    "Lajes Corporativas": "Lajes Corporativas", "Escritórios": "Lajes Corporativas",
    "Shoppings": "Shoppings", "Híbrido": "Misto", "Multicategoria": "Misto",
    "Varejo": "Varejo", "Residencial": "Imóveis Residenciais",
}


def baixar_fiis_fundamentus() -> pd.DataFrame:
    import requests
    r = requests.get("https://www.fundamentus.com.br/fii_resultado.php", headers=HEADERS, timeout=60)
    r.encoding = "iso-8859-1"
    t = pd.read_html(io.StringIO(r.text), decimal=",", thousands=".")[0]
    n = lambda c: t[c].map(_num_br)
    return pd.DataFrame({
        "papel": t["Papel"], "setor": t["Segmento"].map(SEG_FUNDAMENTUS).fillna("Indefinido"),
        "cot": n("Cotação"), "liq_mil": n("Liquidez") / 1e3, "pvp": n("P/VP"),
        "dy12": n("Dividend Yield"), "dy12med": n("Dividend Yield") / 12,
        "pl_mi": n("Valor de Mercado") / n("P/VP").replace(0, math.nan) / 1e6,
        "ativos": n("Qtd de imóveis"), "vol": math.nan, "cotistas": math.nan,
        "tx_gestao": math.nan, "tx_adm": math.nan,
    })


def ranquear_fiis(df: pd.DataFrame) -> dict:
    P = FIIS
    d = df.copy()
    d["segmento"] = d["setor"].map(SEGMENTO_FII).fillna("Fiagro / infra / não classificado")
    d = d[d["liq_mil"] * 1e3 >= P["liquidez_min"]]
    motivos = {
        "sem P/VP ou patrimônio": int((d["pvp"].isna() | d["pl_mi"].isna()).sum()),
        f"P/VP < {P['pvp_min']} (possível estresse)": int((d["pvp"] < P["pvp_min"]).sum()),
        f"P/VP > {P['pvp_max']}": int((d["pvp"] > P["pvp_max"]).sum()),
        "não pagou rendimento em 12m": int((d["dy12"].fillna(0) <= 0).sum()),
        f"DY 12m > {P['dy_max']}% (provável não recorrente)": int((d["dy12"] > P["dy_max"]).sum()),
        f"patrimônio < R$ {P['pl_min_mi']} mi": int((d["pl_mi"] < P["pl_min_mi"]).sum()),
        f"menos de {P['cotistas_min']} cotistas": int((d["cotistas"] < P["cotistas_min"]).sum()),
    }
    d = d[d["pvp"].between(P["pvp_min"], P["pvp_max"]) & (d["dy12"] > 0) &
          (d["dy12"] <= P["dy_max"]) & (d["pl_mi"] >= P["pl_min_mi"]) &
          ((d["cotistas"] >= P["cotistas_min"]) | d["cotistas"].isna())]
    d["taxa"] = d[["tx_gestao", "tx_adm"]].fillna(0).sum(axis=1).replace(0, math.nan)
    d.loc[d["taxa"] > 3, "taxa"] = math.nan          # % de performance mal lida

    segs = {}
    for seg, g in d.groupby("segmento"):
        g = g.copy()
        g["p_dy12"] = percentil(g["dy12"])
        g["p_pvp"] = percentil(g["pvp"], False)
        g["p_liquidez"] = percentil(g["liq_mil"].map(math.log))
        g["p_volatilidade"] = percentil(g["vol"], False)
        g["p_patrimonio"] = percentil(g["pl_mi"].map(math.log))
        g["p_taxa"] = percentil(g["taxa"], False)
        pesos = dict(P["pesos"])
        if seg in SEGMENTO_FII_SEM_IMOVEIS:
            pesos.pop("ativos")
        else:
            g["p_ativos"] = percentil(g["ativos"])
        g["nota"] = sum(g["p_" + k] * w for k, w in pesos.items()) / sum(pesos.values())
        g = g.sort_values("nota", ascending=False)

        def alertas(r):
            a = []
            if r["pvp"] > 1.1: a.append("negocia acima do valor patrimonial")
            if r["pvp"] < 0.7: a.append("desconto forte: investigar o motivo")
            if r["dy12"] > 16: a.append("DY alto: checar recorrência")
            if seg not in SEGMENTO_FII_SEM_IMOVEIS and (r["ativos"] or 0) <= 2:
                a.append("pouca diversificação (1-2 imóveis)")
            return a
        f = lambda v: None if v is None or (isinstance(v, float) and math.isnan(v)) else round(float(v), 2)
        segs[seg] = {"n": int(len(g)), "top": [{
            "papel": r["papel"], "setor_fonte": r["setor"], "nota": round(r["nota"], 1),
            "cot": f(r["cot"]), "pvp": f(r["pvp"]), "dy12": f(r["dy12"]),
            "liq_mi": round(r["liq_mil"] / 1e3, 2), "pl_mi": int(r["pl_mi"]),
            "ativos": None if seg in SEGMENTO_FII_SEM_IMOVEIS else f(r["ativos"]),
            "vol": f(r["vol"]), "cotistas": None if pd.isna(r["cotistas"]) else int(r["cotistas"]), "taxa": f(r["taxa"]),
            "alertas": alertas(r),
        } for _, r in g.head(TOP_N).iterrows()]}
    ordem = ["Papel (CRI / recebíveis)", "Logística e industrial", "Lajes corporativas",
             "Shoppings", "Híbrido / renda urbana", "Fundo de fundos",
             "Desenvolvimento / outros", "Fiagro / infra / não classificado"]
    return {"universo": int(len(d)), "excluidos": motivos,
            "segmentos": {k: segs[k] for k in ordem if k in segs}}


# ============================================================================
# FUNDOS DE INVESTIMENTO (CVM)
# ============================================================================
CVM = "https://dados.cvm.gov.br/dados/FI"
EXT = re.compile(r"S&P|SP 500|GLOBA|BDR|AMERICAN|NASDAQ|EXTERIOR|\bIE\b|DÓLAR|USD|WORLD|"
                 r"MUNDO|INTERNACIONAL|ASI[ÁA]T|EUROP|JAP[ÃA]O|CHINA", re.I)
PJ = re.compile(r"INSTITUI|CORPORAT|EMPRESA|INSTITUCIONAL|PREFEITURA|PODER P[ÚU]BLICO|RPPS|PREVIDENCI", re.I)


INFLACAO = re.compile(r"IPCA|IMA-?B|INFLA|IGP-?M", re.I)


def categoria_fundo(cl: str, anb: str, nome: str, bench: str = "") -> str:
    anb = anb or ""
    bench = bench if isinstance(bench, str) else ""
    if cl == "Cambial": return "Cambial"
    if "Exterior" in anb or (cl in ("Ações", "Multimercado") and EXT.search(nome)):
        return "Investimento no exterior"
    if cl == "Ações": return "Ações Brasil"
    if cl == "Multimercado": return "Multimercado"
    if "Duração Baixa" in anb or "Simples" in anb: return "RF baixa duração (pós/DI)"
    if "Crédito Livre" in anb: return "RF crédito privado"
    if INFLACAO.search(bench) or INFLACAO.search(nome or ""): return "RF inflação (IPCA)"
    return "RF soberano / grau de inv."


def _zip_csv(url: str, **kw) -> dict[str, pd.DataFrame]:
    import requests
    r = requests.get(url, headers=HEADERS, timeout=300)
    r.raise_for_status()
    z = zipfile.ZipFile(io.BytesIO(r.content))
    return {n: pd.read_csv(z.open(n), sep=";", encoding="latin-1", low_memory=False, **kw)
            for n in z.namelist()}


def baixar_e_ranquear_fundos() -> dict:
    import requests
    P = FUNDOS
    print("  Fundos: cadastro CVM…")
    cad = _zip_csv(f"{CVM}/CAD/DADOS/registro_fundo_classe.zip", dtype=str)
    rc, rf = cad["registro_classe.csv"], cad["registro_fundo.csv"]
    rc["Patrimonio_Liquido"] = pd.to_numeric(rc["Patrimonio_Liquido"], errors="coerce")
    c = rc[(rc["Tipo_Classe"] == "Classes de Cotas de Fundos FIF") &
           (rc["Situacao"] == "Em Funcionamento Normal") &
           (rc["Forma_Condominio"] == "Aberto") & (rc["Exclusivo"] != "S") &
           (rc["Publico_Alvo"] == "Público Geral") &
           rc["Classificacao"].isin(["Renda Fixa", "Ações", "Multimercado", "Cambial"]) &
           ~rc["Classificacao_Anbima"].fillna("").str.startswith("Previd") &
           (rc["Patrimonio_Liquido"] >= P["pl_min"])].copy()
    c["cnpj"] = c["CNPJ_Classe"].str.zfill(14).str.replace(
        r"^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$", r"\1.\2.\3/\4-\5", regex=True)
    c = c.merge(rf[["ID_Registro_Fundo", "Gestor"]], on="ID_Registro_Fundo", how="left")
    alvo = set(c["cnpj"])

    hoje = dt.date.today()
    meses = [(hoje.replace(day=1) - pd.DateOffset(months=k)).strftime("%Y%m")
             for k in range(P["meses"], -1, -1)]
    partes = []
    for m in meses:
        print(f"  Fundos: cotas {m}…")
        try:
            d = list(_zip_csv(f"{CVM}/DOC/INF_DIARIO/DADOS/inf_diario_fi_{m}.zip",
                              dtype={"CNPJ_FUNDO_CLASSE": str, "ID_SUBCLASSE": str}).values())[0]
        except Exception as e:
            print("    aviso:", e); continue
        d = d[d["CNPJ_FUNDO_CLASSE"].isin(alvo) & d["ID_SUBCLASSE"].isna()]
        partes.append(d[["CNPJ_FUNDO_CLASSE", "DT_COMPTC", "VL_QUOTA", "VL_PATRIM_LIQ", "NR_COTST"]])
    cot = pd.concat(partes)
    cot["DT_COMPTC"] = pd.to_datetime(cot["DT_COMPTC"])
    fim = cot["DT_COMPTC"].max()
    ini = fim - pd.DateOffset(months=12)

    print("  Fundos: CDI (Banco Central)…")
    u = ("https://api.bcb.gov.br/dados/serie/bcdata.sgs.12/dados?formato=json"
         f"&dataInicial={ini:%d/%m/%Y}&dataFinal={fim:%d/%m/%Y}")
    cdi = pd.DataFrame(requests.get(u, timeout=60).json())
    cdi["data"] = pd.to_datetime(cdi["data"], dayfirst=True)
    cdi12 = (1 + cdi.loc[(cdi["data"] > ini) & (cdi["data"] <= fim), "valor"].astype(float) / 100).prod() - 1

    linhas = []
    for cnpj, s in cot.sort_values("DT_COMPTC").groupby("CNPJ_FUNDO_CLASSE"):
        s = s[s["VL_QUOTA"] > 0]
        if s.empty or s["DT_COMPTC"].iloc[-1] < fim - pd.Timedelta(days=10): continue
        if s["DT_COMPTC"].iloc[0] > ini + pd.Timedelta(days=3): continue
        last = s.iloc[-1]
        if last["NR_COTST"] < P["cotistas_min"]: continue
        def em(d):
            x = s[s["DT_COMPTC"] <= d]
            return x.iloc[-1] if len(x) else s.iloc[0]
        q12, q6 = em(ini), em(fim - pd.DateOffset(months=6))
        w = s[s["DT_COMPTC"] >= q12["DT_COMPTC"]]["VL_QUOTA"].values
        g = w[1:] / w[:-1]
        if ((g > 1.2) | (g < 0.7)).any(): continue          # quebra de cota / erro
        lr = pd.Series(g).map(math.log)
        vol = lr.std() * math.sqrt(252)
        mdd = (pd.Series(w) / pd.Series(w).cummax() - 1).min()
        linhas.append(dict(cnpj=cnpj, r12=last["VL_QUOTA"] / q12["VL_QUOTA"] - 1,
                           r6=last["VL_QUOTA"] / q6["VL_QUOTA"] - 1, vol=vol, mdd=mdd,
                           pl=last["VL_PATRIM_LIQ"], cot=int(last["NR_COTST"])))
    m = pd.DataFrame(linhas).merge(
        c.assign(Indicador_Desempenho=c["Indicador_Desempenho"] if "Indicador_Desempenho" in c else "")[
            ["cnpj", "Denominacao_Social", "Classificacao", "Classificacao_Anbima", "Gestor", "Indicador_Desempenho"]],
        on="cnpj")
    m = m[~m["Classificacao_Anbima"].fillna("").str.contains("Mono|FMP|Fechados")]
    m = m[~m["Denominacao_Social"].str.contains(PJ)]
    m["cat"] = [categoria_fundo(a, b, n, i) for a, b, n, i in
                zip(m["Classificacao"], m["Classificacao_Anbima"], m["Denominacao_Social"], m["Indicador_Desempenho"])]
    # multimercado com volatilidade < 1% a.a. se comporta como renda fixa/CDI: sai do grupo para não distorcer a comparação
    excl_mm = int(((m["cat"] == "Multimercado") & (m["vol"] < 0.01)).sum())
    m = m[~((m["cat"] == "Multimercado") & (m["vol"] < 0.01))]
    m["sharpe"] = (m["r12"] - cdi12) / m["vol"].clip(lower=P["vol_piso"])
    cats = {}
    for cat, g in m.groupby("cat"):
        g = g.copy()
        g["nota"] = (P["pesos"]["sharpe"] * percentil(g["sharpe"]) +
                     P["pesos"]["ret12"] * percentil(g["r12"]) +
                     P["pesos"]["mdd"] * percentil(g["mdd"]) +
                     P["pesos"]["pl"] * percentil(g["pl"].map(math.log)))
        g = g.sort_values("nota", ascending=False).head(TOP_N)
        cats[cat] = {"n": int((m["cat"] == cat).sum()), "top": [
            [r.Denominacao_Social[:70], (r.Gestor or "")[:30], r.cnpj,
             (r.Classificacao_Anbima or "").replace("Renda Fixa", "RF"),
             round(r.r12 * 100, 2), round(r.r6 * 100, 2), round(r.vol * 100, 2),
             round(r.mdd * 100, 2), round(r.sharpe, 2), int(r.pl / 1e6), r.cot, round(r.nota, 1)]
            for r in g.itertuples()]}
    return {"data": f"{fim:%Y-%m-%d}", "cdi12": round(cdi12 * 100, 2), "multimercado_tipo_cdi_excluidos": excl_mm,
            "cols": ["nome", "gestor", "cnpj", "anbima", "ret12", "ret6", "vol", "mdd",
                     "sharpe", "pl_mi", "cotistas", "nota"], "cats": cats}


def fundos_para_dict(fj: dict) -> dict:
    """Converte o formato compacto (listas) em dicionários legíveis."""
    out = {}
    ordem = ["RF baixa duração (pós/DI)", "RF soberano / grau de inv.", "RF inflação (IPCA)",
             "RF soberano / grau de inv. / inflação",
             "RF crédito privado", "Multimercado", "Ações Brasil",
             "Investimento no exterior", "Cambial"]
    for k in ordem:
        if k not in fj["cats"]: continue
        v = fj["cats"][k]
        top = []
        for row in v["top"]:
            r = dict(zip(fj["cols"], row))
            r["pct_cdi"] = round(r["ret12"] / fj["cdi12"] * 100) if fj["cdi12"] else None
            a = []
            if r["mdd"] < -15: a.append("queda máxima > 15% em 12m")
            if r["cotistas"] < 300: a.append("poucos cotistas")
            if "PRIVATE" in r["nome"].upper(): a.append("pode exigir aplicação mínima alta")
            r["alertas"] = a
            top.append(r)
        out[k] = {"n": v["n"], "top": top}
    return {"data": fj["data"], "cdi12": fj["cdi12"], "categorias": out}


# ============================================================================
# SAÍDAS
# ============================================================================
def salvar_excel(res: dict, caminho: Path):
    with pd.ExcelWriter(caminho) as xw:
        if "acoes" in res:
            rows = [dict(setor=s, **{k: v for k, v in r.items() if k not in ("sub", "alertas")},
                         alertas="; ".join(r["alertas"]))
                    for s, v in res["acoes"]["setores"].items() for r in v["top"]]
            pd.DataFrame(rows).to_excel(xw, sheet_name="Ações", index=False)
        if "fiis" in res:
            rows = [dict(segmento=s, **{k: v for k, v in r.items() if k != "alertas"},
                         alertas="; ".join(r["alertas"]))
                    for s, v in res["fiis"]["segmentos"].items() for r in v["top"]]
            pd.DataFrame(rows).to_excel(xw, sheet_name="FIIs", index=False)
        if "fundos" in res:
            rows = [dict(categoria=s, **{k: v for k, v in r.items() if k != "alertas"},
                         alertas="; ".join(r["alertas"]))
                    for s, v in res["fundos"]["categorias"].items() for r in v["top"]]
            pd.DataFrame(rows).to_excel(xw, sheet_name="Fundos", index=False)


def salvar_html(res: dict, caminho: Path):
    """Relatório simples e autossuficiente (abre em qualquer navegador)."""
    def tab(cols, rows):
        h = "".join(f"<th>{c}</th>" for c, _ in cols)
        b = ""
        for i, r in enumerate(rows, 1):
            tds = "".join(f"<td>{'' if r.get(k) is None else r.get(k)}</td>" for _, k in cols)
            al = "<br>".join(r.get("alertas", []))
            b += f"<tr><td>{i}</td>{tds}<td class=a>{al}</td></tr>"
        return f"<table><tr><th>#</th>{h}<th>Alertas</th></tr>{b}</table>"
    parts = [f"<h1>Ranking de investimentos — {res['gerado_em']}</h1>",
             "<p>Triagem por critérios objetivos. Não é recomendação de compra.</p>"]
    if "acoes" in res:
        parts.append("<h2>Ações</h2>")
        cols = [("Ticker", "papel"), ("Nota", "nota"), ("P/L", "pl"), ("P/VP", "pvp"),
                ("DY %", "dy"), ("ROE %", "roe"), ("ROIC %", "roic"),
                ("Dív.Líq/PL", "divliq_pl"), ("Liq. R$ mi/dia", "liq_mi")]
        for s, v in res["acoes"]["setores"].items():
            parts.append(f"<h3>{s} <small>({v['n']} no universo)</small></h3>" + tab(cols, v["top"]))
    if "fiis" in res:
        parts.append("<h2>FIIs</h2>")
        cols = [("Ticker", "papel"), ("Nota", "nota"), ("P/VP", "pvp"), ("DY 12m %", "dy12"),
                ("Liq. R$ mi/dia", "liq_mi"), ("PL R$ mi", "pl_mi"), ("Imóveis", "ativos"),
                ("Vol.", "vol"), ("Taxa % a.a.", "taxa")]
        for s, v in res["fiis"]["segmentos"].items():
            parts.append(f"<h3>{s} <small>({v['n']})</small></h3>" + tab(cols, v["top"]))
    if "fundos" in res:
        parts.append(f"<h2>Fundos (CDI 12m: {res['fundos']['cdi12']}%)</h2>")
        cols = [("Fundo", "nome"), ("Gestor", "gestor"), ("CNPJ", "cnpj"), ("Nota", "nota"),
                ("Ret. 12m %", "ret12"), ("% CDI", "pct_cdi"), ("Vol. %", "vol"),
                ("Queda máx. %", "mdd"), ("Sharpe", "sharpe"), ("PL R$ mi", "pl_mi")]
        for s, v in res["fundos"]["categorias"].items():
            parts.append(f"<h3>{s} <small>({v['n']})</small></h3>" + tab(cols, v["top"]))
    css = ("body{font-family:system-ui,sans-serif;margin:24px;color:#222}"
           "table{border-collapse:collapse;font-size:13px;margin-bottom:18px}"
           "td,th{border-bottom:1px solid #ddd;padding:4px 8px;text-align:right}"
           "td:nth-child(2),th:nth-child(2){text-align:left}.a{color:#a05a00;text-align:left;font-size:11px}")
    caminho.write_text(f"<!DOCTYPE html><meta charset=utf-8><title>Ranking</title>"
                       f"<style>{css}</style>{''.join(parts)}", encoding="utf-8")


# ============================================================================
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--so", nargs="*", default=["acoes", "fiis", "fundos"])
    ap.add_argument("--offline", help="pasta com acoes.csv, fiis.csv, fundos_top.json")
    ap.add_argument("--saida", default="saida")
    a = ap.parse_args()

    out = Path(a.saida); out.mkdir(exist_ok=True)
    res = {"gerado_em": dt.date.today().isoformat()}
    if "acoes" in a.so:
        print("Ações…")
        df = pd.read_csv(Path(a.offline) / "acoes.csv", sep=";") if a.offline else baixar_acoes()
        res["acoes"] = ranquear_acoes(df)
    if "fiis" in a.so:
        print("FIIs…")
        df = pd.read_csv(Path(a.offline) / "fiis.csv", sep=";") if a.offline else baixar_fiis()
        res["fiis"] = ranquear_fiis(df)
    if "fundos" in a.so:
        print("Fundos…")
        fj = json.loads((Path(a.offline) / "fundos_top.json").read_text("utf-8")) \
            if a.offline else baixar_e_ranquear_fundos()
        res["fundos"] = fundos_para_dict(fj)

    (out / "resultado.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), "utf-8")
    salvar_excel(res, out / f"ranking_{res['gerado_em']}.xlsx")
    salvar_html(res, out / f"ranking_{res['gerado_em']}.html")
    print(f"Pronto: {out.resolve()}")


if __name__ == "__main__":
    main()
