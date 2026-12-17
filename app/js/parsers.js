// Lectura de los tres tipos de Excel. Cada lector devuelve datos limpios y una lista de avisos;
// no toca el estado (eso lo hace upload.js).
import { S } from "./store.js";
import { norm, clean, isNum, uniq } from "./util.js";
import { feedName, anunciante, soporteOf, canalOf, findPartido } from "./masters.js";

const XLSX = () => window.XLSX;
const rowsOf = (wb, sheet) => XLSX().utils.sheet_to_json(wb.Sheets[sheet ?? wb.SheetNames[0]], { header: 1, raw: true, defval: null, blankrows: true });

/** Busca en todas las hojas la fila de títulos que contiene las columnas pedidas (comparadas sin mayúsculas ni tildes).
 *  Devuelve { sheet, rows, header } o null. Sirve para libros con una hoja de listas delante de la de datos. */
function findTable(wb, needed, maxScan = 15) {
  const want = needed.map(norm);
  for (const sheet of wb.SheetNames) {
    const rows = rowsOf(wb, sheet);
    for (let i = 0; i < Math.min(rows.length, maxScan); i++) {
      const h = (rows[i] || []).map(norm);
      if (want.every(w => h.includes(w))) return { sheet, rows: rows.slice(i), header: rows[i] };
    }
  }
  return null;
}
const colIdx = letters => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

export async function readWorkbook(file) {
  const buf = await file.arrayBuffer();
  return XLSX().read(buf, { type: "array", cellFormula: true, cellDates: false });
}

/**
 * Postplay (Newevents): una fila por anunciante con Hired TV Time (contratado),
 * Broad TM Time (Emitido TM) y Output Seconds LIVE (Emitido TV), más tablas GOALS y MOMENTUMS.
 * Las columnas se localizan por su título porque no siempre están en la misma posición.
 */
export function parsePostplay(name, wb) {
  const out = { records: [], goles: [], issues: [], partido: null, feed: null };
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = rowsOf(wb);
  // local y visitante: los dos primeros textos de la fila 1 (la columna del visitante varía entre archivos: E1, F1…)
  const teams = (rows[0] || []).map(clean).filter(v => typeof v === "string" && v);
  const local = teams[0] || null, visit = teams[1] || null;
  out.feed = feedName(rows[3]?.[1]);
  const jm = name.match(/_J(\d+)_/); const jornada = jm ? +jm[1] : null;
  const p = findPartido(local, visit, jornada);
  if (!p) { out.issues.push(`Partido no encontrado: ${local} - ${visit} (jornada ${jornada ?? "?"})`); return out; }
  out.partido = p.partido;

  const hdr = (rows[3] || []).map(norm);
  const col = (t, d) => { const i = hdr.indexOf(norm(t)); return i >= 0 ? i : d; };
  const iD = col("Hired TV Time", 3), iE = col("Broad TM Time", 4), iH = col("Output Seconds LIVE", null);
  const base = { jornada: p.jornada, competicion: p.competicion, partido: p.partido, local: p.local, visitante: p.visitante, fecha: p.fecha, feed: out.feed, archivo: name };

  const outputLive = (r, ri) => {
    if (iH == null) return null;
    if (isNum(r[iH])) return r[iH];
    const f = String(ws[XLSX().utils.encode_cell({ r: ri, c: iH })]?.f || "").replace(/\s/g, "");
    const m = f.match(/^SUM\(([A-Z]+)\d+:([A-Z]+)\d+\)$/i);
    if (!m) return null;
    let s = 0; for (let c = colIdx(m[1].toUpperCase()); c <= colIdx(m[2].toUpperCase()); c++) if (isNum(r[c])) s += r[c];
    return s;
  };

  const pqOf = {};
  let section = "seg";
  // columnas de las tablas GOALS y MOMENTUMS: se leen de su fila de títulos (ADVERTISER, MINUTE, RESULT,
  // MOMENTUM, DURACIÓN) porque cambian de posición entre archivos; si no hay títulos, posiciones clásicas.
  let G = { min: 3, res: 4, tipo: 5 }, M = { min: 3, tipo: 5, dur: 6 };
  const headerIdx = (r, name) => r.findIndex(v => norm(v) === norm(name));
  const durOf = (r, i) => {
    const m = String(r[i] ?? "").match(/^\s*(\d+)\s*(\(s\))?\s*$/i);
    if (m) return +m[1];
    const any = r.map(v => String(v ?? "").match(/^\s*(\d+)\s*\(s\)\s*$/i)).find(Boolean);   // "12 (s)" en otra columna
    return any ? +any[1] : null;
  };
  for (let ri = 4; ri < rows.length; ri++) {
    const r = rows[ri] || [], b = clean(r[1]);
    if (b === "MATCH COMMENTS") { section = "com"; continue; }
    if (section === "com") continue;   // dentro de MATCH COMMENTS hay otra fila "MOMENTUMS" que no es la tabla
    if (b === "GOALS") { section = "gol"; continue; }
    if (b === "MOMENTUMS") { section = "mom"; continue; }
    if (section === "seg" && b && isNum(r[iE])) {
      const an = anunciante(b); pqOf[norm(an)] = clean(r[2]);
      out.records.push({ ...base, anunciante: an, pq: clean(r[2]), soporte: "UTV", tipoEntrada: "Segundos", tipoMomentum: null, minuto: null,
        ctto: isNum(r[iD]) ? r[iD] : 0, emitidoTM: r[iE], emitidoTV: outputLive(r, ri) });
    } else if (section === "gol" && b === "ADVERTISER") {
      const min = headerIdx(r, "MINUTE"), res = headerIdx(r, "RESULT");
      G = { min: min >= 0 ? min : 3, res: res >= 0 ? res : 4, tipo: null };
    } else if (section === "gol" && b) {
      const an = anunciante(b);
      // el tipo (GOL / PENALTI) no tiene título: es la celda con ese texto
      const tipo = G.tipo != null ? clean(r[G.tipo]) : (r.map(clean).find(v => typeof v === "string" && /^(GOL|PENALTI|PENALTY)/i.test(v)) || null);
      out.goles.push({ tipo: tipo || "GOL", cliente: pqOf[norm(an)] || null, anunciante: an, competicion: p.competicion, jornada: p.jornada,
        partido: p.partido, local: p.local, visitante: p.visitante, fecha: p.fecha, feed: out.feed, minuto: clean(r[G.min]),
        resultado: String(clean(r[G.res]) ?? "").replace(/^="?|"$/g, "") });
    } else if (section === "mom" && b === "ADVERTISER") {
      const min = headerIdx(r, "MINUTE"), tipo = headerIdx(r, "MOMENTUM"), dur = headerIdx(r, "DURACIÓN");
      M = { min: min >= 0 ? min : 3, tipo: tipo >= 0 ? tipo : 5, dur: dur >= 0 ? dur : 6 };
    } else if (section === "mom" && b) {
      const s = durOf(r, M.dur);
      if (s == null) { out.issues.push(`Momentum sin duración: ${b} ${clean(r[M.min]) ?? ""}`); continue; }
      const an = anunciante(b);
      out.records.push({ ...base, anunciante: an, pq: pqOf[norm(an)] || null, soporte: "UTV", tipoEntrada: "Momentum", tipoMomentum: clean(r[M.tipo]),
        minuto: clean(r[M.min]), ctto: 0, emitidoTM: s, emitidoTV: s });
    }
  }
  return out;
}

