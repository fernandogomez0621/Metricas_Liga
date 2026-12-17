"""Consultas del Acceso cliente (GECA LIGA ADS).

Cada vista es una consulta fija y parametrizada sobre las tablas GLA_* de GECAIKLAN.
El navegador solo envía el nombre de la vista y los valores de los parámetros: nunca SQL.

- `cuerpo`  : la consulta con variables @parametro (es la que se muestra como "parametrizada").
- Ejecución : en SQL Server se antepone un bloque DECLARE @x TIPO = %(x)s; y pymssql pasa los valores.
              Así lo que se muestra es exactamente lo que se ejecuta.
- `ejecutada`: el mismo texto con los valores ya puestos (para copiarlo en DBeaver).
"""
import re

NV = "NVARCHAR(400)"
TEMP = "NVARCHAR(10)"
INT = "INT"

# Medidas que se pueden pedir en la evolución (lista cerrada: el nombre nunca viene del navegador tal cual)
MEDIDAS = {
    "ctto": ("ctto_tm", "Ctto. TM"),
    "emitidoTM": ("emitido_tm", "Emitido TM"),
    "emitidoTV": ("emitido_tv", "Emitido TV"),
}

VALIDADAS = """  AND (@solo_validadas = 0 OR EXISTS (
        SELECT 1 FROM dbo.GLA_VALIDACIONES AS v
        WHERE v.temporada = s.temporada
          AND v.jornada = CAST(s.jornada AS NVARCHAR(20))
          AND v.grupo = CASE WHEN s.feed = 'NACIONAL' THEN 'NACIONAL' ELSE 'INTERNACIONAL' END))"""

COLUMNAS_TABLA = """SELECT s.feed            AS feed,
       s.anunciante      AS anunciante,
       s.pq              AS pq,
       s.jornada         AS jornada,
       s.partido         AS partido,
       s.soporte         AS soporte,
       s.tipo_entrada    AS tipo_entrada,
       s.tipo_momentum   AS tipo,
       SUM(COALESCE(s.ctto_tm, 0))    AS ctto_tm,
       SUM(COALESCE(s.emitido_tm, 0)) AS emitido_tm,
       SUM(COALESCE(s.emitido_tv, 0)) AS emitido_tv
FROM dbo.GLA_SEGUNDOS AS s"""

AGRUPAR_TABLA = "GROUP BY s.feed, s.anunciante, s.pq, s.jornada, s.partido, s.soporte, s.tipo_entrada, s.tipo_momentum"

BUSCAR = """  AND (@buscar IS NULL
       OR s.feed LIKE @buscar OR s.anunciante LIKE @buscar OR s.partido LIKE @buscar
       OR s.soporte LIKE @buscar OR s.tipo_entrada LIKE @buscar OR s.tipo_momentum LIKE @buscar)"""

