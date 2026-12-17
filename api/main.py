"""GECA LIGA ADS · API

- GET  /api/health              → el servidor responde
- GET  /api/db/test             → prueba la conexión a SQL Server (credenciales en .env)
- POST /api/audiencias/espana   → audiencias Kantar España entre dos fechas (consulta de Daniel)
- GET  /api/state               → datos de la app (compartidos por todo el equipo)
- PUT  /api/state               → guarda los datos (control de versión para no pisar cambios)
- GET  /api/storage             → dónde se guardan los datos y cuántas filas hay
- GET  /api/storage/selftest    → comprueba que se puede escribir en la base de almacenamiento
- POST /api/portal/consulta     → consultas parametrizadas del Acceso cliente (devuelve también el SQL)

Los datos se guardan en tablas GLA_* de SQL Server (base STORAGE_DB, por defecto GECAIKLAN).
Con STORAGE=sqlite en el .env se vuelve al archivo local /data/metrica.db.
"""
import datetime as dt
import decimal
import json
import os
import sqlite3
import threading
import time

import pymssql

from storage import Store
import storage
import portal
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

DB = {
    "server": os.getenv("MSSQL_SERVER", ""),
    "port": int(os.getenv("MSSQL_PORT", "1433")),
    "user": os.getenv("MSSQL_USER", ""),
    "password": os.getenv("MSSQL_PASSWORD", ""),
    "database": os.getenv("MSSQL_DATABASE", "IAGECA"),
}
AUDIENCIAS_DB = os.getenv("AUDIENCIAS_DB", "GECAIKLAN")   # base donde están las vistas EMISW, EMISWT y CADENA_NEW
STORAGE = os.getenv("STORAGE", "mssql").lower()             # mssql (tablas GLA_* en SQL Server) | sqlite (archivo local)
STORAGE_DB = os.getenv("STORAGE_DB", AUDIENCIAS_DB)          # base donde se crean las tablas GLA_*
TEMPORADA_INICIAL = os.getenv("TEMPORADA_INICIAL", "2627")     # temporada de los datos cargados antes de existir las temporadas
DATA_DIR = os.getenv("DATA_DIR", "/data")
STATE_DB = os.path.join(DATA_DIR, "metrica.db")

app = FastAPI(title="GECA LIGA ADS API")
_lock = threading.Lock()


# ------------------------------------------------------------------ SQL Server
def connect():
    if not DB["server"] or not DB["user"]:
        raise RuntimeError("Faltan MSSQL_SERVER / MSSQL_USER en el archivo .env")
    return pymssql.connect(server=DB["server"], port=DB["port"], user=DB["user"], password=DB["password"],
                           database=DB["database"], charset="utf8", login_timeout=10, timeout=120)


def err(e: Exception) -> str:
    """Mensaje de error legible (pymssql devuelve bytes con el detalle repetido)."""
    parts, flat = [], []
    def walk(x):
        if isinstance(x, (tuple, list)):
            for y in x: walk(y)
        else:
            flat.append(x)
    walk(getattr(e, "args", ()) or (str(e),))
    for a in flat:
        if isinstance(a, bytes):
            a = a.decode("utf-8", "replace")
        if isinstance(a, int):
            continue
        for line in str(a).splitlines():
            line = line.strip()
            if line and line not in parts and not line.startswith("DB-Lib error message"):
                parts.append(line)
    return " · ".join(parts) or e.__class__.__name__


def plain(v):
    if isinstance(v, decimal.Decimal):
        return float(v)
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()
    return v


@app.get("/api/health")
def health():
    return {"ok": True, "db_configurado": bool(DB["server"] and DB["user"]), "database": DB["database"]}


