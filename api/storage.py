"""Almacenamiento de los datos de la app en tablas GLA_* de SQL Server (base GECAIKLAN).

La interfaz trabaja con un único "estado" (JSON). Aquí se reparte en tablas legibles desde
DBeaver o Power BI y se vuelve a montar al leer:

  GLA_SEGUNDOS      presencias (vallas, momentums, estáticos)       ← guardado incremental por fila
  GLA_AUDIENCIAS    audiencias Kantar por partido, canal y público  ← guardado incremental por fila
  GLA_GOLES         goles patrocinados                              ← guardado incremental por fila
  GLA_CANALES, GLA_SOPORTES, GLA_PUBLICOS, GLA_EQUIPOS, GLA_PARTIDOS    configuración (se reescribe)
  GLA_VALIDACIONES, GLA_INSITU                                       jornadas validadas y asistencias
  GLA_LOG_CAMBIOS, GLA_LOG_ACCESOS                                   historial (solo se añaden filas)
  GLA_ESTADO        versión, ajustes y contador interno

Cada tabla tiene columnas tipadas para los campos conocidos y una columna `extra` (JSON) con
cualquier otro campo, para no perder nada al leer y escribir.
"""
import datetime as dt
import hashlib
import json

S, T, I, F = "NVARCHAR(400)", "NVARCHAR(MAX)", "INT", "FLOAT"

# (clave JSON, columna, tipo)
SPECS = {
    "GLA_SEGUNDOS": [("jornada", "jornada", I), ("competicion", "competicion", S), ("partido", "partido", S), ("local", "equipo_local", S),
                    ("visitante", "equipo_visitante", S), ("fecha", "fecha", S), ("feed", "feed", S), ("anunciante", "anunciante", S),
                    ("pq", "pq", S), ("soporte", "soporte", S), ("sub1", "subsoporte1", S), ("sub2", "subsoporte2", S),
                    ("tipoEntrada", "tipo_entrada", S), ("tipoMomentum", "tipo_momentum", S), ("minuto", "minuto", S),
                    ("ctto", "ctto_tm", F), ("emitidoTM", "emitido_tm", F), ("emitidoTV", "emitido_tv", F),
                    ("comMP", "comentario_mp", T), ("comCliente", "comentario_cliente", T), ("archivo", "archivo", S)],
    "GLA_AUDIENCIAS": [("ambito", "ambito", S), ("competicion", "competicion", S), ("jornada", "jornada", I), ("partido", "partido", S),
                      ("local", "equipo_local", S), ("visitante", "equipo_visitante", S), ("fecha", "fecha", S), ("canal", "canal", S),
                      ("tipoCanal", "tipo_canal", S), ("publico", "publico", I), ("cuota", "cuota", F), ("amHogar", "am_hogar", F),
                      ("audHogar", "aud_hogar", F), ("origen", "origen", S), ("archivo", "archivo", S)],
    "GLA_GOLES": [("tipo", "tipo", S), ("cliente", "cliente", S), ("anunciante", "anunciante", S), ("competicion", "competicion", S),
                 ("jornada", "jornada", I), ("partido", "partido", S), ("local", "equipo_local", S), ("visitante", "equipo_visitante", S),
                 ("fecha", "fecha", S), ("feed", "feed", S), ("minuto", "minuto", S), ("resultado", "resultado", S)],
    "GLA_CANALES": [("canal", "canal", S), ("abrev", "abreviatura", S), ("tipo", "tipo", S), ("influencia", "influencia", S),
                   ("cgrpN", "cgrp_nacional", F), ("cgrpR", "cgrp_regional", F), ("fCasa", "f_casa", F), ("fTotal", "f_total", F)],
    "GLA_SOPORTES": [("soporte", "soporte", S), ("abrev", "abreviatura", S), ("desc", "descripcion", T), ("coef", "coef_tamano", F)],
    "GLA_PUBLICOS": [("publico", "publico", I), ("universo", "universo", F)],
    "GLA_EQUIPOS": [("nombre", "nombre", S), ("corto", "nombre_corto", S), ("siglas", "siglas", S), ("estadio", "estadio", S),
                   ("capacidad", "capacidad", F), ("socios", "socios", F)],
    "GLA_PARTIDOS": [("competicion", "competicion", S), ("jornada", "jornada", I), ("fecha", "fecha", S), ("dia", "dia", S),
                    ("partido", "partido", S), ("local", "equipo_local", S), ("visitante", "equipo_visitante", S)],
    "GLA_VALIDACIONES": [("grupo", "grupo", S), ("jornada", "jornada", S)],
    "GLA_INSITU": [("jornada", "jornada", I), ("partido", "partido", S), ("led", "asistencia_led", F), ("est", "asistencia_estaticos", F)],
    "GLA_LOG_CAMBIOS": [("club", "club", S), ("dia", "dia", S), ("hora", "hora", S), ("usuario", "usuario", S), ("email", "email", S),
                       ("ope", "operacion", S), ("descripcion", "descripcion", T)],
    "GLA_LOG_ACCESOS": [("anunciante", "anunciante", S), ("dia", "dia", S), ("hora", "hora", S), ("usuario", "usuario", S),
                       ("email", "email", S), ("ip", "ip", S)],
}
INCREMENTAL = {"GLA_SEGUNDOS": "records", "GLA_AUDIENCIAS": "audiencias", "GLA_GOLES": "goles"}
MASTERS = {"GLA_CANALES": "canales", "GLA_SOPORTES": "soportes", "GLA_PUBLICOS": "publicos", "GLA_EQUIPOS": "equipos", "GLA_PARTIDOS": "partidos"}
LOGS = {"GLA_LOG_CAMBIOS": "logC", "GLA_LOG_ACCESOS": "logA"}   # la interfaz añade las entradas nuevas al principio


