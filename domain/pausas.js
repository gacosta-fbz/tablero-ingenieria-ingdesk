// Pausas del colaborador y su efecto en los tiempos.
// Una pausa: { id, colaboradorId, tipo: 'activa'|'falla'|'ayuda', jornada,
// codigo, inicioMs, finMs|null, cuenta, motivo, correccion }.
import { minutosEntre } from "./auditoria.js";

export const TIPOS_PAUSA = Object.freeze({
  activa: "Pausa activa",
  falla: "Pausa por falla",
  ayuda: "Esperando ayuda",
});

/** Minutos mínimos para que una pausa activa cuente. */
export const MINUTOS_MINIMOS_PAUSA = 10;

/**
 * Pausas que detienen el reloj de un formulario: las activas que cuentan y
 * las de falla (todas sus asignaciones), y la de ayuda de ese mismo código.
 */
function detienenReloj(pausas, codigo) {
  return pausas.filter((p) => (p.tipo === "activa" && p.cuenta !== false) || p.tipo === "falla"
    || (p.tipo === "ayuda" && codigo && p.codigo === codigo));
}

/** Minutos de pausa (sin contar dos veces lo que se solapa) dentro de [desdeMs, hastaMs]. */
export function minutosEnPausa(desdeMs, hastaMs, pausas, codigo = null) {
  const tramos = detienenReloj(pausas, codigo)
    .map((p) => [Math.max(desdeMs, p.inicioMs), Math.min(hastaMs, p.finMs ?? hastaMs)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0, ini = null, fin = null;
  for (const [a, b] of tramos) {
    if (fin === null || a > fin) {
      if (fin !== null) total += fin - ini;
      ini = a; fin = b;
    } else {
      fin = Math.max(fin, b);
    }
  }
  if (fin !== null) total += fin - ini;
  return Math.round(total / 60000);
}

/**
 * Tiempo de un formulario descontando pausas: { minutos (netos), bruto,
 * pausados, sla, atrasada, exceso }.
 */
export function atrasoNeto(asignadoEnMs, slaMinutos, ahoraMs, pausas = [], codigo = null) {
  const bruto = minutosEntre(asignadoEnMs, ahoraMs);
  const pausados = Math.min(bruto, minutosEnPausa(asignadoEnMs, ahoraMs, pausas, codigo));
  const minutos = bruto - pausados;
  const sla = slaMinutos ?? null;
  return { minutos, bruto, pausados, sla, atrasada: !!sla && minutos > sla, exceso: sla ? Math.max(0, minutos - sla) : 0 };
}

const partesLocales = (ms, zona) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
  timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
}).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));

/** "AM" antes de las 12 en la zona dada, "PM" después. */
export function jornadaEn(ms, zona = "America/Bogota") {
  return Number(partesLocales(ms, zona).hour) < 12 ? "AM" : "PM";
}

const diaEn = (ms, zona) => { const p = partesLocales(ms, zona); return `${p.year}-${p.month}-${p.day}`; };

/**
 * Situación de pausas de una persona en `ahoraMs`:
 *  { enCurso: pausa abierta más relevante (falla > activa > ayuda) | null,
 *    activa, falla, ayudas[], jornada, am, pm (pausa activa del día que cuenta, o null),
 *    puedeIniciar, minutosEnCurso, excedida }.
 */
export function estadoPausas(pausas, ahoraMs, { zona = "America/Bogota", sugeridaMin = 15 } = {}) {
  const abiertas = pausas.filter((p) => p.finMs == null);
  const activa = abiertas.find((p) => p.tipo === "activa") ?? null;
  const falla = abiertas.find((p) => p.tipo === "falla") ?? null;
  const ayudas = abiertas.filter((p) => p.tipo === "ayuda");
  const hoy = diaEn(ahoraMs, zona);
  const delDia = (j) => pausas.find((p) => p.tipo === "activa" && p.jornada === j && p.cuenta !== false && p.finMs != null
    && diaEn(p.inicioMs, zona) === hoy) ?? null;
  const am = delDia("AM"), pm = delDia("PM");
  const jornada = jornadaEn(ahoraMs, zona);
  const minutosEnCurso = activa ? minutosEntre(activa.inicioMs, ahoraMs) : 0;
  return {
    enCurso: falla ?? activa ?? ayudas[0] ?? null,
    activa, falla, ayudas, jornada, am, pm,
    puedeIniciar: !activa && !falla && !(jornada === "AM" ? am : pm),
    minutosEnCurso,
    excedida: !!activa && minutosEnCurso > sugeridaMin,
  };
}

/** Minutos de pausa activa que todavía le corresponden hoy (para la capacidad). */
export function pausasPendientesMin(estado, sugeridaMin) {
  if (estado.jornada === "AM") return ((estado.am || estado.activa?.jornada === "AM") ? 0 : sugeridaMin) + (estado.pm ? 0 : sugeridaMin);
  return (estado.pm || estado.activa) ? 0 : sugeridaMin;
}

/** Duración en minutos de una pausa terminada (o hasta `ahoraMs` si sigue). */
export const duracionPausa = (p, ahoraMs = Date.now()) => minutosEntre(p.inicioMs, p.finMs ?? ahoraMs);
