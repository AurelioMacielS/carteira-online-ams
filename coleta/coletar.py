"""Coleta mensal dos dados brutos (ações, FIIs, fundos) para a pasta dados/.

Usa as funções de download do ranking_investimentos.py. Cada fonte é independente:
se uma falhar (site fora do ar ou bloqueando), o arquivo do mês anterior é mantido
e o status registra isso, para a página avisar que aquele dado não foi atualizado.
"""
import datetime as dt
import json
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import ranking_investimentos as R  # noqa: E402

DADOS = Path(__file__).resolve().parent.parent / "dados"
status_path = DADOS / "status.json"
status = json.loads(status_path.read_text("utf-8")) if status_path.exists() else {}
hoje = dt.date.today().isoformat()


def tentar(nome, fn):
    try:
        info = fn() or {}
        status[nome] = {"ok": True, "data": hoje, **info}
        print(f"[ok] {nome}")
    except Exception as e:  # mantém o arquivo anterior
        traceback.print_exc()
        anterior = status.get(nome, {}).get("data", "desconhecida")
        status[nome] = {"ok": False, "data": anterior, "erro": str(e)[:200]}
        print(f"[falhou] {nome}: {e} (mantido o dado de {anterior})")


def acoes():
    df = R.baixar_acoes()
    if len(df) < 150:
        raise RuntimeError(f"tabela de ações incompleta ({len(df)} linhas)")
    (DADOS / "externo").mkdir(exist_ok=True)
    df.to_csv(DADOS / "externo" / "acoes_fundamentus.csv", sep=";", index=False)


def fiis():
    df = R.baixar_fiis()
    if len(df) < 80:
        raise RuntimeError(f"tabela de FIIs incompleta ({len(df)} linhas)")
    (DADOS / "externo").mkdir(exist_ok=True)
    df.to_csv(DADOS / "externo" / "fiis_fonte.csv", sep=";", index=False)
    # sem cotistas = veio do plano B (Fundamentus); cotistas e taxa são completados pela CVM no ranking
    return {"fonte": "Fundamentus (plano B)" if df["cotistas"].isna().all() else "Funds Explorer"}


def fundos():
    fj = R.baixar_e_ranquear_fundos()
    (DADOS / "fundos_top.json").write_text(json.dumps(fj, ensure_ascii=False), "utf-8")


tentar("acoes", acoes)
tentar("fiis", fiis)
# fundos: calculados em Node pelo motor ponto no tempo (coleta/montar_mes.mjs), o mesmo do backtest
status_path.write_text(json.dumps(status, ensure_ascii=False, indent=1), "utf-8")