# ------------------------------------------------------------------ normalización y conversión
def _canon_value(v):
    if isinstance(v, float) and v.is_integer():
        return int(v)
    return v


def canon(row: dict) -> dict:
    """Forma canónica de una fila: sin vacíos y con 90.0 → 90 (para comparar sin falsos cambios)."""
    return {k: _canon_value(v) for k, v in row.items() if v is not None and v != "" and k != "id"}


def row_hash(row: dict) -> str:
    return hashlib.sha1(json.dumps(canon(row), sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")).hexdigest()


def _coerce(v, typ):
    """Devuelve (valor para la columna, ok). Si no encaja en el tipo, ok=False y va a `extra`."""
    if v is None or v == "":
        return None, True
    if typ == I:
        if isinstance(v, bool):
            return None, False
        if isinstance(v, int):
            return v, True
        if isinstance(v, float) and v.is_integer():
            return int(v), True
        return None, False
    if typ == F:
        if isinstance(v, bool):
            return None, False
        if isinstance(v, (int, float)):
            return float(v), True
        return None, False
    if isinstance(v, str):
        return (v, True) if (typ == T or len(v) <= 400) else (None, False)
    return None, False   # número u otro tipo en columna de texto: se guarda tal cual en extra


def to_columns(table: str, row: dict):
    cols, extra = {}, {}
    known = set()
    for key, col, typ in SPECS[table]:
        known.add(key)
        val, ok = _coerce(row.get(key), typ)
        cols[col] = val
        if not ok:
            extra[key] = row.get(key)
    for k, v in row.items():
        if k not in known and k != "id" and v is not None:
            extra[k] = v
    cols["extra"] = json.dumps(extra, ensure_ascii=False, default=str) if extra else None
    return cols


def from_columns(table: str, rec: dict) -> dict:
    row = {}
    for key, col, typ in SPECS[table]:
        v = rec.get(col)
        if v is None:
            continue
        if typ == F:
            v = _canon_value(float(v))
        row[key] = v
    if rec.get("extra"):
        row.update(json.loads(rec["extra"]))
    return row


def uid_of(row: dict) -> str:
    rid = row.get("id")
    return str(int(rid)) if isinstance(rid, (int, float)) and not isinstance(rid, bool) else "h" + row_hash(row)[:30]


# ------------------------------------------------------------------ SQL
def ddl(table: str, dialect: str) -> str:
    cols = [f"{col} {typ}" for _, col, typ in SPECS[table]]
    if table in INCREMENTAL:
        head = ["uid NVARCHAR(64) NOT NULL PRIMARY KEY", "app_id INT NULL"]
        tail = ["extra NVARCHAR(MAX) NULL", "fila_hash CHAR(40) NOT NULL", "actualizado DATETIME2 NULL"]
    else:
        head = ["orden INT NOT NULL"]
        tail = ["extra NVARCHAR(MAX) NULL"]
    body = ", ".join(head + cols + tail)
    if dialect == "sqlite":
        body = body.replace("NVARCHAR(MAX)", "TEXT").replace("DATETIME2", "TEXT")
        return f"CREATE TABLE IF NOT EXISTS {table} ({body})"
    return f"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL CREATE TABLE dbo.{table} ({body})"


ESTADO_DDL = {
    "mssql": "IF OBJECT_ID(N'dbo.GLA_ESTADO', N'U') IS NULL CREATE TABLE dbo.GLA_ESTADO (clave NVARCHAR(100) NOT NULL PRIMARY KEY, valor NVARCHAR(MAX) NULL)",
    "sqlite": "CREATE TABLE IF NOT EXISTS GLA_ESTADO (clave TEXT PRIMARY KEY, valor TEXT)",
}


class Store:
    """Lee y escribe el estado de la app en las tablas GLA_*. `connect` devuelve una conexión DB-API."""

    def __init__(self, connect, dialect="mssql"):
        self.connect, self.dialect = connect, dialect
        self.renamed = []
        self.ph = "?" if dialect == "sqlite" else "%s"

    # --- utilidades
    def _q(self, sql):
        return sql.replace("%s", self.ph)

    def _fetch(self, cur, sql, params=()):
        cur.execute(self._q(sql), params)
        names = [d[0] for d in cur.description]
        return [dict(zip(names, r)) for r in cur.fetchall()]

    def _insert_many(self, cur, table, cols, rows, chunk=200):
        if not rows:
            return
        for i in range(0, len(rows), chunk):
            part = rows[i:i + chunk]
            one = "(" + ", ".join([self.ph] * len(cols)) + ")"
            sql = f"INSERT INTO {table} ({', '.join(cols)}) VALUES " + ", ".join([one] * len(part))
            cur.execute(sql, tuple(v for r in part for v in r))

    def _delete_in(self, cur, table, col, values, chunk=500):
        values = list(values)
        for i in range(0, len(values), chunk):
            part = values[i:i + chunk]
            cur.execute(f"DELETE FROM {table} WHERE {col} IN (" + ", ".join([self.ph] * len(part)) + ")", tuple(part))

    def _get_estado(self, cur):
        return {r["clave"]: r["valor"] for r in self._fetch(cur, "SELECT clave, valor FROM GLA_ESTADO")}

    def _set_estado(self, cur, clave, valor):
        cur.execute(self._q("DELETE FROM GLA_ESTADO WHERE clave = %s"), (clave,))
        cur.execute(self._q("INSERT INTO GLA_ESTADO (clave, valor) VALUES (%s, %s)"), (clave, valor))

    # --- esquema
    def rename_legacy(self, cur):
        """Las tablas se llamaban ML_* (de «Métrica Liga»). Si existen con el nombre antiguo y no con
        el nuevo, se renombran a GLA_* conservando los datos. Devuelve la lista de tablas renombradas."""
        hechas = []
        for t in ["GLA_ESTADO"] + list(SPECS):
            old = "ML_" + t[len("GLA_"):]
            if self.dialect == "sqlite":
                cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN (?, ?)", (old, t))
                names = {r[0] for r in cur.fetchall()}
                if old in names and t not in names:
                    cur.execute(f"ALTER TABLE {old} RENAME TO {t}")
                    hechas.append(f"{old} → {t}")
            else:
                cur.execute(f"SELECT OBJECT_ID(N'dbo.{old}', N'U'), OBJECT_ID(N'dbo.{t}', N'U')")
                o, n = cur.fetchone()
                if o is not None and n is None:
                    cur.execute(f"EXEC sp_rename N'dbo.{old}', N'{t}'")
                    hechas.append(f"{old} → {t}")
        return hechas

    def ensure_schema(self):
        conn = self.connect()
        try:
            cur = conn.cursor()
            self.renamed = self.rename_legacy(cur)
            cur.execute(ESTADO_DDL[self.dialect])
            for t in SPECS:
                cur.execute(ddl(t, self.dialect))
            conn.commit()
        finally:
            conn.close()

    # --- lectura
    def version(self):
        conn = self.connect()
        try:
            est = self._get_estado(conn.cursor())
            return int(est.get("version") or 0)
        finally:
            conn.close()

    def load(self):
        conn = self.connect()
        try:
            cur = conn.cursor()
            est = self._get_estado(cur)
            version = int(est.get("version") or 0)
            if version == 0:
                return {"version": 0, "state": None}
            state = json.loads(est.get("otros") or "{}")
            state["masters"] = state.get("masters") or {}
            for t, key in INCREMENTAL.items():
                rows = []
                for rec in self._fetch(cur, f"SELECT * FROM {t}"):
                    r = from_columns(t, rec)
                    if rec.get("app_id") is not None:
                        r["id"] = int(rec["app_id"])
                    rows.append(r)
                state[key] = rows
            for t, key in MASTERS.items():
                state["masters"][key] = [from_columns(t, rec) for rec in self._fetch(cur, f"SELECT * FROM {t} ORDER BY orden")]
            for t, key in LOGS.items():
                state[key] = [from_columns(t, rec) for rec in self._fetch(cur, f"SELECT * FROM {t} ORDER BY orden DESC")]
            val = {"NACIONAL": [], "INTERNACIONAL": []}
            for rec in self._fetch(cur, "SELECT * FROM GLA_VALIDACIONES ORDER BY orden"):
                j = rec["jornada"]
                val.setdefault(rec["grupo"], []).append(int(j) if str(j).isdigit() else j)
            state["validadas"] = val
            state["insitu"] = {f'{int(r["jornada"])}|{r["partido"]}': {"led": _canon_value(r["asistencia_led"]) if r["asistencia_led"] is not None else None,
                                                                       "est": _canon_value(r["asistencia_estaticos"]) if r["asistencia_estaticos"] is not None else None}
                               for r in self._fetch(cur, "SELECT * FROM GLA_INSITU ORDER BY orden")}
            return {"version": version, "state": state, "updated_at": est.get("actualizado")}
        finally:
            conn.close()

    # --- escritura
    def save(self, state: dict, expected_version: int):
        """Guarda el estado. Devuelve (ok, version). ok=False si otra persona guardó antes (conflicto)."""
        now = dt.datetime.now().replace(microsecond=0)
        conn = self.connect()
        stats = {}
        try:
            cur = conn.cursor()
            est = self._get_estado(cur)
            current = int(est.get("version") or 0)
            if expected_version != current:
                conn.rollback()
                return False, current, stats

            # 1) tablas grandes: solo se escriben las filas nuevas o cambiadas y se borran las que ya no están
            for t, key in INCREMENTAL.items():
                incoming = {}
                for r in state.get(key) or []:
                    incoming[uid_of(r)] = r
                db = {rec["uid"]: rec["fila_hash"] for rec in self._fetch(cur, f"SELECT uid, fila_hash FROM {t}")}
                gone = [u for u in db if u not in incoming]
                changed = [u for u, r in incoming.items() if db.get(u) != row_hash(r)]
                self._delete_in(cur, t, "uid", gone + [u for u in changed if u in db])
                cols = ["uid", "app_id"] + [c for _, c, _ in SPECS[t]] + ["extra", "fila_hash", "actualizado"]
                values = []
                for u in changed:
                    r = incoming[u]; c = to_columns(t, r)
                    rid = r.get("id")
                    app_id = int(rid) if isinstance(rid, (int, float)) and not isinstance(rid, bool) else None
                    values.append([u, app_id] + [c[col] for _, col, _ in SPECS[t]] + [c["extra"], row_hash(r), now])
                self._insert_many(cur, t, cols, values)
                stats[t] = {"borradas": len(gone), "escritas": len(changed), "total": len(incoming)}

            # 2) configuración, validaciones y asistencias: pocas filas, se reescriben
            masters = state.get("masters") or {}
            for t, key in MASTERS.items():
                cur.execute(f"DELETE FROM {t}")
                rows = masters.get(key) or []
                cols = ["orden"] + [c for _, c, _ in SPECS[t]] + ["extra"]
                self._insert_many(cur, t, cols, [[i] + [to_columns(t, r)[c] for c in cols[1:]] for i, r in enumerate(rows)])
            cur.execute("DELETE FROM GLA_VALIDACIONES")
            val_rows = [{"grupo": g, "jornada": str(j)} for g, js in (state.get("validadas") or {}).items() for j in js]
            self._insert_many(cur, "GLA_VALIDACIONES", ["orden", "grupo", "jornada", "extra"], [[i, r["grupo"], r["jornada"], None] for i, r in enumerate(val_rows)])
            cur.execute("DELETE FROM GLA_INSITU")
            ins = []
            for i, (k, v) in enumerate((state.get("insitu") or {}).items()):
                j, _, partido = k.partition("|")
                c = to_columns("GLA_INSITU", {"jornada": int(j) if j.isdigit() else None, "partido": partido, "led": (v or {}).get("led"), "est": (v or {}).get("est")})
                ins.append([i] + [c[col] for _, col, _ in SPECS["GLA_INSITU"]] + [c["extra"]])
            self._insert_many(cur, "GLA_INSITU", ["orden"] + [c for _, c, _ in SPECS["GLA_INSITU"]] + ["extra"], ins)

            # 3) historial: la interfaz pone lo nuevo al principio; solo se añaden las entradas nuevas
            for t, key in LOGS.items():
                entries = state.get(key) or []
                n_db = self._fetch(cur, f"SELECT COUNT(*) AS n FROM {t}")[0]["n"]
                if len(entries) < n_db:   # el historial se vació o se restableció: se reescribe
                    cur.execute(f"DELETE FROM {t}"); n_db = 0
                new = list(reversed(entries[:len(entries) - n_db]))   # de la más antigua a la más reciente
                cols = ["orden"] + [c for _, c, _ in SPECS[t]] + ["extra"]
                self._insert_many(cur, t, cols, [[n_db + i] + [to_columns(t, r)[c] for c in cols[1:]] for i, r in enumerate(new)])

            # 4) el resto del estado (ajustes, contador de ids…) y la versión
            otros = {k: v for k, v in state.items() if k not in set(INCREMENTAL.values()) | set(LOGS.values()) | {"masters", "validadas", "insitu"}}
            self._set_estado(cur, "otros", json.dumps(otros, ensure_ascii=False, default=str))
            self._set_estado(cur, "version", str(current + 1))
            self._set_estado(cur, "actualizado", now.isoformat())
            conn.commit()
            return True, current + 1, stats
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def counts(self):
        conn = self.connect()
        try:
            cur = conn.cursor()
            return {t: self._fetch(cur, f"SELECT COUNT(*) AS n FROM {t}")[0]["n"] for t in SPECS}
        finally:
            conn.close()
