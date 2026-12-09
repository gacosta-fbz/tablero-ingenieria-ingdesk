// Lógica de dominio para el pipeline de Interventoría: 13 etapas fijas,
// secuenciales, con la regla de exclusión analista/revisor.
// Ver docs/DATA-MODEL.md §3.

/**
 * Plantilla fija de las 13 etapas, en orden. `revisaIndices` lista qué
 * etapas anteriores audita cada etapa de revisión.
 */
export const PLANTILLA_ETAPAS = Object.freeze([
  { indice: 0, nombre: "Trazado de cartografía", fase: "—", rol: "analista", multiplesResponsables: true, revisaIndices: [] },
  { indice: 1, nombre: "Revisión de Inventario", fase: "I", rol: "analista", multiplesResponsables: true, revisaIndices: [] },
  { indice: 2, nombre: "Análisis de Inventario y Viabilidad", fase: "I", rol: "analista", multiplesResponsables: false, revisaIndices: [] },
  { indice: 3, nombre: "Revisión de Análisis de Inventario", fase: "I", rol: "auditor", multiplesResponsables: false, revisaIndices: [2] },
  { indice: 4, nombre: "Trazado de Líneas Eléctricas", fase: "II", rol: "analista", multiplesResponsables: true, revisaIndices: [] },
  { indice: 5, nombre: "Despliegue de NAP y CE", fase: "III", rol: "analista", multiplesResponsables: true, revisaIndices: [] },
  { indice: 6, nombre: "Despliegue de Distribución y Troncal", fase: "III", rol: "analista", multiplesResponsables: true, revisaIndices: [] },
  { indice: 7, nombre: "Revisión de despliegue (NAP/CE/Distribución/Troncal)", fase: "III", rol: "auditor", multiplesResponsables: false, revisaIndices: [5, 6] },
  { indice: 8, nombre: "Alistamiento de Cartera e Inventario de Vanos", fase: "IV", rol: "analista", multiplesResponsables: false, revisaIndices: [] },
  { indice: 9, nombre: "Inventario de Plano", fase: "IV", rol: "analista", multiplesResponsables: false, revisaIndices: [] },
  { indice: 10, nombre: "Exportación QGIS a AutoCAD", fase: "IV", rol: "analista", multiplesResponsables: false, revisaIndices: [] },
  { indice: 11, nombre: "Verificación Final", fase: "V", rol: "auditor", multiplesResponsables: false, revisaIndices: [8, 9, 10] },
  { indice: 12, nombre: "Copia de información de capas (Geopackage)", fase: "V", rol: "analista", multiplesResponsables: false, revisaIndices: [] },
]);

const ETAPA_CERRADA = new Set(["finalizada", "descartada"]);

/** Etapas que revisan a la etapa `indice` (p. ej. la 7 revisa a la 5 y la 6). */
export function revisoresDe(indice) {
  return PLANTILLA_ETAPAS.filter((e) => e.revisaIndices.includes(indice)).map((e) => e.indice);
}

/**
 * ¿Puede iniciarse (pasar a "en_curso") la etapa `indice`?
 * Regla: estrictamente secuencial — la anterior debe estar "finalizada" —
 * salvo que sea la misma etapa (varios analistas trabajándola a la vez).
 *
 * @param {Array<{indice:number, estado:string}>} etapas todas las etapas del proyecto, indexables por índice
 * @param {number} indice etapa que se quiere iniciar
 * @returns {{ok:true}|{ok:false, error:string}}
 */
export function puedeIniciarEtapa(etapas, indice) {
  const etapa = etapas.find((e) => e.indice === indice);
  if (!etapa) return { ok: false, error: `Etapa ${indice} no existe en este proyecto.` };
  if (etapa.estado === "en_curso") return { ok: true }; // ya en curso, se suma otro responsable
  if (indice === 0) return { ok: true };
  const anterior = etapas.find((e) => e.indice === indice - 1);
  // "descartada" = la etapa no aplica a este proyecto: cuenta como cerrada.
  if (!anterior || !ETAPA_CERRADA.has(anterior.estado)) {
    return {
      ok: false,
      error: `La etapa ${indice} no puede iniciar: la etapa ${indice - 1} (${anterior?.nombre ?? "?"}) no está finalizada.`,
    };
  }
  return { ok: true };
}

