// Acceso cliente: réplica del boceto «Acceso cliente GECA LIGA ADS» (4 pestañas) y, debajo,
// la consulta SQL parametrizada que usa cada pestaña y la misma consulta con los valores puestos.
// Los datos salen de las tablas GLA_* de GECAIKLAN a través de POST /api/portal/consulta.
import { S, storeMode, flush, getTemporada } from "../store.js";
import { esc, nf0, toast } from "../util.js";
import { caps } from "../bus.js";
import { canExport, exportXlsx } from "../exporter.js";
import * as api from "../api.js";

const TABS = [["jornada", "Datos Jornada"], ["acumulado", "Acumulado"], ["historico", "Histórico"], ["evolucion", "Evolución patrocinadores"]];
const MEDIDAS = [["ctto", "ctto_tm", "Ctto. TM", "#1f6fa8"], ["emitidoTM", "emitido_tm", "Emitido TM", "#2f9e8f"], ["emitidoTV", "emitido_tv", "Emitido TV", "#e8743b"]];
const COLS = [
  { k: "feed", l: "Feed", chip: true }, { k: "anunciante", l: "Anunciante" }, { k: "pq", l: "PQ" }, { k: "jornada", l: "Jornada", num: true },
  { k: "partido", l: "Partido" }, { k: "soporte", l: "Soporte" }, { k: "tipo_entrada", l: "Tipo de entrada", pill: true }, { k: "tipo", l: "Tipo" },
  { k: "ctto_tm", l: "Ctto. TM", num: true, sum: true }, { k: "emitido_tm", l: "Emitido TM", num: true, sum: true }, { k: "emitido_tv", l: "Emitido TV", num: true, sum: true },
];
// Filtros por columna que deja el boceto en cada pestaña (PQ, Jornada y Partido tachados en Datos Jornada; PQ en Acumulado)
const COL_FILTERS = { jornada: ["feed", "anunciante", "soporte", "tipo_entrada", "tipo"], acumulado: ["feed", "anunciante", "jornada", "partido", "soporte", "tipo_entrada", "tipo"] };

const P = {
  club: "", tab: "jornada", solo: 1, sqlView: "param",
  clientes: null, opciones: null, opcionesKey: "",
  f: { jornada: {}, acumulado: {}, historico: {}, evolucion: { feed: null, medidas: ["ctto", "emitidoTV"] } },
  hist: null,                       // parámetros con los que se pulsó «Ver en pantalla»
  res: {}, loading: {}, error: {}, sort: {}, page: {},
};
let mounted = null;

/** Al cambiar de temporada se olvidan los resultados y filtros anteriores. */
export function resetPortal() {
  P.club = ""; P.clientes = null; P.opciones = null; P.opcionesKey = ""; P.hist = null;
  P.f = { jornada: {}, acumulado: {}, historico: {}, evolucion: { feed: null, medidas: P.f.evolucion.medidas } };
  P.res = {}; P.loading = {}; P.error = {}; P.page = {};
}

const opt = (vals, cur, all) => (all ? `<option value="">${esc(all)}</option>` : "") + vals.map(v => `<option value="${esc(v)}" ${String(v) === String(cur ?? "") ? "selected" : ""}>${esc(v)}</option>`).join("");
const rangeOpt = (vals, cur, word) => `<option value="">${word}</option>` + vals.map(v => `<option value="${esc(v)}" ${String(v) === String(cur ?? "") ? "selected" : ""}>${word} J${esc(v)}</option>`).join("");
const distinct = (rows, k) => [...new Set(rows.map(r => r[k]).filter(v => v != null && v !== ""))].sort((a, b) => typeof a === "number" ? a - b : String(a).localeCompare(String(b), "es", { numeric: true }));
const teamName = sig => (S.masters?.equipos || []).find(e => e.siglas === sig);
const clean = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ""));
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

function redraw() { if (mounted && document.body.contains(mounted)) renderPortal(mounted); }

async function query(slot, vista, params) {
  const key = vista + JSON.stringify(params);
  if (P.res[slot]?.key === key || P.loading[slot] === key) return;
  P.loading[slot] = key; P.error[slot] = null;
  try {
    await flush();
    const r = await api.portal(vista, params);
    if (P.loading[slot] !== key) return;                      // llegó otra petición más nueva
    if (r.ok) P.res[slot] = { key, ...r.body };
    else { P.error[slot] = r.body.detail || "Error " + r.status; P.res[slot] = { key, ...r.body, filas: [] }; }
  } catch (e) { P.error[slot] = e.message; P.res[slot] = { key, filas: [] }; }
  P.loading[slot] = null;
  redraw();
}

