// Reloj de los formularios: además de las pausas registradas, no corre fuera
// del horario del país (noches, fines de semana, almuerzo), durante una
// ausencia avisada ni mientras el auditor atiende una revisión.
// Ver domain/pausas.js (tramosSinReloj, atrasoNeto).
import { listarHorarios, listarAusencias, listarRevisionesAtendidas } from "./api.js";
import { tramosSinReloj, atrasoNeto, trabajoFueraDeHorario } from "./domain/pausas.js";

const norm = (s) => (s ?? "").trim().toLowerCase();

/**
 * Carga lo necesario para calcular tiempos desde `desdeMs` (la asignación viva más antigua).
 * `auditorId` limita a una persona (vista del auditor); sin él, a todo el equipo.
 */
export async function prepararReloj({ desdeMs, auditorId = null, horarios = null }) {
  const desdeISO = new Date(desdeMs).toISOString();
  const [hs, ausencias, revisiones] = await Promise.all([
    horarios ?? listarHorarios().catch(() => []),
    listarAusencias({ colaboradorId: auditorId, desdeISO }).catch(() => []),
    listarRevisionesAtendidas({ auditorId, desdeISO }).catch(() => []),
  ]);
  return { horarios: hs, ausencias, revisiones };
}

/**
 * Tiempo neto de una asignación (lo mismo que atrasoNeto, con `motivos`).
 * `persona` = { uid, pais }; `pausas` = las pausas registradas de esa persona.
 */
export function tiempoDe(reloj, persona, asignacion, slaMin, hastaMs, pausas = []) {
  const desdeMs = asignacion.asignadoEnMs;
  let todas = pausas.concat(tramosDePersona(reloj, persona, desdeMs, hastaMs));
  // Cerrado fuera de horario o en el almuerzo: estaba trabajando, ese tramo cuenta.
  if (asignacion.cerradoEnMs != null && hastaMs === asignacion.cerradoEnMs) todas = trabajoFueraDeHorario(todas, hastaMs);
  return atrasoNeto(desdeMs, slaMin, hastaMs, todas, asignacion.codigo);
}

/** Tramos sin reloj de una persona en [desdeMs, hastaMs] (para sumarlos a sus pausas). */
export function tramosDePersona(reloj, persona, desdeMs, hastaMs) {
  if (!reloj) return [];
  return tramosSinReloj({
    desdeMs, hastaMs,
    horario: reloj.horarios?.find((h) => norm(h.pais) === norm(persona?.pais)) ?? null,
    ausencias: reloj.ausencias.filter((n) => n.colaboradorId === persona?.uid),
    revisiones: reloj.revisiones.filter((r) => r.auditorId === persona?.uid),
  });
}
