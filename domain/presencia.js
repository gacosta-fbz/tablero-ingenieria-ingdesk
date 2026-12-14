// Presencia en línea: si alguien tiene el tablero abierto ahora, o cuándo lo
// tuvo por última vez. No depende del horario: se ve a cualquier hora.

/** Minutos sin señal tras los que la última actividad ya no cuenta como "conectado". */
export const MINUTOS_CONECTADO = 4;

const hace = (min) => {
  if (min < 60) return `hace ${Math.max(1, min)} min`;
  if (min < 48 * 60) return `hace ${Math.floor(min / 60)} h`;
  return `hace ${Math.floor(min / 1440)} días`;
};

/**
 * @param {{ enLinea?: {visible: boolean}|null, ultimaActividadMs?: number|null, ahoraMs: number }} x
 *   enLinea: lo que publica su navegador por Realtime (null si no está).
 * @returns {{ estado: 'conectado'|'en_segundo_plano'|'desconectado'|'nunca', texto: string, conectado: boolean }}
 */
export function estadoConexion({ enLinea = null, ultimaActividadMs = null, ahoraMs }) {
  if (enLinea) {
    return enLinea.visible === false
      ? { estado: "en_segundo_plano", texto: "Conectado (tablero en segundo plano)", conectado: true }
      : { estado: "conectado", texto: "Conectado", conectado: true };
  }
  if (ultimaActividadMs == null) return { estado: "nunca", texto: "Aún no ha entrado", conectado: false };
  const min = Math.floor((ahoraMs - ultimaActividadMs) / 60000);
  if (min < MINUTOS_CONECTADO) return { estado: "conectado", texto: "Conectado", conectado: true };
  return { estado: "desconectado", texto: `Desconectado · visto ${hace(min)}`, corto: `Visto ${hace(min)}`, conectado: false };
}