VISTAS = {
    # Lista de clientes (PQ) con datos: solo para el selector de la vista previa interna
    "clientes": {
        "params": [("temporada", TEMP), ("solo_validadas", INT)],
        "cuerpo": f"""SELECT s.pq AS pq, MAX(s.jornada) AS ultima_jornada, COUNT(*) AS registros
FROM dbo.GLA_SEGUNDOS AS s
WHERE s.temporada = @temporada
  AND s.pq IS NOT NULL
{VALIDADAS}
GROUP BY s.pq
ORDER BY s.pq;""",
    },
    # Valores disponibles para los desplegables del cliente
    "opciones": {
        "params": [("temporada", TEMP), ("club", NV), ("solo_validadas", INT)],
        "cuerpo": f"""SELECT DISTINCT s.jornada, s.partido, s.equipo_local, s.equipo_visitante, s.feed,
       s.anunciante, s.soporte, s.tipo_entrada, s.tipo_momentum AS tipo
FROM dbo.GLA_SEGUNDOS AS s
WHERE s.temporada = @temporada
  AND s.pq = @club
{VALIDADAS}
ORDER BY s.jornada, s.partido;""",
    },
    # Datos Jornada: por defecto la última jornada cargada del cliente
    "jornada": {
        "params": [("temporada", TEMP), ("club", NV), ("jornada", INT), ("feed", NV), ("anunciante", NV), ("soporte", NV),
                   ("tipo_entrada", NV), ("tipo", NV), ("buscar", NV), ("solo_validadas", INT)],
        "cuerpo": f"""{COLUMNAS_TABLA}
WHERE s.temporada = @temporada
  AND s.pq = @club
  AND s.jornada = @jornada
  AND (@feed IS NULL OR s.feed = @feed)
  AND (@anunciante IS NULL OR s.anunciante = @anunciante)
  AND (@soporte IS NULL OR s.soporte = @soporte)
  AND (@tipo_entrada IS NULL OR s.tipo_entrada = @tipo_entrada)
  AND (@tipo IS NULL OR s.tipo_momentum = @tipo)
{BUSCAR}
{VALIDADAS}
{AGRUPAR_TABLA}
ORDER BY CASE WHEN s.feed = 'NACIONAL' THEN 0 ELSE 1 END, s.feed, s.anunciante, s.soporte, s.tipo_entrada;""",
    },
    # Acumulado: por defecto todo lo disponible; se puede acotar de jornada a jornada, partido, marca…
    "acumulado": {
        "params": [("temporada", TEMP), ("club", NV), ("jornada_desde", INT), ("jornada_hasta", INT), ("partido", NV), ("feed", NV),
                   ("anunciante", NV), ("soporte", NV), ("tipo_entrada", NV), ("tipo", NV), ("buscar", NV),
                   ("solo_validadas", INT)],
        "cuerpo": f"""{COLUMNAS_TABLA}
WHERE s.temporada = @temporada
  AND s.pq = @club
  AND (@jornada_desde IS NULL OR s.jornada >= @jornada_desde)
  AND (@jornada_hasta IS NULL OR s.jornada <= @jornada_hasta)
  AND (@partido IS NULL OR s.partido = @partido)
  AND (@feed IS NULL OR s.feed = @feed)
  AND (@anunciante IS NULL OR s.anunciante = @anunciante)
  AND (@soporte IS NULL OR s.soporte = @soporte)
  AND (@tipo_entrada IS NULL OR s.tipo_entrada = @tipo_entrada)
  AND (@tipo IS NULL OR s.tipo_momentum = @tipo)
{BUSCAR}
{VALIDADAS}
{AGRUPAR_TABLA}
ORDER BY s.jornada, s.partido, CASE WHEN s.feed = 'NACIONAL' THEN 0 ELSE 1 END, s.feed, s.anunciante, s.soporte;""",
    },
    # Histórico: búsqueda a la carta (feed, anunciante, jornada, local, visitante, soporte)
    "historico": {
        "params": [("temporada", TEMP), ("club", NV), ("feed", NV), ("anunciante", NV), ("jornada", INT), ("local", NV),
                   ("visitante", NV), ("soporte", NV), ("solo_validadas", INT)],
        "cuerpo": f"""{COLUMNAS_TABLA}
WHERE s.temporada = @temporada
  AND s.pq = @club
  AND (@feed IS NULL OR s.feed = @feed)
  AND (@anunciante IS NULL OR s.anunciante = @anunciante)
  AND (@jornada IS NULL OR s.jornada = @jornada)
  AND (@local IS NULL OR s.equipo_local = @local)
  AND (@visitante IS NULL OR s.equipo_visitante = @visitante)
  AND (@soporte IS NULL OR s.soporte = @soporte)
{VALIDADAS}
{AGRUPAR_TABLA}
ORDER BY s.jornada, s.partido, CASE WHEN s.feed = 'NACIONAL' THEN 0 ELSE 1 END, s.feed, s.anunciante, s.soporte;""",
    },
    # Evolución patrocinadores: segundos por jornada de un anunciante (las medidas se eligen en pantalla)
    "evolucion": {
        "params": [("temporada", TEMP), ("club", NV), ("anunciante", NV), ("feed", NV), ("soporte", NV), ("solo_validadas", INT)],
        "cuerpo": f"""SELECT s.jornada AS jornada,
{{medidas}}
FROM dbo.GLA_SEGUNDOS AS s
WHERE s.temporada = @temporada
  AND s.pq = @club
  AND (@anunciante IS NULL OR s.anunciante = @anunciante)
  AND (@feed IS NULL OR s.feed = @feed)
  AND (@soporte IS NULL OR s.soporte = @soporte)
{VALIDADAS}
GROUP BY s.jornada
ORDER BY s.jornada;""",
    },
}


