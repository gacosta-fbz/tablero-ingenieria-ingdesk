// Rendimiento de un auditor en un periodo, a partir de sus asignaciones
// cerradas. Funciones puras: las usa la vista "Histórico y rendimiento".
//
// Tiempo efectivo de cada formulario: los formularios llegan en paquetes, así
// que contar desde la asignación mezclaría la espera en cola. Se toma desde
// lo último entre (su asignación, el cierre anterior del mismo auditor) hasta
// su cierre, se descuentan pausas (activas, por falla y la espera de ayuda de
// ese formulario) y se limita a MAX_EFECTIVO_MIN para que una noche o un fin
// de semana entre dos cierres no dañe la cifra.
import { minutosEntre } from "./auditoria.js";
import { minutosEnPausa, trabajoFueraDeHorario } from "./pausas.js";

export const MAX_EFECTIVO_MIN = 120;

/** Fecha local YYYY-MM-DD de `ms` en `zona`. */
export function fechaLocal(ms, zona = "America/Bogota") {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

const ritmo = (estandar, trabajado) => (trabajado > 0 ? Math.round((estandar / trabajado) * 100) : null);

/**
 * @param {Array<{codigo, tipo, estado, asignadoEnMs, cerradoEnMs, slaMin}>} asignaciones
 * @param {{ pausas?: Array, zona?: string }} opciones
 * @returns {{ filas, resumen, dias }}
 *   filas: las cerradas, con efectivoMin y aTiempo (solo auditorías completadas);
 *   resumen: totales del periodo; dias: lo mismo por día local, del más reciente al más antiguo.
 */
export function rendimiento(asignaciones, { pausas = [], zona = "America/Bogota" } = {}) {
  const cerradas = asignaciones
    .filter((a) => a.cerradoEnMs != null && !["pendiente", "no_auditable_solicitada", "esperando_sytex"].includes(a.estado))
    .sort((a, b) => a.cerradoEnMs - b.cerradoEnMs);

  // Lo que el auditor cerró él mismo marca el ritmo (lo reasignado o devuelto no).
  const propias = new Set(["completada", "no_auditable"]);
  let cierreAnterior = null;
  const filas = cerradas.map((a) => {
    let efectivoMin = null;
    if (propias.has(a.estado)) {
      const inicio = Math.min(a.cerradoEnMs, Math.max(a.asignadoEnMs, cierreAnterior ?? a.asignadoEnMs));
      const bruto = minutosEntre(inicio, a.cerradoEnMs);
      const pausado = Math.min(bruto, minutosEnPausa(inicio, a.cerradoEnMs, trabajoFueraDeHorario(pausas, a.cerradoEnMs), a.codigo));
      efectivoMin = Math.min(MAX_EFECTIVO_MIN, bruto - pausado);
      cierreAnterior = a.cerradoEnMs;
    }
    const cuenta = a.tipo === "auditoria" && a.estado === "completada";
    return {
      ...a,
      efectivoMin,
      fecha: fechaLocal(a.cerradoEnMs, zona),
      aTiempo: cuenta && a.slaMin ? efectivoMin <= a.slaMin : null,
      cuenta,
    };
  });

  return { filas, resumen: resumirFilas(filas), dias: porDiaDe(filas) };
}

/** Totales de un conjunto de filas ya calculadas por `rendimiento` (de una o varias personas). */
export function resumirFilas(lista) {
  const validas = lista.filter((f) => f.cuenta);
  const conSla = validas.filter((f) => f.slaMin);
  const estandarMin = conSla.reduce((s, f) => s + f.slaMin, 0);
  const trabajadoMin = conSla.reduce((s, f) => s + f.efectivoMin, 0);
  const aTiempo = conSla.filter((f) => f.aTiempo).length;
  return {
    validadas: validas.length,
    aTiempo,
    pctATiempo: conSla.length ? Math.round((aTiempo / conSla.length) * 100) : null,
    estandarMin,
    trabajadoMin,
    ritmo: ritmo(estandarMin, trabajadoMin),
    promedioMin: conSla.length ? Math.round(trabajadoMin / conSla.length) : null,
    revisiones: lista.filter((f) => f.tipo === "revision" && f.estado === "completada").length,
    noAuditables: lista.filter((f) => f.estado === "no_auditable").length,
    cerradasPorOtro: lista.filter((f) => f.estado === "cerrada_por_otro").length,
    reasignadas: lista.filter((f) => f.estado === "reasignada" || f.estado === "devuelta").length,
  };
}

/** Los mismos totales por día local, del más reciente al más antiguo. */
export function porDiaDe(filas) {
  const porDia = new Map();
  for (const f of filas) (porDia.get(f.fecha) ?? porDia.set(f.fecha, []).get(f.fecha)).push(f);
  return [...porDia.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([fecha, lista]) => ({ fecha, ...resumirFilas(lista) }));
}

/** Muestra mínima para comparar el ritmo de una persona (con menos, el dato es poco confiable). */
export const MUESTRA_MINIMA = 5;