/**
 * Valida la regla de exclusión: quien revisa no puede haber participado
 * como responsable en ninguna de las etapas que está revisando.
 *
 * @param {Array<{indice:number, responsables:string[]}>} etapas
 * @param {number} indiceEtapaRevisora
 * @param {string[]} uidsPropuestos responsables que se quieren asignar a la etapa revisora
 * @returns {{ok:true}|{ok:false, error:string, conflictos:string[]}}
 */
export function validarExclusionRevisor(etapas, indiceEtapaRevisora, uidsPropuestos) {
  const etapaRevisora = PLANTILLA_ETAPAS.find((e) => e.indice === indiceEtapaRevisora);
  if (!etapaRevisora || etapaRevisora.rol !== "auditor") {
    return { ok: true }; // no es una etapa de revisión, la regla no aplica
  }
  const uidsExcluidos = new Set();
  for (const idxRevisada of etapaRevisora.revisaIndices) {
    const etapaRevisada = etapas.find((e) => e.indice === idxRevisada);
    for (const uid of etapaRevisada?.responsables ?? []) uidsExcluidos.add(uid);
  }
  const conflictos = uidsPropuestos.filter((uid) => uidsExcluidos.has(uid));
  if (conflictos.length > 0) {
    return {
      ok: false,
      error: "Quien participó como analista en la(s) etapa(s) revisada(s) no puede ser el revisor.",
      conflictos,
    };
  }
  return { ok: true };
}

/**
 * Versión completa de la regla de exclusión que aplica el servidor
 * (supabase/migrations/0003_interventoria.sql#asignar_responsables_etapa),
 * en los dos sentidos:
 *   a) en una etapa de revisión no puede quedar nadie que trabajó en las
 *      etapas que revisa;
 *   b) en una etapa revisada no puede trabajar nadie que ya es revisor de
 *      la etapa que la revisa.
 * Además valida el máximo de responsables de la etapa.
 *
 * @param {Array<{indice:number, responsables:string[]}>} etapas
 * @param {number} indice etapa a la que se quieren asignar responsables
 * @param {string[]} uidsPropuestos
 * @returns {{ok:true, conflictos:string[]}|{ok:false, error:string, conflictos:string[]}}
 */
export function validarAsignacionEtapa(etapas, indice, uidsPropuestos) {
  const plantilla = PLANTILLA_ETAPAS.find((e) => e.indice === indice);
  if (!plantilla) return { ok: false, error: `Etapa ${indice} no existe.`, conflictos: [] };
  const unicos = [...new Set(uidsPropuestos)];
  if (!plantilla.multiplesResponsables && unicos.length > 1) {
    return { ok: false, error: `La etapa "${plantilla.nombre}" admite un solo responsable.`, conflictos: [] };
  }
  const relacionadas = [...plantilla.revisaIndices, ...revisoresDe(indice)];
  const excluidos = new Set();
  for (const idx of relacionadas) {
    for (const uid of etapas.find((e) => e.indice === idx)?.responsables ?? []) excluidos.add(uid);
  }
  const conflictos = unicos.filter((uid) => excluidos.has(uid));
  if (conflictos.length > 0) {
    return { ok: false, error: "Quien trabaja en una etapa no puede revisarla (ni al revés).", conflictos };
  }
  return { ok: true, conflictos: [] };
}

/**
 * Tiempo de una etapa a partir de su bitácora (`eventos_etapa`): tiempo
 * trabajado (excluye pausas), tiempo en pausa, y desde/hasta.
 * Tipos que cuentan: iniciada, pausada, reanudada, finalizada, descartada,
 * reabierta. Los demás (responsables, entregable) son informativos.
 *
 * @param {Array<{tipo:string, timestampMs:number}>} eventos de UNA etapa
 * @param {number} ahoraMs
 * @returns {{activoMs:number, pausadoMs:number, inicioMs:number|null, finMs:number|null, abierta:boolean}}
 */