// ------------------------------------------------------------------ parámetros de cada pestaña
function lastJornada() { const j = distinct(P.opciones || [], "jornada"); return j.at(-1) ?? null; }
function paramsFor(tab) {
  const f = P.f[tab], base = { temporada: getTemporada(), club: P.club, solo_validadas: P.solo };
  if (tab === "jornada") return { ...base, jornada: lastJornada(), ...clean(f) };
  if (tab === "acumulado") return { ...base, ...clean(f) };
  if (tab === "evolucion") {
    if (f.feed === null) f.feed = distinct(P.opciones || [], "feed").includes("NACIONAL") ? "NACIONAL" : "";
    const { medidas, ...rest } = f; return { ...base, ...clean(rest), medidas }; }
  return { ...base, ...clean(f) };
}

// ------------------------------------------------------------------ render principal
export function renderPortal(main) {
  mounted = main;
  const focus = document.activeElement && main.contains(document.activeElement) ? { id: document.activeElement.id, pos: document.activeElement.selectionStart } : null;

  if (storeMode() !== "server") {
    main.innerHTML = `<div class="notice">El Acceso cliente consulta las tablas GLA_ de SQL Server (GECAIKLAN), así que solo funciona con la app desplegada en el servidor.</div>`;
    return;
  }
  if (!P.clientes) {
    const pc = { temporada: getTemporada(), solo_validadas: P.solo };
    query("clientes", "clientes", pc);
    const r = P.res.clientes;
    if (r && r.key === "clientes" + JSON.stringify(pc)) P.clientes = r.filas || [];
  }
  const clientes = P.clientes || [];
  if (P.clientes && !P.club && clientes.length) {
    const equipos = clientes.filter(c => teamName(c.pq)).sort((a, b) => b.registros - a.registros);
    P.club = (equipos[0] || clientes[0]).pq;
  }
  if (P.club) {
    const k = getTemporada() + "|" + P.club + "|" + P.solo, po = { temporada: getTemporada(), club: P.club, solo_validadas: P.solo };
    if (P.opcionesKey !== k) { P.opciones = null; query("opciones", "opciones", po); }
    const r = P.res.opciones;
    if (r && r.key === "opciones" + JSON.stringify(po)) { P.opciones = r.filas || []; P.opcionesKey = k; }
  }

  const club = teamName(P.club);
  const ready = P.club && P.opciones;
  let caption = "", body = `<p class="loading">Consultando…</p>`, slot = P.tab;

  if (P.clientes && !clientes.length) {
    body = `<div class="notice">No hay datos${P.solo ? " de jornadas validadas" : ""} en las tablas GLA_. ${P.solo ? "Valida una jornada desde «Investigación» o desmarca «Solo jornadas validadas»." : "Carga datos desde «Investigación»."}</div>`;
  } else if (P.error.clientes || P.error.opciones) {
    body = `<div class="notice">${esc(P.error.clientes || P.error.opciones)}</div>`;
  } else if (ready) {
    if (P.tab === "historico") {
      slot = "historico";
      if (P.hist) query("historico", "historico", P.hist);
    } else query(P.tab, P.tab, paramsFor(P.tab));
    ({ caption, body } = { jornada: viewJornada, acumulado: viewAcumulado, historico: viewHistorico, evolucion: viewEvolucion }[P.tab]());
  }

  const res = P.res[slot];
  main.innerHTML = `
  <div class="pt-preview">
    <span class="eyebrow">Vista previa interna</span>
    <label class="inline-select">Cliente <select id="pt-club">${clientes.map(c => `<option value="${esc(c.pq)}" ${c.pq === P.club ? "selected" : ""}>${esc(c.pq)}${teamName(c.pq) ? " · " + esc(teamName(c.pq).corto) : ""}</option>`).join("")}</select></label>
    <span class="chip seg">Temporada ${esc(getTemporada().slice(0, 2))}/${esc(getTemporada().slice(2))}</span>
    <label class="pt-check"><input type="checkbox" id="pt-solo" ${P.solo ? "checked" : ""}> Solo jornadas validadas</label>
    <span class="caption">El cliente entra ya identificado: no ve este selector ni la consulta SQL.</span>
  </div>
  <div class="portal">
    <header class="pt-head">
      <div class="pt-club" title="${esc(club ? club.nombre : P.club)}">${esc(club ? club.corto : (P.club || "Nombre Club/Cliente"))}</div>
      <nav class="pt-tabs" role="tablist" aria-label="Secciones del cliente">${TABS.map(([k, l]) => `<button role="tab" aria-selected="${P.tab === k}" data-pt="${k}">${l}</button>`).join("")}</nav>
      <div class="pt-logo" aria-label="GECA">geca</div>
    </header>
    ${caption ? `<div class="pt-caption">${caption}</div>` : ""}
    <div class="pt-body">${body}</div>
  </div>
  ${sqlPanel(slot, res)}`;

  wire(main);
  if (focus && focus.id) { const el = main.querySelector("#" + focus.id); if (el) { el.focus(); try { el.setSelectionRange(focus.pos, focus.pos); } catch (e) { } } }
}