/** Excel de estáticos de la jornada: una fila por soporte, anunciante y feed con "Tiempo en segundos". */
export function parseEstaticos(name, wb) {
  const out = { records: [], issues: [] };
  // La hoja de datos puede no ser la primera (p. ej. una hoja «LISTA» con los desplegables delante).
  const t = findTable(wb, ["Anunciante", "Tiempo en segundos", "Equipo Local", "Equipo Visitante"]);
  if (!t) { out.issues.push(`No encuentro en ninguna hoja la tabla de estáticos (columnas Jornada, Equipo Local, Equipo Visitante, Soporte, Cliente, Anunciante, Tiempo en segundos…). Hojas del archivo: ${wb.SheetNames.join(", ")}.`); return out; }
  const rows = t.rows;
  // Títulos comparados sin mayúsculas ni tildes: «ANUNCIANTE» o «Tiempo en Segundos» también valen.
  const CANON = ["Jornada", "Competición", "Partido", "Equipo Local", "Equipo Visitante", "Feed", "Soporte", "Sub Soporte - 1", "Sub Soporte - 2",
    "Cliente", "Anunciante", "Nombre archivo", "Presencias", "Tiempo en horas", "Tiempo en segundos", "Incidencias", "Anotaciones"];
  const byNorm = new Map(CANON.map(c => [norm(c), c]));
  const H = (t.header || []).map(h => byNorm.get(norm(h)) || clean(h));
  for (let i = 1; i < rows.length; i++) {
    const d = {}; H.forEach((h, j) => { if (h) d[h] = clean(rows[i][j]); });
    if (!d["Anunciante"]) continue;
    const secs = d["Tiempo en segundos"];
    if (!isNum(secs)) { out.issues.push(`Fila ${i + 1}: ${d["Partido"]} ${d["Anunciante"]} sin segundos (${secs ?? "vacío"}${d["Anotaciones"] ? " · " + d["Anotaciones"] : ""})`); continue; }
    const p = findPartido(d["Equipo Local"], d["Equipo Visitante"], d["Jornada"]);
    if (!p) { out.issues.push(`Fila ${i + 1}: partido no encontrado ${d["Equipo Local"]} - ${d["Equipo Visitante"]}`); continue; }
    const sop = soporteOf(d["Soporte"]);
    if (!sop) out.issues.push(`Fila ${i + 1}: soporte "${d["Soporte"]}" sin coeficiente en la tabla Soportes`);
    out.records.push({ jornada: p.jornada, competicion: p.competicion, partido: p.partido, local: p.local, visitante: p.visitante, fecha: p.fecha,
      feed: feedName(d["Feed"]), anunciante: anunciante(d["Anunciante"]), pq: d["Cliente"], soporte: sop ? sop.soporte : d["Soporte"],
      sub1: d["Sub Soporte - 1"], sub2: d["Sub Soporte - 2"], tipoEntrada: "Estático", tipoMomentum: null, minuto: null, ctto: null,
      emitidoTM: secs, emitidoTV: secs, comMP: d["Incidencias"] || null, comCliente: d["Anotaciones"] || null, archivo: name });
  }
  return out;
}

