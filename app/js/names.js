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

/** Aplica la unificación sobre el estado. Devuelve cuántos valores cambiaron. */
export function unifyNames(S) {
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
