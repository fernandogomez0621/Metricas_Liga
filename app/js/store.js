// Estado de la aplicación y persistencia.
// - Con servidor (Docker): el estado se guarda en el servidor y lo comparte todo el equipo.
// - Sin servidor (por ejemplo, abierto como artefacto): se guarda en este navegador (localStorage).
import { now, toast } from "./util.js";
import * as api from "./api.js";
import { unifyNames, temporadaValida } from "./names.js";

const STORE_KEY = "metrica-liga.v1";
let MASTERS = null, DEMO = null;
let mode = "local", version = 0, conflict = false;
// Temporada: la app trabaja con una a la vez. Cada temporada tiene sus propios datos y su configuración.
const TEMP_KEY = "geca-liga-ads.temporada";
let temporada = "2627", temporadas = [], temporadaHoy = null;
export const getTemporada = () => temporada;
/** [{temporada:'2627', nombre:'2026/2027', registros, version}] */
export const getTemporadas = () => temporadas;
export const getTemporadaHoy = () => temporadaHoy;
/** "server" si los datos se comparten en el servidor; "local" si solo están en este navegador. */
export const storeMode = () => mode;

/** Estado único y mutable. Se modifica en el sitio para que los imports sigan apuntando a él. */
export const S = {};

const blank = () => ({
  records: [],        // presencias: vallas (Segundos), Momentum, Estático
  audiencias: [],     // filas de Kantar por partido / canal / público
  goles: [],
  insitu: {},         // "jornada|partido" -> {led, est}
  validadas: { NACIONAL: [], INTERNACIONAL: [] },
  logA: [], logC: [],
  config: { emitido: "TV" },   // columna con la que se valora: Emitido TV u Emitido TM
  masters: JSON.parse(JSON.stringify(MASTERS)),
  seq: 1,
});

let unifiedOnLoad = 0;
function replace(obj) { for (const k of Object.keys(S)) delete S[k]; Object.assign(S, blank(), obj); unifiedOnLoad = unifyNames(S, temporada); sortRecords(); }

async function refreshTemporadas() {
  try { const r = await api.getTemporadas(); if (r.ok) { temporadas = r.body.temporadas || []; temporadaHoy = r.body.actual || null; return r.body; } } catch (e) { }
  return null;
}

/** Carga los datos de una temporada del servidor. Si la temporada aún no existe, se crea vacía con la
 *  configuración (canales, soportes, equipos, públicos) de `prevMasters`; el calendario queda vacío. */
async function loadSeason(t, prevMasters, prevConfig) {
  const r = await api.getState(t);
  if (!r.ok) throw new Error(r.body.detail || "error " + r.status);
  temporada = t; version = r.body.version || 0; conflict = false;
  if (r.body.state && r.body.state.records) { replace(r.body.state); if (unifiedOnLoad) persist(); return "server"; }
  const hayDatos = temporadas.some(x => x.version > 0 && x.temporada !== t);
  if (!hayDatos && !prevMasters) {   // instalación nueva: se siembra con el ejemplo
    replace(DEMO ? JSON.parse(JSON.stringify(DEMO)) : {});
    await saveNow(); return "server-demo";
  }
  const masters = JSON.parse(JSON.stringify(prevMasters || MASTERS)); masters.partidos = [];
  replace(prevConfig ? { masters, config: JSON.parse(JSON.stringify(prevConfig)) } : { masters });
  logChange("crearTemporada", `Temporada ${t} creada con la configuración de la anterior; calendario vacío`);
  await saveNow(); return "server-new";
}

/** Cambia de temporada: guarda lo pendiente y carga la otra. */
export async function switchTemporada(t) {
  if (!temporadaValida(t) || t === temporada) return;
  await flush();
  if (mode !== "server") {
    temporada = t;
    try { localStorage.setItem(TEMP_KEY, t); const raw = localStorage.getItem(STORE_KEY + "." + t); replace(raw ? JSON.parse(raw) : { masters: { ...JSON.parse(JSON.stringify(S.masters)), partidos: [] } }); } catch (e) { }
    return "local";
  }
  const prevMasters = JSON.parse(JSON.stringify(S.masters)), prevConfig = S.config;
  const res = await loadSeason(t, prevMasters, prevConfig);
  try { localStorage.setItem(TEMP_KEY, t); } catch (e) { }
  await refreshTemporadas();
  return res;
}