/** Audiencias en el formato de la tabla Audiencias (Partido, Canal, Público, AM % Hogar, Aud. Hogar…). */
export function parseAudiencias(name, wb) {
  const out = { rows: [], issues: [] };
  const rows = rowsOf(wb), H = (rows[0] || []).map(norm);
  const g = (r, k) => { const i = H.indexOf(norm(k)); return i >= 0 ? clean(r[i]) : null; };
  if (H.indexOf(norm("AM % Hogar")) < 0) { out.issues.push("No reconozco las columnas. Se espera el formato de la tabla Audiencias (Partido, Canal, Público, AM % Hogar, Aud. Hogar…)."); return out; }
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]; if (!r || g(r, "Jornada") == null) continue;
    const j = +g(r, "Jornada"), partido = g(r, "Partido");
    const p = S.masters.partidos.find(x => x.jornada === j && norm(x.partido) === norm(partido)) || findPartido(g(r, "Local"), g(r, "Visitante"), j);
    if (!p) { out.issues.push(`Fila ${i + 1}: partido ${partido} (J${j}) no está en la tabla Partidos`); continue; }
    out.rows.push({ competicion: p.competicion, jornada: j, partido: p.partido, local: p.local, visitante: p.visitante, canal: g(r, "Canal"), tipoCanal: g(r, "Tipo Canal"),
      publico: +g(r, "Público"), cuota: g(r, "Cuota Pant. %"), amHogar: g(r, "AM % Hogar"), audHogar: g(r, "Aud. Hogar") });
    if (!canalOf(g(r, "Canal"))) out.issues.push(`Canal "${g(r, "Canal")}" no está en la tabla Canales: sus filas no se valoran`);
  }
  out.issues = uniq(out.issues);
  return out;
}

/* ------------------------------------------------------------------------------------------
 * Audiencias Kantar en formato original (hoja "Programas"): filas por emisión con
 * Título · Descripción ("LOCAL-VISITANTE") · Cadena · Fecha … y bloques por target
 * (Ind. 4+, Ind. 16+, con y sin invitados) con AM(000), AM% y Cuota.
 * Se usan los bloques "sin invitados" de Ind. 4+ e Ind. 16+.
 * ------------------------------------------------------------------------------------------ */
export function isKantarWorkbook(wb) {
  const rows = rowsOf(wb).slice(0, 10).map(r => (r || []).map(norm));
  return rows.some(r => r.includes(norm("Descripción")) && r.includes(norm("Cadena")) && r.includes(norm("AM(000)")));
}

/** Busca el partido del calendario a partir de "LOCAL-VISITANTE" (o local y visitante sueltos). */
export function matchPartido(desc, jornada, local, visit) {
  let L = local, V = visit;
  if (!L || !V) {
    const parts = String(desc || "").split("-").map(x => x.trim()).filter(Boolean);
    for (let i = 1; i < parts.length && !(L && V && findPartido(L, V, null)); i++) { L = parts.slice(0, i).join("-"); V = parts.slice(i).join("-"); }
  }
  const p = findPartido(L, V, jornada) || findPartido(L, V, null);
  return { p, local: L, visit: V, otraJornada: p && jornada && p.jornada !== jornada };
}