@app.get("/api/db/test")
def db_test():
    t0 = time.time()
    try:
        with connect() as conn:
            cur = conn.cursor(as_dict=True)
            cur.execute(
                "SELECT @@SERVERNAME AS servidor, DB_NAME() AS base, SUSER_NAME() AS usuario, "
                "HAS_DBACCESS(%s) AS acceso_aud, HAS_DBACCESS('LINKNUEVOOK') AS acceso_link",
                (AUDIENCIAS_DB,),
            )
            r = cur.fetchone()
        return {"ok": True, "server": r["servidor"] or DB["server"], "database": r["base"], "usuario": r["usuario"],
                "audiencias_db": AUDIENCIAS_DB, "acceso_audiencias_db": r["acceso_aud"] == 1,
                "acceso_linknuevook": r["acceso_link"] == 1, "ms": round((time.time() - t0) * 1000)}
    except Exception as e:  # noqa: BLE001 — se devuelve el mensaje al usuario
        return {"ok": False, "error": err(e), "server": DB["server"], "database": DB["database"]}


AUDIENCIAS_SQL = """
select 'Liga' as competicion,
  categoria = case when CHARINDEX(N'LIGA ESPAÑOLA /', A.nombre)>0 then N'1ª División'
                   when CHARINDEX(N'LIGA ESPAÑOLA 2 D /', A.nombre)>0 then N'2ª División'
                   when CHARINDEX(N'LIGA ESPAÑOLA FEMENINO /', A.nombre)>0 then 'Femenina' else '' end,
  A.fecha,
  SUBSTRING(A.Nombre, CHARINDEX('/', A.nombre)+2, LEN(A.nombre) - 4) as partido,
  TRIM(SUBSTRING(SUBSTRING(A.Nombre, CHARINDEX('/', A.nombre)+2, LEN(A.nombre) - 4), 0,
       CHARINDEX('-', SUBSTRING(A.Nombre, CHARINDEX('/', A.nombre)+2, LEN(A.nombre) - 4)))) as local,
  TRIM(SUBSTRING(SUBSTRING(A.Nombre, CHARINDEX('/', A.nombre)+2, LEN(A.nombre) - 4),
       CHARINDEX('-', SUBSTRING(A.Nombre, CHARINDEX('/', A.nombre)+2, LEN(A.nombre) - 4))+2,
       LEN(SUBSTRING(A.Nombre, CHARINDEX('/', A.nombre)+2, LEN(A.nombre) - 4)))) as visitante,
  B.nombre as cadena,
  ROUND(C.share, 3) as [Ind. 4+ Cuota], ROUND(C.miles, 3) as [Ind. 4+ AM(000)], ROUND(C.rating, 3) as [Ind. 4+ AM%%],
  ROUND(D.share, 3) as [Ind. 16+ Cuota], ROUND(D.miles, 3) as [Ind. 16+ AM(000)], ROUND(D.rating, 3) as [Ind. 16+ AM%%]
from {db}.dbo.emisw A
inner join {db}.dbo.CADENA_NEW B on A.cadena = B.codigo
inner join (select * from {db}.dbo.emiswt where Nivel1='0' and Nivel2='0') C on A.fecha=C.Fecha and A.Ambito=C.Ambito and A.Numemis=C.Numemis
inner join (select * from {db}.dbo.emiswt where Nivel1='6' and Nivel2='8') D on A.fecha=D.Fecha and A.Ambito=D.Ambito and A.Numemis=D.Numemis
where A.ambito='00' and A.fecha >= %s and A.fecha <= %s
  and A.nombre like N'FUTBOL:LIGA ESPAÑOLA%%' and A.nombre not like '%%(D)%%' and A.nombre not like '%%RESUMEN%%'
"""


class Rango(BaseModel):
    desde: dt.date
    hasta: dt.date


@app.post("/api/audiencias/espana")
def audiencias_espana(r: Rango):
    if r.desde > r.hasta:
        raise HTTPException(400, "La fecha inicio debe ser anterior o igual a la fecha fin")
    db = "[" + AUDIENCIAS_DB.replace("]", "") + "]"
    try:
        with connect() as conn:
            cur = conn.cursor(as_dict=True)
            # fechas en formato AAAAMMDD: SQL Server las interpreta igual con cualquier idioma
            cur.execute(AUDIENCIAS_SQL.format(db=db), (r.desde.strftime("%Y%m%d"), r.hasta.strftime("%Y%m%d")))
            rows = [{k: plain(v) for k, v in row.items()} for row in cur.fetchall()]
        return {"ok": True, "rows": rows}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": err(e)}


