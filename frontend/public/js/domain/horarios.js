// Horarios por país: validación y conversión a la hora de quien mira.
// Un horario es { pais, zonaHoraria, dias: {"1": {inicio, fin} | null, … "7"},
// almuerzoInicio, almuerzoFin } con horas "HH:MM" en la zona del país
// (1 = lunes … 7 = domingo).
import { horaDePared } from "./sytexImport.js";

export const DIAS_SEMANA = Object.freeze([
  { n: 1, nombre: "Lunes", corto: "L" },
  { n: 2, nombre: "Martes", corto: "M" },
  { n: 3, nombre: "Miércoles", corto: "X" },
  { n: 4, nombre: "Jueves", corto: "J" },
  { n: 5, nombre: "Viernes", corto: "V" },
  { n: 6, nombre: "Sábado", corto: "S" },
  { n: 7, nombre: "Domingo", corto: "D" },
]);

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const aMin = (hhmm) => {
  const m = HHMM.exec(hhmm ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Lista de errores (vacía = válido). Mismas reglas que guardar_horario_pais. */
export function validarHorario(h) {
  const errores = [];
  if (!h?.zonaHoraria) errores.push("Falta la zona horaria.");
  let alguno = false;
  for (const { n, nombre } of DIAS_SEMANA) {
    const d = h?.dias?.[n];
    if (!d) continue;
    const i = aMin(d.inicio), f = aMin(d.fin);
    if (i === null || f === null) errores.push(`${nombre}: hora inválida.`);
    else if (i >= f) errores.push(`${nombre}: el inicio debe ser anterior al fin.`);
    alguno = true;
  }
  if (!alguno) errores.push("Marca al menos un día de trabajo.");
  const ai = h?.almuerzoInicio || null, af = h?.almuerzoFin || null;
  if (!!ai !== !!af) errores.push("El almuerzo necesita inicio y fin.");
  else if (ai && !(aMin(ai) < aMin(af))) errores.push("Almuerzo: el inicio debe ser anterior al fin.");
  return errores;
}

/** Fecha "YYYY-MM-DD" de `ms` en `zona`. */
export function fechaEnZona(ms, zona) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/**
 * Convierte "HH:MM" de la zona `origen` (en la fecha `fechaYMD` de esa zona)
 * a la zona `destino`. Devuelve { hhmm, dias } donde `dias` es -1, 0 o +1
 * si en destino cae en el día anterior o siguiente.
 */
export function convertirHora(hhmm, origen, destino, fechaYMD) {
  const min = aMin(hhmm);
  if (min === null) return null;
  const [y, m, d] = fechaYMD.split("-").map(Number);
  const ms = horaDePared(y, m, d, Math.floor(min / 60), min % 60, 0, origen);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: destino, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const dias = Math.round((Date.UTC(+p.year, +p.month - 1, +p.day) - Date.UTC(y, m - 1, d)) / 86_400_000);
  return { hhmm: `${p.hour}:${p.minute}`, dias };
}

/** Diferencia en horas entre dos zonas en un instante (destino − origen). */
export function diferenciaHoras(origen, destino, ms = Date.now()) {
  const fecha = fechaEnZona(ms, origen);
  const r = convertirHora("12:00", origen, destino, fecha);
  return (aMin(r.hhmm) - 12 * 60 + r.dias * 1440) / 60;
}

/**
 * El horario día por día pasado a la zona `destino`, para la semana que
 * contiene `ahoraMs` (así respeta cambios de horario de verano).
 * Devuelve [{ n, nombre, inicio, fin, inicioLocal, finLocal }] (null si no trabaja).
 */
export function horarioEnZona(h, destino, ahoraMs = Date.now()) {
  const hoy = fechaEnZona(ahoraMs, h.zonaHoraria);
  const [y, m, d] = hoy.split("-").map(Number);
  const diaHoy = ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1; // 1 = lunes
  return DIAS_SEMANA.map(({ n, nombre }) => {
    const t = h.dias?.[n];
    if (!t) return { n, nombre, inicio: null, fin: null, inicioLocal: null, finLocal: null };
    const fecha = new Date(Date.UTC(y, m - 1, d + (n - diaHoy))).toISOString().slice(0, 10);
    return {
      n, nombre, inicio: t.inicio, fin: t.fin,
      inicioLocal: convertirHora(t.inicio, h.zonaHoraria, destino, fecha),
      finLocal: convertirHora(t.fin, h.zonaHoraria, destino, fecha),
    };
  });
}

/** "L-J 07:00–16:30 · V 07:00–16:00" agrupando días seguidos con la misma jornada. */
export function resumenHorario(dias) {
  const grupos = [];
  for (const { n, corto } of DIAS_SEMANA) {
    const t = dias?.[n];
    const clave = t ? `${t.inicio}–${t.fin}` : null;
    const ultimo = grupos[grupos.length - 1];
    if (clave && ultimo && ultimo.clave === clave && ultimo.hasta === n - 1) {
      ultimo.hasta = n; ultimo.cortoHasta = corto;
    } else if (clave) {
      grupos.push({ clave, desde: n, hasta: n, cortoDesde: corto, cortoHasta: corto });
    }
  }
  return grupos.map((g) => `${g.cortoDesde}${g.hasta > g.desde ? `-${g.cortoHasta}` : ""} ${g.clave}`).join(" · ") || "Sin días de trabajo";
}
