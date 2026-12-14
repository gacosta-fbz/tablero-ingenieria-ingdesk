// Presencia en línea del equipo (Supabase Realtime Presence + respaldo en
// colaboradores.ultima_actividad). Se ve a cualquier hora, dentro o fuera del
// horario de cada persona.
//
// Uso: iniciarPresencia(yo) una vez al iniciar sesión. Cualquier vista pinta
// un indicador con htmlPresencia(uid) y este módulo lo mantiene al día solo.
import { supabase } from "./supabaseClient.js";
import { marcarActividad, listarUltimaActividad } from "./api.js";
import { estadoConexion } from "./domain/presencia.js";
import { esc } from "./util.js";

const MARCAR_CADA_MS = 2 * 60 * 1000;
const REFRESCAR_CADA_MS = 60 * 1000;

let canal = null;
let enLinea = new Map(); // uid → { visible }
let ultima = new Map(); // uid → ms
let temporizadores = [];
const oyentes = new Set();

const avisar = () => {
  pintarPresencia();
  oyentes.forEach((cb) => { try { cb(); } catch (e) { console.warn(e); } });
};

/** Estado de conexión de una persona ahora. */
export function conexionDe(uid) {
  return estadoConexion({ enLinea: enLinea.get(uid) ?? null, ultimaActividadMs: ultima.get(uid) ?? null, ahoraMs: Date.now() });
}

/** Punto de color + texto corto; se actualiza solo. */
export function htmlPresencia(uid, { conTexto = false } = {}) {
  return `<span class="presencia" data-presencia="${esc(uid)}" data-con-texto="${conTexto ? "1" : ""}">${contenido(uid, conTexto)}</span>`;
}

function contenido(uid, conTexto) {
  const c = conexionDe(uid);
  return `<span class="punto-presencia ${c.estado}" title="${esc(c.texto)}"></span>${conTexto ? `<span class="muted" style="white-space:nowrap">${esc(c.corto ?? c.texto)}</span>` : ""}`;
}

/** Repinta todos los indicadores visibles. */
export function pintarPresencia(raiz = document) {
  raiz.querySelectorAll("[data-presencia]").forEach((el) => {
    el.innerHTML = contenido(el.dataset.presencia, el.dataset.conTexto === "1");
  });
}

/** Avisa cuando cambia quién está conectado. Devuelve la función para dejar de escuchar. */
export function alCambiarPresencia(cb) {
  oyentes.add(cb);
  return () => oyentes.delete(cb);
}

async function refrescarUltima() {
  try {
    ultima = await listarUltimaActividad();
    avisar();
  } catch {
    // Sin permiso para ver a los demás o sin red: queda lo que haya.
  }
}

const marcar = () => { if (document.visibilityState === "visible") marcarActividad().catch(() => {}); };

export function iniciarPresencia(yo) {
  detenerPresencia();
  marcar();
  refrescarUltima();
  const visible = () => document.visibilityState === "visible";

  canal = supabase.channel("presencia-equipo", { config: { presence: { key: yo.uid } } });
  if (typeof canal.track === "function") {
    canal
      .on("presence", { event: "sync" }, () => {
        const estado = canal.presenceState();
        enLinea = new Map(Object.entries(estado).map(([uid, metas]) => [uid, { visible: metas.some((m) => m.visible !== false) }]));
        avisar();
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") canal.track({ uid: yo.uid, nombre: yo.nombre, visible: visible(), desde: Date.now() });
      });
  } else {
    // Entorno de prueba: sin Realtime de verdad, uno mismo cuenta como conectado.
    enLinea = new Map([[yo.uid, { visible: true }]]);
    canal.subscribe?.();
  }

  const alCambiarVisibilidad = () => {
    if (visible()) marcar();
    if (typeof canal?.track === "function") canal.track({ uid: yo.uid, nombre: yo.nombre, visible: visible(), desde: Date.now() });
  };
  document.addEventListener("visibilitychange", alCambiarVisibilidad);
  temporizadores = [
    setInterval(marcar, MARCAR_CADA_MS),
    setInterval(refrescarUltima, REFRESCAR_CADA_MS),
    () => document.removeEventListener("visibilitychange", alCambiarVisibilidad),
  ];
}

export function detenerPresencia() {
  for (const t of temporizadores) (typeof t === "function" ? t() : clearInterval(t));
  temporizadores = [];
  if (canal) {
    canal.untrack?.();
    supabase.removeChannel(canal);
    canal = null;
  }
  enLinea = new Map();
}