# ------------------------------------------------------------------ datos compartidos de la app
def state_conn():
    """Archivo SQLite local: almacenamiento anterior (y alternativo con STORAGE=sqlite)."""
    os.makedirs(DATA_DIR, exist_ok=True)
    c = sqlite3.connect(STATE_DB)
    c.execute("create table if not exists state (id integer primary key check (id = 1), version integer not null, data text not null, updated_at text not null)")
    return c


def sqlite_load():
    with state_conn() as c:
        row = c.execute("select version, data, updated_at from state where id = 1").fetchone()
    return {"version": 0, "state": None} if not row else {"version": row[0], "state": json.loads(row[1]), "updated_at": row[2]}


def sqlite_save(state, sent):
    data = json.dumps(state, ensure_ascii=False)
    now = dt.datetime.now().isoformat(timespec="seconds")
    with state_conn() as c:
        row = c.execute("select version from state where id = 1").fetchone()
        current = row[0] if row else 0
        if sent != current:
            return False, current
        c.execute("insert into state (id, version, data, updated_at) values (1, ?, ?, ?) "
                  "on conflict(id) do update set version = excluded.version, data = excluded.data, updated_at = excluded.updated_at",
                  (current + 1, data, now))
    return True, current + 1


def storage_connect():
    if not DB["server"] or not DB["user"]:
        raise RuntimeError("Faltan MSSQL_SERVER / MSSQL_USER en el archivo .env")
    return pymssql.connect(server=DB["server"], port=DB["port"], user=DB["user"], password=DB["password"],
                           database=STORAGE_DB, charset="utf8", login_timeout=10, timeout=300, autocommit=False)


store = Store(storage_connect, dialect="mssql", temporada_inicial=TEMPORADA_INICIAL)
_ready = {"ok": False, "migrado": None}


def ensure_ready():
    """Crea las tablas GLA_* si no existen y, la primera vez, copia los datos del SQLite anterior."""
    if _ready["ok"]:
        return
    store.ensure_schema()
    if not store.any_version() and os.path.exists(STATE_DB):
        old = sqlite_load()
        if old["state"]:
            ok, v, stats = store.save(old["state"], 0, TEMPORADA_INICIAL)
            _ready["migrado"] = {"desde": STATE_DB, "version_sqlite": old["version"], "filas": stats}
    _ready["ok"] = True


def fail(e):
    return JSONResponse({"detail": f"No se pudo acceder a la base de datos {STORAGE_DB}: {err(e)}"}, status_code=503)


def temporada_param(t):
    t = str(t or TEMPORADA_INICIAL).strip()
    if not storage.temporada_valida(t):
        raise HTTPException(400, f"Temporada no válida: {t} (se espera p. ej. 2627)")
    return t


@app.get("/api/temporadas")
def get_temporadas():
    """Temporadas guardadas (GLA_TEMPORADAS) y la que corresponde a la fecha de hoy."""
    hoy = storage.temporada_de_fecha(dt.date.today())
    if STORAGE == "sqlite":
        return {"temporadas": [{**storage.temporada_info(TEMPORADA_INICIAL), "registros": None, "version": None}], "actual": hoy, "inicial": TEMPORADA_INICIAL}
    try:
        with _lock:
            ensure_ready()
            return {"temporadas": store.temporadas(), "actual": hoy, "inicial": TEMPORADA_INICIAL}
    except Exception as e:  # noqa: BLE001
        return fail(e)


@app.get("/api/state")
def get_state(temporada: str = None):
    t = temporada_param(temporada)
    with _lock:
        if STORAGE == "sqlite":
            return sqlite_load()
        try:
            ensure_ready()
            return store.load(t)
        except Exception as e:  # noqa: BLE001
            return fail(e)