class ErrorConsulta(ValueError):
    pass


def _valor(v, tipo):
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if tipo == INT:
        try:
            f = float(v)
        except (TypeError, ValueError):
            raise ErrorConsulta(f"Valor no numérico: {v!r}")
        if not f.is_integer():
            raise ErrorConsulta(f"Valor no entero: {v!r}")
        return int(f)
    return str(v).strip()[:400]


def literal(v):
    if v is None:
        return "NULL"
    if isinstance(v, int):
        return str(v)
    return "N'" + str(v).replace("'", "''") + "'"


def preparar(vista: str, params: dict):
    """Devuelve dict con cuerpo, parámetros tipados y los dos textos (parametrizada / ejecutada)."""
    if vista not in VISTAS:
        raise ErrorConsulta(f"Vista desconocida: {vista}")
    spec = VISTAS[vista]
    params = params or {}
    valores = {}
    for nombre, tipo in spec["params"]:
        v = params.get(nombre)
        if nombre == "solo_validadas":
            v = 0 if v in (0, "0", False) else 1
        elif nombre == "buscar" and v not in (None, ""):
            v = "%" + str(v).strip()[:100] + "%"
        valores[nombre] = _valor(v, tipo)
    if not valores.get("temporada") or not re.fullmatch(r"\d{4}", valores["temporada"]):
        raise ErrorConsulta("Falta la temporada (p. ej. 2627)")
    if "club" in valores and not valores["club"]:
        raise ErrorConsulta("Falta el cliente (PQ)")
    if vista == "jornada" and valores["jornada"] is None:
        raise ErrorConsulta("Falta la jornada")

    cuerpo = spec["cuerpo"]
    columnas_medida = []
    if vista == "evolucion":
        pedidas = [m for m in (params.get("medidas") or []) if m in MEDIDAS] or list(MEDIDAS)
        pedidas = [m for m in MEDIDAS if m in pedidas]           # orden fijo
        columnas_medida = pedidas
        lineas = [f"       SUM(COALESCE(s.{MEDIDAS[m][0]}, 0)) AS {MEDIDAS[m][0]}" for m in pedidas]
        cuerpo = cuerpo.replace("{medidas}", ",\n".join(lineas))

    firma = "\n".join(f"--   @{n:<15} {t}" for n, t in spec["params"])
    parametrizada = f"-- Vista: {vista}\n-- Parámetros:\n{firma}\n{cuerpo}"
    declare = "\n".join(f"DECLARE @{n} {t} = {literal(valores[n])};" for n, t in spec["params"])
    ejecutada = f"USE GECAIKLAN;\n{declare}\n\n{cuerpo}"
    return {"vista": vista, "spec": spec, "valores": valores, "cuerpo": cuerpo, "medidas": columnas_medida,
            "parametrizada": parametrizada, "ejecutada": ejecutada}


def ejecutar(prep: dict, conn, dialect="mssql"):
    cur = conn.cursor()
    if dialect == "sqlite":
        sql = prep["cuerpo"].replace("dbo.", "")
        cur.execute(sql, prep["valores"])                       # sqlite admite @nombre como parámetro
    else:
        declare = "\n".join(f"DECLARE @{n} {t} = %({n})s;" for n, t in prep["spec"]["params"])
        cur.execute(f"SET NOCOUNT ON;\n{declare}\n{prep['cuerpo']}", prep["valores"])
    nombres = [d[0] for d in cur.description]
    filas = [dict(zip(nombres, r)) for r in cur.fetchall()]
    return nombres, filas