export function duracionEtapa(eventos, ahoraMs) {
  const ordenados = [...eventos].sort((a, b) => a.timestampMs - b.timestampMs);
  let activoMs = 0;
  let pausadoMs = 0;
  let inicioMs = null;
  let finMs = null;
  let tramoDesde = null; // inicio del tramo trabajando vigente
  let pausaDesde = null;

  for (const ev of ordenados) {
    const t = ev.timestampMs;
    switch (ev.tipo) {
      case "iniciada":
      case "reabierta":
        if (ev.tipo === "iniciada" && inicioMs == null) inicioMs = t;
        if (ev.tipo === "reabierta" && inicioMs == null) break; // reabrir algo que nunca empezó vuelve a "pendiente"
        finMs = null;
        tramoDesde = t;
        pausaDesde = null;
        break;
      case "pausada":
        if (tramoDesde != null) activoMs += t - tramoDesde;
        tramoDesde = null;
        pausaDesde = t;
        break;
      case "reanudada":
        if (pausaDesde != null) pausadoMs += t - pausaDesde;
        pausaDesde = null;
        tramoDesde = t;
        break;
      case "finalizada":
      case "descartada":
        if (tramoDesde != null) activoMs += t - tramoDesde;
        if (pausaDesde != null) pausadoMs += t - pausaDesde;
        tramoDesde = null;
        pausaDesde = null;
        finMs = t;
        break;
      default:
        break;
    }
  }
  const abierta = tramoDesde != null || pausaDesde != null;
  if (tramoDesde != null) activoMs += ahoraMs - tramoDesde;
  if (pausaDesde != null) pausadoMs += ahoraMs - pausaDesde;
  return { activoMs, pausadoMs, inicioMs, finMs, abierta };
}

/**
 * Métricas agregadas de Interventoría: horas trabajadas promedio por etapa
 * (solo etapas finalizadas, para no mezclar trabajo a medias), total por
 * fase y por proyecto.
 *
 * @param {Array<{proyectoId:string, indice:number, estado:string}>} etapas
 * @param {Record<string, Array<{tipo:string,timestampMs:number}>>} eventosPorEtapa clave `${proyectoId}:${indice}`
 * @param {number} ahoraMs
 * @returns {{
 *   porEtapa: Array<{indice:number, nombre:string, fase:string, promedioHoras:number|null, finalizadas:number}>,
 *   porFase: Array<{fase:string, promedioHoras:number|null, proyectos:number}>,
 *   porProyecto: Record<string, {horasTrabajadas:number, horasPausa:number, etapasCerradas:number}>
 * }}
 */
export function metricasInterventoria(etapas, eventosPorEtapa, ahoraMs) {
  const MS_H = 3_600_000;
  const acumEtapa = new Map(); // indice -> {suma, n}
  const faseProyecto = new Map(); // `${fase}|${proyecto}` -> {ms, completa}
  const porProyecto = {};

  for (const e of etapas) {
    const plantilla = PLANTILLA_ETAPAS.find((p) => p.indice === e.indice);
    const d = duracionEtapa(eventosPorEtapa[`${e.proyectoId}:${e.indice}`] ?? [], ahoraMs);
    const proy = (porProyecto[e.proyectoId] ??= { horasTrabajadas: 0, horasPausa: 0, etapasCerradas: 0 });
    proy.horasTrabajadas += d.activoMs / MS_H;
    proy.horasPausa += d.pausadoMs / MS_H;
    if (ETAPA_CERRADA.has(e.estado)) proy.etapasCerradas += 1;

    if (e.estado === "finalizada") {
      const a = acumEtapa.get(e.indice) ?? { suma: 0, n: 0 };
      a.suma += d.activoMs;
      a.n += 1;
      acumEtapa.set(e.indice, a);
    }
    const clave = `${plantilla.fase}|${e.proyectoId}`;
    const f = faseProyecto.get(clave) ?? { ms: 0, completa: true };
    f.ms += d.activoMs;
    if (!ETAPA_CERRADA.has(e.estado)) f.completa = false;
    faseProyecto.set(clave, f);
  }

  const porEtapa = PLANTILLA_ETAPAS.map((p) => {
    const a = acumEtapa.get(p.indice);
    return { indice: p.indice, nombre: p.nombre, fase: p.fase, promedioHoras: a ? a.suma / a.n / MS_H : null, finalizadas: a?.n ?? 0 };
  });

  const fases = [...new Set(PLANTILLA_ETAPAS.map((p) => p.fase))];
  const porFase = fases.map((fase) => {
    const completas = [...faseProyecto.entries()].filter(([k, v]) => k.startsWith(`${fase}|`) && v.completa);
    const suma = completas.reduce((s, [, v]) => s + v.ms, 0);
    return { fase, promedioHoras: completas.length ? suma / completas.length / MS_H : null, proyectos: completas.length };
  });

  return { porEtapa, porFase, porProyecto };
}