export async function initStore() {
  const [m, d] = await Promise.all([
    fetch("data/masters.json").then(r => r.json()),
    fetch("data/demo.json").then(r => r.ok ? r.json() : null).catch(() => null),
  ]);
  MASTERS = m; DEMO = d;
  if (await api.available()) {
    let detail = "";
    try {
      const info = await refreshTemporadas();
      if (!info) throw new Error("no se pudo leer la lista de temporadas");
      mode = "server";
      let saved = null; try { saved = localStorage.getItem(TEMP_KEY); } catch (e) { }
      const conDatos = temporadas.filter(x => x.version > 0).map(x => x.temporada);
      // la elegida la última vez; si no, la de hoy; si no, la última con datos; si no, la inicial
      const t = [saved, temporadaHoy].find(x => x && conDatos.includes(x)) || conDatos.at(-1) || info.inicial || "2627";
      const res = await loadSeason(t);
      await refreshTemporadas();
      return res;
    } catch (e) { detail = e.message; }
    // hay servidor pero no se pudo leer la base de datos: no se trabaja a ciegas en el navegador
    throw new Error(`El servidor no pudo leer los datos (${detail}). Revisa la conexión con SQL Server y recarga la página.`);
  }
  try {
    const t = localStorage.getItem(TEMP_KEY); if (temporadaValida(t)) temporada = t;
    const raw = localStorage.getItem(STORE_KEY + "." + temporada) || (temporada === "2627" ? localStorage.getItem(STORE_KEY) : null);
    if (raw) { const o = JSON.parse(raw); if (o && o.records) { replace(o); return "saved"; } }
  } catch (e) { /* almacenamiento no disponible */ }
  temporadas = [{ temporada, nombre: temporada, version: 1 }];
  replace(DEMO ? JSON.parse(JSON.stringify(DEMO)) : {});
  return DEMO ? "demo" : "empty";
}

async function saveNow() {
  if (mode !== "server") {
    try { localStorage.setItem(STORE_KEY + "." + temporada, JSON.stringify(S)); }
    catch (e) { toast("El navegador no tiene espacio para guardar tantos datos: usa la app instalada en el servidor"); }
    return;
  }
  if (conflict) return;
  try {
    const r = await api.putState(S, version, temporada);
    if (r.ok) version = r.body.version;
    else if (r.status === 409) { conflict = true; toast("Otra persona guardó cambios. Recarga la página para trabajar sobre la versión actual."); }
    else toast("No se pudo guardar en el servidor (" + (r.body.detail || r.status) + ")");
  } catch (e) { toast("No se pudo guardar en el servidor: " + e.message); }
}

let timer = null, inflight = null;
export function persist() {
  unifyNames(S, temporada);          // marcas escritas distinto (1xBET / 1XBET) y nombres de archivo estándar antes de guardar
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; inflight = saveNow().finally(() => { inflight = null; }); }, mode === "server" ? 800 : 300);
}

/** Guarda ya los cambios pendientes (antes de consultar las tablas desde el servidor). */
export async function flush() {
  if (timer) { clearTimeout(timer); timer = null; await saveNow(); }
  else if (inflight) await inflight;
}

const TIPO_ORDEN = { Segundos: 0, Momentum: 1, "Estático": 2 };
/** Orden por defecto: jornada, partido, feed nacional primero, tipo y anunciante. */
export function sortRecords() {
  unifyNames(S, temporada);
  S.records.sort((a, b) => (a.jornada - b.jornada) || String(a.partido).localeCompare(String(b.partido)) ||
    ((a.feed === "NACIONAL" ? 0 : 1) - (b.feed === "NACIONAL" ? 0 : 1)) || String(a.feed).localeCompare(String(b.feed)) ||
    ((TIPO_ORDEN[a.tipoEntrada] ?? 9) - (TIPO_ORDEN[b.tipoEntrada] ?? 9)) || String(a.anunciante).localeCompare(String(b.anunciante), "es"));
}

export const resetDemo = () => { replace(DEMO ? JSON.parse(JSON.stringify(DEMO)) : {}); persist(); };
export const resetEmpty = () => { replace({}); persist(); };
export const nextId = () => S.seq++;

export function logChange(ope, descripcion) {
  const t = now();
  S.logC.unshift({ club: "Equipo interno", dia: t.dia, hora: t.hora, usuario: "Usuario del prototipo", email: "—", ope, descripcion });
}
export function logAccess(anunciante) {
  const t = now();
  S.logA.unshift({ anunciante, dia: t.dia, hora: t.hora, usuario: "Usuario del prototipo", email: "—", ip: "—" });
}