// ------------------------------------------------------------------ pestañas
function viewJornada() {
  const j = lastJornada(), f = P.f.jornada;
  const enJ = (P.opciones || []).filter(r => r.jornada === j);
  const partidos = [...new Map(enJ.map(r => [r.partido, r])).values()].map(r => `${esc(r.equipo_local || "")} – ${esc(r.equipo_visitante || "")}`);
  const caption = `<b>Jornada ${esc(j)}</b> ${partidos.length ? "· " + partidos.join(" · ") : ""}`;
  return { caption, body: dataTable("jornada", enJ, f) };
}

function viewAcumulado() {
  const f = P.f.acumulado, js = distinct(P.opciones, "jornada");
  const parts = [];
  if (f.jornada_desde && f.jornada_hasta) parts.push(f.jornada_desde === f.jornada_hasta ? `Jornada ${f.jornada_desde}` : `De la jornada ${f.jornada_desde} a la ${f.jornada_hasta}`);
  else if (f.jornada_desde) parts.push(`Desde la jornada ${f.jornada_desde}`);
  else if (f.jornada_hasta) parts.push(`Hasta la jornada ${f.jornada_hasta}`);
  for (const k of ["partido", "anunciante", "feed", "soporte", "tipo_entrada", "tipo"]) if (f[k]) parts.push(esc(f[k]));
  if (f.buscar) parts.push(`búsqueda «${esc(f.buscar)}»`);
  const caption = parts.length ? `<b>${parts.join(" · ")}</b>` : `<b>Todo lo disponible</b> ${js.length ? (js.length === 1 ? `· Jornada ${js[0]}` : `· Jornadas ${js[0]} a ${js.at(-1)}`) : ""}`;
  return { caption, body: dataTable("acumulado", P.opciones, f) };
}

function viewHistorico() {
  const f = P.f.historico, o = P.opciones;
  const field = (k, l, vals) => `<div class="field"><label for="ph-${k}">${l}</label><select id="ph-${k}" data-hf="${k}">${opt(vals, f[k], "…")}</select></div>`;
  const shown = P.hist ? Object.entries(clean({ feed: f.feed, anunciante: f.anunciante, jornada: P.hist.jornada && "J" + P.hist.jornada, local: P.hist.local, visitante: P.hist.visitante, soporte: P.hist.soporte })).map(([, v]) => esc(v)) : [];
  const caption = `<b>Búsqueda a la carta</b>${P.hist ? " · " + (shown.length ? shown.join(" · ") : "sin filtros: todo el histórico") : " · elige los filtros y pulsa «Ver en pantalla»"}`;
  const res = P.res.historico;
  const right = !P.hist ? `<div class="pt-empty">${icon("M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3")}<p>Elige los filtros de la izquierda y pulsa <b>Ver en pantalla</b>.</p></div>`
    : P.error.historico ? `<div class="notice">${esc(P.error.historico)}</div>`
    : !res || P.loading.historico ? `<p class="loading">Consultando…</p>` : gridHtml("historico", res.filas, null);
  return {
    caption, body: `<div class="pt-hist">
    <aside class="pt-search">
      ${field("feed", "Feed", distinct(o, "feed"))}${field("anunciante", "Anunciante", distinct(o, "anunciante"))}
      ${field("jornada", "Jornada", distinct(o, "jornada"))}${field("local", "Local", distinct(o, "equipo_local"))}
      ${field("visitante", "Visitante", distinct(o, "equipo_visitante"))}${field("soporte", "Soporte", distinct(o, "soporte"))}
      <div class="pt-search-act">
        <button class="btn primary" id="ph-go" title="Ver en pantalla">${icon("M3 4h18v12H3zM8 20h8M12 16v4")}Ver en pantalla</button>
        ${canExport() ? `<button class="btn" id="ph-xlsx" title="Exportar a Excel">${icon("M12 4v12m0 0l-5-5m5 5l5-5M4 20h16")}Exportar Excel</button>` : ""}
      </div>
    </aside>
    <div class="pt-hist-res">${right}</div></div>`,
  };
}

