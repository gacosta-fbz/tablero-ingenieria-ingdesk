// Pausas del colaborador y su efecto en los tiempos.
// Una pausa: { id, colaboradorId, tipo: 'activa'|'falla'|'ayuda', jornada,
// codigo, inicioMs, finMs|null, cuenta, motivo, correccion }.
import { minutosEntre } from "./auditoria.js";
import { horaDePared } from "./sytexImport.js";

export const TIPOS_PAUSA = Object.freeze({
  activa: "Pausa activa",
  falla: "Pausa por falla",
  ayuda: "Esperando ayuda",
  // Tramos calculados (no se registran: salen del horario, las ausencias y las revisiones)
  fuera_horario: "Fuera del horario",
  almuerzo: "Almuerzo",
  ausencia: "Ausencia",
  revision: "Atendiendo una revisión",
});

/** Minutos mínimos para que una pausa activa cuente. */
export const MINUTOS_MINIMOS_PAUSA = 10;

/**
 * Pausas que detienen el reloj de un formulario: las activas que cuentan y
 * las de falla (todas sus asignaciones), y la de ayuda de ese mismo código.
 */
function detienenReloj(pausas, codigo) {
  return pausas.filter((p) => (p.tipo === "activa" && p.cuenta !== false) || p.tipo === "falla"
    || (p.tipo === "ayuda" && codigo && p.codigo === codigo)
    || p.tipo === "fuera_horario" || p.tipo === "almuerzo" || p.tipo === "ausencia"
    // Atender una revisión detiene los demás formularios, no la revisión misma.
    || (p.tipo === "revision" && p.codigo !== codigo));
}

const aMinutos = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const fechaYMD = (ms, zona) => new Intl.DateTimeFormat("en-CA", { timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const enZona = (ymd, minutos, zona) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return horaDePared(y, m, d, Math.floor(minutos / 60), minutos % 60, 0, zona);
};
const sumarDia = (ymd, n) => new Date(Date.UTC(...ymd.split("-").map((x, i) => Number(x) - (i === 1 ? 1 : 0))) + n * 86400e3).toISOString().slice(0, 10);
const diaSemana = (ymd) => { const d = new Date(`${ymd}T12:00:00Z`).getUTCDay(); return d === 0 ? 7 : d; };

/**
 * Tramos en que no corre el reloj por horario dentro de [desdeMs, hastaMs]:
 * fuera de la jornada (noches, días sin trabajo) y el almuerzo.
 * `horario` = { zonaHoraria, dias: {"1": {inicio, fin} | null, …}, almuerzoInicio, almuerzoFin }.
 */
export function tramosFueraDeHorario(desdeMs, hastaMs, horario) {
  if (!horario?.zonaHoraria || !horario?.dias || !(hastaMs > desdeMs)) return [];
  const zona = horario.zonaHoraria;
  const libres = [];
  let cursor = desdeMs; // inicio del tiempo libre aún sin cerrar
  const ultimo = fechaYMD(hastaMs, zona);
  for (let dia = fechaYMD(desdeMs, zona), n = 0; dia <= ultimo && n < 400; dia = sumarDia(dia, 1), n++) {
    const j = horario.dias[diaSemana(dia)] ?? horario.dias[String(diaSemana(dia))];
    const ini = aMinutos(j?.inicio), fin = aMinutos(j?.fin);
    if (ini === null || fin === null || fin <= ini) continue; // día libre: sigue el tramo abierto
    const trabajo = [[enZona(dia, ini, zona), enZona(dia, fin, zona)]];
    const ai = aMinutos(horario.almuerzoInicio), af = aMinutos(horario.almuerzoFin);
    if (ai !== null && af !== null && ai > ini && af < fin && af > ai) {
      const [a, b] = [enZona(dia, ai, zona), enZona(dia, af, zona)];
      trabajo.splice(0, 1, [trabajo[0][0], a], [b, trabajo[0][1]]);
      libres.push({ tipo: "almuerzo", inicioMs: Math.max(a, desdeMs), finMs: Math.min(b, hastaMs) });
    }
    libres.push({ tipo: "fuera_horario", inicioMs: cursor, finMs: Math.min(trabajo[0][0], hastaMs) });
    cursor = Math.max(cursor, trabajo.at(-1)[1]);
  }
  libres.push({ tipo: "fuera_horario", inicioMs: cursor, finMs: hastaMs });
  return libres.filter((t) => t.finMs > t.inicioMs);
}

/**
 * Si alguien cerró un formulario fuera de su horario (o en el almuerzo), estaba
 * trabajando: ese tramo no se descuenta. Se quita de `pausas` el tramo de
 * horario que contiene el cierre; los demás (la noche anterior, etc.) siguen.
 */
export function trabajoFueraDeHorario(pausas, cierreMs) {
  return pausas.filter((p) => !((p.tipo === "fuera_horario" || p.tipo === "almuerzo") && p.inicioMs < cierreMs && cierreMs <= p.finMs));
}

/**
 * Todo lo que detiene el reloj de una persona, además de sus pausas registradas:
 * horario (noches, fines de semana, almuerzo), sus ausencias avisadas (desde el
 * aviso hasta que se cierra o hasta la hora de regreso que dio) y el tiempo que
 * pasa atendiendo revisiones (desde que la inicia hasta que la responde).
 */
export function tramosSinReloj({ desdeMs, hastaMs, horario = null, ausencias = [], revisiones = [] }) {
  const tramos = tramosFueraDeHorario(desdeMs, hastaMs, horario);
  for (const n of ausencias) {
    const fin = n.cerradaEnMs ?? n.regresoEstimadoMs ?? hastaMs;
    if (n.creadaEnMs != null) tramos.push({ tipo: "ausencia", inicioMs: n.creadaEnMs, finMs: Math.min(fin, hastaMs) });
  }
  for (const r of revisiones) {
    if (r.iniciadoEnMs == null) continue;
    tramos.push({ tipo: "revision", codigo: r.codigo, inicioMs: r.iniciadoEnMs, finMs: r.respondidoEnMs ?? r.cerradoEnMs ?? hastaMs });
  }
  return tramos.filter((t) => t.finMs > t.inicioMs);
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
  // Por qué se detuvo (cada motivo por separado; pueden solaparse entre sí).
  const motivos = {};
  for (const tipo of new Set(pausas.map((p) => p.tipo))) {
    const m = minutosEnPausa(asignadoEnMs, ahoraMs, pausas.filter((p) => p.tipo === tipo), codigo);
    if (m > 0) motivos[tipo] = m;
  }
  return { minutos, bruto, pausados, motivos, sla, atrasada: !!sla && minutos > sla, exceso: sla ? Math.max(0, minutos - sla) : 0 };
}

/** "Detenido 1 h 10 min: Almuerzo 60 min · Pausa activa 10 min" (para el title de la celda). */
export function textoMotivos(tiempo) {
  const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`);
  const partes = Object.entries(tiempo?.motivos ?? {}).map(([t, m]) => `${TIPOS_PAUSA[t] ?? t} ${hm(m)}`);
  return partes.length ? `Reloj detenido ${hm(tiempo.pausados)}: ${partes.join(" · ")}` : "";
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