@app.put("/api/state")
async def put_state(request: Request):
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("state"), dict):
        raise HTTPException(400, "Formato no válido")
    sent = int(body.get("version") or 0)
    t = temporada_param(body.get("temporada"))
    with _lock:
        if STORAGE == "sqlite":
            ok, version = sqlite_save(body["state"], sent)
            stats = None
        else:
            try:
                ensure_ready()
                ok, version, stats = store.save(body["state"], sent, t)
            except Exception as e:  # noqa: BLE001
                return fail(e)
    if not ok:
        return JSONResponse({"detail": "Otra persona guardó cambios antes", "version": version}, status_code=409)
    return {"ok": True, "version": version, "cambios": stats, "temporada": t}


@app.get("/api/storage")
def storage_info():
    if STORAGE == "sqlite":
        st = sqlite_load()
        return {"backend": "sqlite", "archivo": STATE_DB, "version": st["version"]}
    try:
        with _lock:
            ensure_ready()
            return {"backend": "mssql", "server": DB["server"], "database": STORAGE_DB, "temporadas": store.temporadas(),
                    "tablas": store.counts(), "migracion": _ready["migrado"], "renombradas": store.renamed,
                    "migracion_temporada": store.migracion_temporada}
    except Exception as e:  # noqa: BLE001
        return fail(e)


@app.get("/api/storage/selftest")
def storage_selftest():
    """Escribe y lee una tabla temporal con acentos y símbolos para comprobar permisos y codificación."""
    texto = "Ñandú · ¿Atlético? «comillas» 'simples' €"
    try:
        conn = storage_connect()
        try:
            cur = conn.cursor()
            cur.execute("CREATE TABLE #ml_prueba (t NVARCHAR(100))")
            cur.execute("INSERT INTO #ml_prueba (t) VALUES (%s)", (texto,))
            cur.execute("SELECT t FROM #ml_prueba")
            leido = cur.fetchone()[0]
            cur.execute("SELECT HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'CREATE TABLE')")
            crear = cur.fetchone()[0] == 1
            conn.rollback()
        finally:
            conn.close()
        return {"ok": leido == texto and crear, "database": STORAGE_DB, "texto_igual": leido == texto, "leido": leido, "puede_crear_tablas": crear}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "database": STORAGE_DB, "error": err(e)}


# ------------------------------------------------------------------ Acceso cliente
@app.post("/api/portal/consulta")
async def portal_consulta(request: Request):
    """Ejecuta una de las consultas fijas del Acceso cliente y devuelve filas + SQL parametrizado y ejecutado."""
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "Formato no válido")
    try:
        prep = portal.preparar(str(body.get("vista") or ""), body.get("params") or {})
    except portal.ErrorConsulta as e:
        raise HTTPException(400, str(e))
    base = {"vista": prep["vista"], "database": STORAGE_DB, "sql_parametrizada": prep["parametrizada"],
            "sql_ejecutada": prep["ejecutada"], "medidas": prep["medidas"],
            "parametros": [{"nombre": "@" + n, "tipo": t, "valor": prep["valores"][n]} for n, t in prep["spec"]["params"]]}
    if STORAGE == "sqlite":
        return JSONResponse({**base, "detail": "Con STORAGE=sqlite las tablas GLA_ de GECAIKLAN no se usan: el Acceso cliente necesita STORAGE=mssql."}, status_code=409)
    t0 = time.time()
    try:
        with _lock:
            ensure_ready()
        conn = store.connect()
        try:
            columnas, filas = portal.ejecutar(prep, conn, store.dialect)
        finally:
            conn.close()
    except Exception as e:  # noqa: BLE001
        return JSONResponse({**base, "detail": f"No se pudo consultar {STORAGE_DB}: {err(e)}"}, status_code=503)
    return {**base, "ok": True, "columnas": columnas, "filas": [{k: plain(v) for k, v in f.items()} for f in filas],
            "ms": round((time.time() - t0) * 1000)}