function viewEvolucion() {
  const f = P.f.evolucion, o = P.opciones;
  const res = P.res.evolucion, rows = res?.filas || [];
  const field = (k, l, vals, all) => `<div class="field"><label for="pe-${k}">${l}</label><select id="pe-${k}" data-ef="${k}">${opt(vals, f[k], all)}</select></div>`;
  const title = f.anunciante || "Todos los anunciantes";
  const medidas = MEDIDAS.filter(m => f.medidas.includes(m[0]));
  const caption = `<b>Evolución de ${esc(title)}</b> por jornada${f.feed ? " · " + esc(f.feed) : ""}${f.soporte ? " · " + esc(f.soporte) : ""} · ${medidas.map(m => m[2]).join(", ")}`;
  return {
    caption, body: `
    <div class="pt-evo-bar">
      ${field("anunciante", "Anunciante", distinct(o, "anunciante"), "Todos")}${field("feed", "Feed", distinct(o, "feed"), "Todos")}${field("soporte", "Soporte", distinct(o, "soporte"), "Todos")}
      <fieldset class="pt-medidas"><legend>Tipo de dato</legend>${MEDIDAS.map(([k, , l, c]) => `<label><input type="checkbox" data-med="${k}" ${f.medidas.includes(k) ? "checked" : ""}><i style="background:${c}"></i>${l}</label>`).join("")}</fieldset>
      <span class="grow"></span>
      <div class="pt-chart-act"><button class="btn" id="pe-pdf">${icon("M12 4v12m0 0l-5-5m5 5l5-5M4 20h16")}Descargar PDF</button><button class="btn" id="pe-jpg">${icon("M12 4v12m0 0l-5-5m5 5l5-5M4 20h16")}Descargar JPG</button><button class="btn" id="pe-copy">${icon("M8 8h12v12H8zM4 16V4h12")}Copiar imagen</button></div>
    </div>
    ${P.error.evolucion ? `<div class="notice">${esc(P.error.evolucion)}</div>` : !res ? `<p class="loading">Consultando…</p>`
      : `<div class="pt-chart" id="pe-chart">${chartSvg(title, rows, res.medidas ? MEDIDAS.filter(m => res.medidas.includes(m[0])) : medidas)}</div>
         <details class="pt-chart-table"><summary>Ver los datos del gráfico</summary>${chartTable(rows, res.medidas ? MEDIDAS.filter(m => res.medidas.includes(m[0])) : medidas)}</details>`}`,
  };
}

// ------------------------------------------------------------------ tabla de datos (Datos Jornada / Acumulado)
function dataTable(tab, optRows, f) {
  const res = P.res[tab], filters = COL_FILTERS[tab];
  const active = filters.filter(k => k === "jornada" ? f.jornada_desde || f.jornada_hasta : f[k]).length;
  const cell = c => {
    if (!filters.includes(c.k)) return "<th></th>";
    if (c.k === "jornada") {
      const js = distinct(optRows, "jornada");
      return `<th class="pt-range"><div><select data-cf="jornada_desde" aria-label="Desde la jornada" class="${f.jornada_desde ? "on" : ""}">${rangeOpt(js, f.jornada_desde, "Desde")}</select><select data-cf="jornada_hasta" aria-label="Hasta la jornada" class="${f.jornada_hasta ? "on" : ""}">${rangeOpt(js, f.jornada_hasta, "Hasta")}</select></div></th>`;
    }
    const src = c.k === "tipo" ? "tipo" : c.k;
    return `<th><select data-cf="${c.k}" aria-label="Filtrar ${esc(c.l)}" class="${f[c.k] ? "on" : ""}">${opt(distinct(optRows, src), f[c.k], "Todos")}</select></th>`;
  };
  const body = P.error[tab] ? `<div class="notice">${esc(P.error[tab])}</div>` : !res ? `<p class="loading">Consultando…</p>` : gridHtml(tab, res.filas, cell);
  return `<div class="tbar">
    <div class="search">${icon("M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3")}<input type="search" id="pt-q-${tab}" placeholder="Buscar" value="${esc(f.buscar || "")}" aria-label="Buscar"></div>
    ${active ? `<button class="btn subtle" data-clear="${tab}">Quitar ${active} filtro${active > 1 ? "s" : ""}</button>` : ""}
    ${P.loading[tab] ? `<span class="caption">Consultando…</span>` : ""}
    <span class="grow"></span>
    ${canExport() ? `<button class="btn" data-xlsx="${tab}">${icon("M12 4v12m0 0l-5-5m5 5l5-5M4 20h16")}Descargar Excel</button>` : ""}
  </div>${body}`;
}