const fmtFecha = v => {
  if (v == null) return null;
  if (typeof v === "number") { const d = XLSX().SSF.parse_date_code(v); return d ? `${String(d.d).padStart(2, "0")}-${String(d.m).padStart(2, "0")}-${d.y}` : String(v); }
  const iso = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}-${iso[2]}-${iso[1]}`;
  return String(v).replace(/\//g, "-").slice(0, 10);
};

export function parseKantar(name, wb, ambito = "ESPAÑA") {
  const out = { rows: [], issues: [] };
  const rows = rowsOf(wb);
  const hi = rows.findIndex((r, i) => i < 10 && (r || []).map(norm).includes(norm("Descripción")));
  if (hi < 0) { out.issues.push("No encuentro la fila de títulos (Título, Descripción, Cadena…)."); return out; }
  // "Targets" e "Invitados" pueden venir en celdas combinadas (solo la primera columna del bloque tiene el texto):
  // se rellena hacia la derecha para saber a qué bloque pertenece cada columna.
  const fill = row => { let last = ""; return (row || []).map(v => { const t = String(v ?? "").trim(); if (t) last = t; return last; }); };
  const H = rows[hi].map(norm), T = fill(rows[hi - 1]), INV = fill(rows[hi - 2]).map(v => v.toLowerCase());
  const col = k => H.indexOf(norm(k));
  const iDesc = col("Descripción"), iCad = col("Cadena"), iFecha = col("Fecha"), iTit = col("Título");
  const block = target => {
    const idx = k => H.findIndex((h, i) => h === norm(k) && T[i] === target && (!INV[i] || INV[i] === "sin invitados"));
    return { am000: idx("AM(000)"), am: idx("AM%"), cuota: idx("Cuota") };
  };
  const B = { 4: block("Ind. 4+"), 16: block("Ind. 16+") };
  if (B[4].am < 0 && B[16].am < 0) { out.issues.push("No encuentro los bloques Ind. 4+ / Ind. 16+ con AM%."); return out; }
  const jm = name.match(/_J(\d+)_/i); const jornada = jm ? +jm[1] : null;
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i] || []; const desc = clean(r[iDesc]);
    if (!desc || norm(r[iTit]) === "TOTAL") continue;
    const m = matchPartido(desc, jornada);
    if (!m.p) { out.issues.push(`Fila ${i + 1}: el partido "${desc}" no está en el calendario (pestaña Partidos). Añádelo allí y vuelve a cargar el archivo.`); continue; }
    if (m.otraJornada) out.issues.push(`Fila ${i + 1}: "${desc}" no es de la jornada ${jornada}; se asigna a su jornada del calendario (J${m.p.jornada})`);
    const canal = clean(r[iCad]);
    if (ambito === "ESPAÑA" && !canalOf(canal)) out.issues.push(`Canal "${canal}" no está en la tabla Canales: sus filas no se valoran`);
    for (const pub of [4, 16]) {
      const b = B[pub]; if (b.am < 0 || !isNum(r[b.am])) continue;
      out.rows.push({ ambito, competicion: m.p.competicion, jornada: m.p.jornada, partido: m.p.partido, local: m.p.local, visitante: m.p.visitante,
        fecha: fmtFecha(r[iFecha]) || m.p.fecha, canal, tipoCanal: canalOf(canal)?.tipo || null, publico: pub,
        cuota: isNum(r[b.cuota]) ? r[b.cuota] : null, amHogar: r[b.am], audHogar: isNum(r[b.am000]) ? Math.round(r[b.am000] * 1000) : null,
        origen: "Kantar Excel", archivo: name });
    }
  }
  out.issues = uniq(out.issues);
  return out;
}

/** Filas devueltas por la consulta SQL de audiencias (mismo contenido que el Excel de Kantar). */
export function mapSqlAudiencias(sqlRows) {
  const out = { rows: [], issues: [] };
  const g = (r, k) => { const key = Object.keys(r).find(x => norm(x) === norm(k)); return key ? r[key] : null; };
  for (const r of sqlRows) {
    const m = matchPartido(g(r, "partido"), null, clean(g(r, "local")), clean(g(r, "visitante")));
    if (!m.p) { out.issues.push(`El partido "${g(r, "partido")}" (${g(r, "fecha")}) no está en el calendario (pestaña Partidos). Añádelo allí y vuelve a consultar.`); continue; }
    const canal = clean(g(r, "cadena"));
    if (!canalOf(canal)) out.issues.push(`Canal "${canal}" no está en la tabla Canales: sus filas no se valoran`);
    for (const pub of [4, 16]) {
      const am = g(r, `Ind. ${pub}+ AM%`); if (!isNum(am)) continue;
      const miles = g(r, `Ind. ${pub}+ AM(000)`);
      out.rows.push({ ambito: "ESPAÑA", competicion: m.p.competicion, jornada: m.p.jornada, partido: m.p.partido, local: m.p.local, visitante: m.p.visitante,
        fecha: fmtFecha(g(r, "fecha")) || m.p.fecha, canal, tipoCanal: canalOf(canal)?.tipo || null, publico: pub,
        cuota: g(r, `Ind. ${pub}+ Cuota`), amHogar: am, audHogar: isNum(miles) ? Math.round(miles * 1000) : null, origen: "Base de datos", archivo: "SQL" });
    }
  }
  out.issues = uniq(out.issues);
  return out;
}
