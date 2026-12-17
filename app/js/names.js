// Unifica los nombres de marca (anunciante / cliente) y los códigos PQ.
// «1xBET», «1XBET» y «1xbet» son la misma marca; también «RiyadhAir» y «RIYADH AIR»
// o «CÍVITAS» y «CIVITAS»: se comparan sin mayúsculas, tildes, espacios ni signos.
// Todas las variantes pasan a escribirse igual: en mayúsculas, con la separación en palabras
// de la variante más legible (la que tiene más palabras; a igualdad, la más frecuente).
import { norm } from "./util.js";

const tidy = s => String(s).replace(/\s+/g, " ").trim();
const words = s => tidy(s).split(/[\s\-–·.,/&]+/).filter(Boolean).length;

/** Devuelve {clave → nombre canónico} a partir de todos los valores vistos. */
export function canonMap(values) {
  const seen = new Map();          // clave -> Map(variante -> nº de veces)
  for (const v of values) {
    if (v == null || typeof v !== "string" || !tidy(v)) continue;
    const k = norm(v); if (!k) continue;
    const m = seen.get(k) || new Map(); seen.set(k, m);
    const t = tidy(v); m.set(t, (m.get(t) || 0) + 1);
  }
  const out = new Map();
  for (const [k, m] of seen) {
    const best = [...m.entries()].sort((a, b) => words(b[0]) - words(a[0]) || b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    out.set(k, best.toLocaleUpperCase("es-ES"));
  }
  return out;
}

/** Aplica la unificación sobre el estado (marcas, PQ y nombres de archivo). Devuelve cuántos valores cambiaron. */
export function unifyNames(S, temporada) {
  return unifyBrands(S) + standardizeFileNames(S, temporada);
}

function unifyBrands(S) {
  const recs = S.records || [], goles = S.goles || [];
  const map = canonMap([...recs.map(r => r.anunciante), ...goles.map(g => g.anunciante), ...goles.map(g => g.cliente)]);
  let n = 0;
  const fix = (o, f) => {
    const v = o[f]; if (v == null || typeof v !== "string") return;
    const c = map.get(norm(v)) ?? (tidy(v) || null);
    if (c !== v) { o[f] = c; n++; }
  };
  for (const r of recs) {
    fix(r, "anunciante");
    if (typeof r.pq === "string") { const p = tidy(r.pq).toUpperCase() || null; if (p !== r.pq) { r.pq = p; n++; } }
  }
  for (const g of goles) { fix(g, "anunciante"); fix(g, "cliente"); }
  return n;
}

// ------------------------------------------------------------------ temporadas y nombres de archivo
const pad = n => String(n).padStart(2, "0");
/** '2627' es válida si la segunda pareja es la primera + 1. */
export const temporadaValida = t => /^\d{4}$/.test(String(t || "")) && (+String(t).slice(0, 2) + 1) % 100 === +String(t).slice(2);
export const nombreTemporada = t => temporadaValida(t) ? `20${t.slice(0, 2)} / 20${t.slice(2)}` : String(t || "");
export const siguienteTemporada = t => pad((+t.slice(0, 2) + 1) % 100) + pad((+t.slice(2) + 1) % 100);
/** Temporada de una fecha: empieza el 1 de julio. */
export const temporadaDeFecha = (aa, mm) => { const a = mm >= 7 ? aa : (aa + 99) % 100; return pad(a) + pad((a + 1) % 100); };

// Postplay con el nombre original: 260815.Alaves-Getafe_J1_NACIONAL_TM_IK.xlsx
const PP_OLD = /^(\d{2})(\d{2})\d{2}\.(.+)_J(\d+)_([^_]+)_TM_IK\.(xlsx|xls)$/i;
// Estáticos de la J1 con el nombre antiguo: Estaticos Jornada 1.xlsx
const EST_OLD = /^est[aá]ticos\s+jornada\s+(\d+)\.(xlsx|xls)$/i;

/** Temporada que indica el nombre de un archivo, o null si el nombre no la dice.
 *  POSTPLAY_2627_… · ESTATICOS_2627_… · LaLiga_EA_Esports_J2_2627.xlsx · 260815.Alaves-… (por la fecha) */
export function temporadaDeArchivo(name) {
  const n = String(name || "");
  let m = n.match(/^(?:POSTPLAY|ESTATICOS)_(\d{4})_/i) || n.match(/_(\d{4})\.(?:xlsx|xls)$/i);
  if (m && temporadaValida(m[1])) return m[1];
  m = n.match(PP_OLD);
  if (m) return temporadaDeFecha(+m[1], +m[2]);
  return null;
}

/** Nombre estándar para guardar el archivo:
 *  260815.Alaves-Getafe_J1_NACIONAL_TM_IK.xlsx → POSTPLAY_2627_LIGA_J1_Alaves-Getafe_NACIONAL.xlsx
 *  Estaticos Jornada 1.xlsx                    → ESTATICOS_2627_LIGA_J1.xlsx (con la temporada elegida)
 *  Cualquier otro nombre se queda igual. */
export function nombreEstandar(name, temporada) {
  const n = String(name || "");
  let m = n.match(PP_OLD);
  // los equipos tal cual, salvo letras que llegan codificadas: Coru#U00f1a → Coruña
  if (m) return `POSTPLAY_${temporadaDeFecha(+m[1], +m[2])}_LIGA_J${m[4]}_${m[3].replace(/#U([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))}_${m[5]}.${m[6].toLowerCase()}`;
  m = n.match(EST_OLD);
  if (m && temporadaValida(temporada)) return `ESTATICOS_${temporada}_LIGA_J${m[1]}.${m[2].toLowerCase()}`;
  return n;
}

/** Pasa al nombre estándar los archivos ya guardados (registros, audiencias e historial). Devuelve cuántos cambió. */
export function standardizeFileNames(S, temporada) {
  const ren = new Map();
  const fix = o => { if (o && typeof o.archivo === "string") { const s = nombreEstandar(o.archivo, temporada); if (s !== o.archivo) { ren.set(o.archivo, s); o.archivo = s; } } };
  (S.records || []).forEach(fix); (S.audiencias || []).forEach(fix);
  if (ren.size) for (const l of S.logC || []) {
    let d = String(l.descripcion || "");
    for (const [a, b] of ren) if (d.includes(a)) d = d.split(a).join(b);
    l.descripcion = d;
  }
  return ren.size;
}