function sorted(slot, rows) {
  const s = P.sort[slot]; if (!s) return rows;
  return [...rows].sort((a, b) => { const x = a[s.k], y = b[s.k]; return s.d * (typeof x === "number" || typeof y === "number" ? (x ?? -1e18) - (y ?? -1e18) : String(x ?? "").localeCompare(String(y ?? ""), "es", { numeric: true })); });
}

function gridHtml(slot, rows, filterCell) {
  rows = sorted(slot, rows || []);
  const size = 50, pages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(P.page[slot] || 0, pages - 1); P.page[slot] = page;
  const view = rows.slice(page * size, page * size + size), s = P.sort[slot];
  const sums = Object.fromEntries(COLS.filter(c => c.sum).map(c => [c.k, rows.reduce((a, r) => a + (+r[c.k] || 0), 0)]));
  const td = (c, r) => {
    const v = r[c.k];
    if (c.chip) return `<td><span class="chip ${v === "NACIONAL" ? "nac" : "int"}">${esc(v)}</span></td>`;
    if (c.pill) return `<td>${v ? `<span class="chip seg">${esc(v)}</span>` : ""}</td>`;
    return `<td class="${c.num ? "num" : ""}">${c.num && typeof v === "number" ? nf0.format(v) : esc(v ?? "")}</td>`;
  };
  return `<div class="tscroll"><table class="grid">
    <thead><tr>${COLS.map(c => `<th class="${c.num ? "num" : ""}" data-psort="${slot}:${c.k}" aria-sort="${s && s.k === c.k ? (s.d > 0 ? "ascending" : "descending") : "none"}">${esc(c.l)}<span class="s">${s && s.k === c.k ? (s.d > 0 ? "↑" : "↓") : ""}</span></th>`).join("")}</tr>
    ${filterCell ? `<tr class="filters">${COLS.map(filterCell).join("")}</tr>` : ""}</thead>
    <tbody>${view.length ? view.map(r => `<tr>${COLS.map(c => td(c, r)).join("")}</tr>`).join("") : `<tr><td class="empty" colspan="${COLS.length}">No hay datos para esta selección.</td></tr>`}</tbody>
    ${rows.length ? `<tfoot><tr>${COLS.map((c, i) => `<td class="${c.num ? "num" : ""}">${i === 0 ? "Total" : c.sum ? nf0.format(sums[c.k]) : ""}</td>`).join("")}</tr></tfoot>` : ""}
  </table></div>
  <div class="tfoot"><span>${rows.length ? page * size + 1 : 0}–${Math.min(rows.length, page * size + size)} de ${nf0.format(rows.length)}</span>
    ${pages > 1 ? `<div class="pager"><button data-pp="${slot}:${page - 1}" ${page === 0 ? "disabled" : ""} aria-label="Página anterior">‹</button><span>${page + 1} / ${pages}</span><button data-pp="${slot}:${page + 1}" ${page === pages - 1 ? "disabled" : ""} aria-label="Página siguiente">›</button></div>` : ""}</div>`;
}

// ------------------------------------------------------------------ gráfico de evolución
const CH = { w: 820, h: 420, l: 64, r: 24, t: 56, b: 78 };
function niceMax(v) { if (v <= 0) return 10; const p = Math.pow(10, Math.floor(Math.log10(v))); const n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; }

