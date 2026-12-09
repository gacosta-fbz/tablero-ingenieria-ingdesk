// Solicitudes del colaborador a la coordinación (política de novedades):
// pedir ayuda, reportar un bloqueo o falla y avisar una ausencia.

export const TIPOS_NOVEDAD = Object.freeze({
  ayuda: { texto: "Ayuda", titulo: "Solicitar ayuda", icono: "🆘" },
  novedad: { texto: "Novedad", titulo: "Reportar novedad", icono: "📋" },
  bloqueo: { texto: "Bloqueo o falla", titulo: "Reportar un bloqueo o falla", icono: "⚠" },
  ausencia: { texto: "Ausencia", titulo: "Avisar una ausencia", icono: "🕓" },
});

/** Novedades de formulario (hallazgos), como en el prototipo. */
export const CATEGORIAS_NOVEDAD = Object.freeze({
  proceso_constructivo: {
    texto: "Proceso constructivo",
    subcategorias: [
      "Incumplimiento de parámetros técnicos",
      "Falla o daño en Planta Externa",
      "Mala instalación / Reserva deficiente",
      "Evidencia fotográfica incompleta / borrosa",
      "Novedad de Simazo / Inventario",
    ],
  },
  sst: {
    texto: "SST (Seguridad y Salud en el Trabajo)",
    subcategorias: [
      "Riesgo eléctrico sin mitigación",
      "Riesgo de caída / Trabajo en alturas",
      "EPP faltantes o en mal estado",
      "Falta de señalización / delimitación vial",
      "Condición insegura crítica en poste",
    ],
  },
});

export const ESTADOS_NOVEDAD = Object.freeze({
  abierta: "Sin atender",
  en_atencion: "En atención",
  cerrada: "Cerrada",
});

/** Cada cuánto debe actualizar el colaborador un bloqueo abierto (minutos). */
export const MINUTOS_ACTUALIZAR_BLOQUEO = 30;
/** Desde cuántos minutos de bloqueo se propone reasignar lo pendiente. */
export const MINUTOS_PROPONER_REASIGNAR = 30;

const min = (desdeMs, hastaMs) => Math.max(0, Math.floor((hastaMs - desdeMs) / 60000));

/**
 * Situación de una solicitud en `ahoraMs`:
 *  - minutosAbierta: desde que se creó;
 *  - minutosSinActualizar: desde la última noticia del colaborador;
 *  - debeActualizar: bloqueo sin cerrar que pasó 30 min sin noticias;
 *  - proponerReasignar: bloqueo sin cerrar desde hace más de 30 min;
 *  - ausenciaVencida: ausencia sin cerrar cuya hora de regreso ya pasó.
 */
export function situacionNovedad(n, ahoraMs = Date.now()) {
  const viva = n.estado !== "cerrada";
  const minutosAbierta = min(n.creadaEnMs, ahoraMs);
  const minutosSinActualizar = min(n.ultimaActualizacionMs ?? n.creadaEnMs, ahoraMs);
  const bloqueo = viva && n.tipo === "bloqueo";
  return {
    viva,
    minutosAbierta,
    minutosSinActualizar,
    debeActualizar: bloqueo && minutosSinActualizar >= MINUTOS_ACTUALIZAR_BLOQUEO,
    proponerReasignar: bloqueo && minutosAbierta > MINUTOS_PROPONER_REASIGNAR,
    ausenciaVencida: viva && n.tipo === "ausencia" && n.regresoEstimadoMs != null && ahoraMs > n.regresoEstimadoMs,
  };
}

/** Orden para la coordinación: primero lo que exige acción (sin atender, bloqueos sin noticias), luego lo más antiguo. */
export function ordenarNovedades(lista, ahoraMs = Date.now()) {
  const peso = (n) => {
    const s = situacionNovedad(n, ahoraMs);
    if (!s.viva) return 4;
    if (n.estado === "abierta") return n.tipo === "ausencia" ? 1 : 0;
    return s.debeActualizar || s.ausenciaVencida ? 2 : 3;
  };
  return [...lista].sort((a, b) => peso(a) - peso(b) || a.creadaEnMs - b.creadaEnMs);
}