function chartSvg(title, rows, medidas) {
  const { w, h, l, r, t, b } = CH, pw = w - l - r, ph = h - t - b;
  const max = niceMax(Math.max(0, ...rows.flatMap(x => medidas.map(m => +x[m[1]] || 0))));
  const y = v => t + ph - (v / max) * ph, step = max / 5;
  const n = Math.max(rows.length, 1), gw = pw / n, bw = Math.min(56, (gw * 0.72) / Math.max(medidas.length, 1)), gap = 2;
  const labels = rows.length * medidas.length <= 36;
  let g = `<rect width="${w}" height="${h}" fill="#ffffff"/>
  <text x="${w / 2}" y="30" text-anchor="middle" font-size="18" fill="#3a3a3a">${esc(title)}</text>`;
  for (let i = 0; i <= 5; i++) { const v = step * i; g += `<line x1="${l}" x2="${w - r}" y1="${y(v)}" y2="${y(v)}" stroke="#e3e5e8" stroke-width="1"/><text x="${l - 10}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="#5f6368">${nf0.format(v)}</text>`; }
  if (!rows.length) g += `<text x="${w / 2}" y="${t + ph / 2}" text-anchor="middle" font-size="14" fill="#5f6368">No hay datos para esta selección</text>`;
  rows.forEach((row, i) => {
    const cx = l + gw * i + gw / 2, total = medidas.length * bw + (medidas.length - 1) * gap;
    medidas.forEach(([, col, lab, color], j) => {
      const v = +row[col] || 0, x = cx - total / 2 + j * (bw + gap), yy = y(v), hh = t + ph - yy;
      const rad = Math.min(4, bw / 2, hh);
      g += `<path d="M${x} ${t + ph}V${yy + rad}Q${x} ${yy} ${x + rad} ${yy}H${x + bw - rad}Q${x + bw} ${yy} ${x + bw} ${yy + rad}V${t + ph}Z" fill="${color}"><title>Jornada ${esc(row.jornada)} · ${lab}: ${nf0.format(v)} s</title></path>`;
      if (labels) g += `<text x="${x + bw / 2}" y="${yy - 6}" text-anchor="middle" font-size="12" fill="#3a3a3a">${nf0.format(v)}</text>`;
    });
    g += `<text x="${cx}" y="${t + ph + 20}" text-anchor="middle" font-size="12" fill="#5f6368">Jornada ${esc(row.jornada)}</text>`;
  });
  g += `<line x1="${l}" x2="${w - r}" y1="${t + ph}" y2="${t + ph}" stroke="#bfc4ca" stroke-width="1"/>`;
  const lw = medidas.reduce((a, m) => a + 26 + m[2].length * 7.2 + 18, 0); let lx = (w - lw) / 2;
  for (const [, , lab, color] of medidas) { g += `<rect x="${lx}" y="${h - 30}" width="12" height="12" rx="2" fill="${color}"/><text x="${lx + 18}" y="${h - 20}" font-size="12.5" fill="#3a3a3a">${lab}</text>`; lx += 26 + lab.length * 7.2 + 18; }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="Arial, Helvetica, sans-serif" role="img" aria-label="${esc(title)}: segundos por jornada">${g}</svg>`;
}

function chartTable(rows, medidas) {
  return `<table class="grid"><thead><tr><th>Jornada</th>${medidas.map(m => `<th class="num">${m[2]}</th>`).join("")}</tr></thead>
  <tbody>${rows.map(r => `<tr><td>Jornada ${esc(r.jornada)}</td>${medidas.map(m => `<td class="num">${nf0.format(+r[m[1]] || 0)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

function chartCanvas() {
  const svg = mounted.querySelector("#pe-chart svg"); if (!svg) return Promise.reject(new Error("No hay gráfico"));
  const src = new XMLSerializer().serializeToString(svg), scale = 2;
  return new Promise((ok, ko) => {
    const img = new Image();
    img.onload = () => { const c = document.createElement("canvas"); c.width = CH.w * scale; c.height = CH.h * scale; const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height); ok(c); };
    img.onerror = () => ko(new Error("No se pudo dibujar el gráfico"));
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(src);
  });
}
const toBlob = (c, type, q) => new Promise(ok => c.toBlob(ok, type, q));

/** PDF mínimo (A4 apaisado) con la imagen JPEG del gráfico. */
function pdfFromJpeg(jpg, wPx, hPx) {
  const W = 842, H = 595, m = 36, sc = Math.min((W - 2 * m) / wPx, (H - 2 * m) / hPx), iw = wPx * sc, ih = hPx * sc, x = (W - iw) / 2, y = (H - ih) / 2;
  const enc = new TextEncoder(), parts = [], offs = []; let len = 0;
  const push = p => { const b = typeof p === "string" ? enc.encode(p) : p; parts.push(b); len += b.length; };
  const content = `q ${iw.toFixed(2)} 0 0 ${ih.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im0 Do Q`;
  push("%PDF-1.4\n");
  const obj = (n, s) => { offs[n] = len; push(`${n} 0 obj\n${s}\nendobj\n`); };
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  offs[4] = len; push(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${wPx} /Height ${hPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`); push(jpg); push("\nendstream\nendobj\n");
  obj(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  const xref = len;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map(i => String(offs[i]).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  const out = new Uint8Array(len); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function saveBytes(filename, bytes, mime) {
  if (window.claude?.use) {
    if (!caps.downloads) return toast("La descarga no está disponible en esta vista");
    try { await caps.downloads.save({ filename, data: bytes }); toast("Archivo guardado"); } catch (e) { if (!e || e.code !== "declined") toast("No se pudo descargar en esta vista"); }
    return;
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: mime })), a = document.createElement("a");
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast("Descargado " + filename);
}
const chartName = () => ("Evolucion_" + (P.f.evolucion.anunciante || "todos") + "_" + P.club).replace(/[^\wÁÉÍÓÚÑáéíóúñ-]+/g, "_");

async function chartExport(kind) {
  try {
    const c = await chartCanvas();
    if (kind === "copy") {
      if (!navigator.clipboard?.write || !window.ClipboardItem) return toast("El navegador no permite copiar imágenes en esta dirección (requiere https). Usa «Descargar JPG».");
      // Los navegadores solo aceptan PNG en el portapapeles; al pegar se comporta como una imagen normal.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": toBlob(c, "image/png") })]);
      return toast("Gráfico copiado: pégalo en PowerPoint, Word o un correo");
    }
    const jpg = new Uint8Array(await (await toBlob(c, "image/jpeg", 0.93)).arrayBuffer());
    if (kind === "jpg") return saveBytes(chartName() + ".jpg", jpg, "image/jpeg");
    return saveBytes(chartName() + ".pdf", pdfFromJpeg(jpg, c.width, c.height), "application/pdf");
  } catch (e) { toast(e.message || "No se pudo exportar el gráfico"); }
}

// ------------------------------------------------------------------ panel SQL
function sqlPanel(slot, res) {
  if (!res || !res.sql_parametrizada) return "";
  const lit = v => v == null ? "NULL" : typeof v === "number" ? String(v) : `N'${String(v).replace(/'/g, "''")}'`;
  const text = P.sqlView === "param" ? res.sql_parametrizada : res.sql_ejecutada;
  return `<section class="card pt-sql" aria-labelledby="pt-sql-h">
    <header class="card-h"><span class="tag blue">SQL</span><h3 id="pt-sql-h">Consulta de «${esc(TABS.find(t => t[0] === P.tab)[1])}»</h3>
      <span class="caption">${esc(res.database || "GECAIKLAN")}${res.ok ? ` · ${nf0.format(res.filas.length)} filas · ${nf0.format(res.ms)} ms` : ""}</span>
      <span class="grow"></span>
      <div class="seg-control" role="group" aria-label="Formato de la consulta"><button data-sqlv="param" aria-pressed="${P.sqlView === "param"}">Parametrizada</button><button data-sqlv="exec" aria-pressed="${P.sqlView === "exec"}">Con los valores</button></div>
      <button class="btn" id="pt-sql-copy">${icon("M8 8h12v12H8zM4 16V4h12")}Copiar</button></header>
    <p class="card-note">${P.sqlView === "param"
      ? "Es la consulta fija que usa esta pestaña. Lo que el cliente elige en pantalla solo cambia el valor de los parámetros @…; un parámetro en NULL significa «Todos»."
      : "Es exactamente lo que se ejecuta ahora mismo en SQL Server: los parámetros declarados con los valores actuales. Se puede pegar tal cual en DBeaver."}</p>
    <div class="pt-params">${res.parametros.map(p => `<span><code>${esc(p.nombre)}</code> ${esc(p.tipo)} = <b>${esc(lit(p.valor))}</b></span>`).join("")}${res.medidas?.length ? `<span><code>medidas</code> = <b>${esc(res.medidas.map(m => MEDIDAS.find(x => x[0] === m)[2]).join(", "))}</b></span>` : ""}</div>
    <pre class="pt-code"><code id="pt-sql-text">${esc(text)}</code></pre>
  </section>`;
}

async function copyText(t) {
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(t); return true; } } catch (e) { }
  const ta = document.createElement("textarea"); ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand("copy"); } catch (e) { } ta.remove(); return ok;
}

// ------------------------------------------------------------------ eventos
function wire(main) {
  const $ = s => main.querySelector(s), all = s => main.querySelectorAll(s);
  $("#pt-club")?.addEventListener("change", e => { P.club = e.target.value; resetFilters(); redraw(); });
  $("#pt-solo")?.addEventListener("change", e => { P.solo = e.target.checked ? 1 : 0; P.clientes = null; P.res.clientes = null; P.opcionesKey = ""; resetFilters(); redraw(); });
  all("[data-pt]").forEach(b => b.onclick = () => { P.tab = b.dataset.pt; redraw(); });
  all("[data-cf]").forEach(s => s.onchange = () => { P.f[P.tab][s.dataset.cf] = s.value ? (s.dataset.cf.startsWith("jornada") ? +s.value : s.value) : null; P.page[P.tab] = 0; redraw(); });
  all("[data-clear]").forEach(b => b.onclick = () => { const q = P.f[P.tab].buscar; P.f[P.tab] = q ? { buscar: q } : {}; redraw(); });
  const q = $(`#pt-q-${P.tab}`);
  if (q) q.oninput = () => { clearTimeout(q._t); q._t = setTimeout(() => { P.f[P.tab].buscar = q.value.trim() || null; P.page[P.tab] = 0; redraw(); }, 350); };
  all("[data-psort]").forEach(th => th.onclick = () => { const [slot, k] = th.dataset.psort.split(":"); const s = P.sort[slot]; P.sort[slot] = s && s.k === k ? (s.d > 0 ? { k, d: -1 } : null) : { k, d: 1 }; redraw(); });
  all("[data-pp]").forEach(b => b.onclick = () => { const [slot, p] = b.dataset.pp.split(":"); P.page[slot] = +p; redraw(); });
  all("[data-xlsx]").forEach(b => b.onclick = () => xlsx(b.dataset.xlsx));
  // Histórico
  all("[data-hf]").forEach(s => s.onchange = () => { P.f.historico[s.dataset.hf] = s.value || null; });
  $("#ph-go")?.addEventListener("click", () => { P.hist = histParams(); P.page.historico = 0; redraw(); });
  $("#ph-xlsx")?.addEventListener("click", async () => {
    P.hist = histParams(); redraw();
    const r = await api.portal("historico", P.hist);
    if (!r.ok) return toast(r.body.detail || "No se pudo consultar");
    exportXlsx("Historico_" + P.club, COLS, r.body.filas, (row, c) => row[c.k]);
  });
  // Evolución
  all("[data-ef]").forEach(s => s.onchange = () => { P.f.evolucion[s.dataset.ef] = s.value || ""; redraw(); });
  all("[data-med]").forEach(c => c.onchange = () => {
    const sel = [...all("[data-med]")].filter(x => x.checked).map(x => x.dataset.med);
    if (!sel.length) { c.checked = true; return toast("Elige al menos un tipo de dato"); }
    P.f.evolucion.medidas = sel; redraw();
  });
  $("#pe-pdf")?.addEventListener("click", () => chartExport("pdf"));
  $("#pe-jpg")?.addEventListener("click", () => chartExport("jpg"));
  $("#pe-copy")?.addEventListener("click", () => chartExport("copy"));
  // SQL
  all("[data-sqlv]").forEach(b => b.onclick = () => { P.sqlView = b.dataset.sqlv; redraw(); });
  $("#pt-sql-copy")?.addEventListener("click", async () => toast(await copyText($("#pt-sql-text").textContent) ? "Consulta copiada" : "No se pudo copiar: selecciónala y copia a mano"));
}

function histParams() {
  const f = P.f.historico;
  return { temporada: getTemporada(), club: P.club, solo_validadas: P.solo, ...clean({ ...f, jornada: f.jornada ? +f.jornada : null }) };
}

function resetFilters() {
  P.f = { jornada: {}, acumulado: {}, historico: {}, evolucion: { feed: null, medidas: P.f.evolucion.medidas } };
  P.hist = null; P.res = { clientes: P.res.clientes }; P.page = {};
}

function xlsx(tab) {
  const res = P.res[tab]; if (!res) return;
  const name = tab === "jornada" ? `DatosJornada_${P.club}_J${lastJornada()}` : `Acumulado_${P.club}`;
  exportXlsx(name, COLS, sorted(tab, res.filas || []), (r, c) => r[c.k]);
}
