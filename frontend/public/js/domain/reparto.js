// Reparto de formularios entre varios auditores y sugerencia de reparto.
// Funciones puras: las usa la pantalla Asignar y se prueban en domain/test.

export const CRITERIOS = Object.freeze({
  nivelar: "Nivelar carga",
  tiempo: "Igual tiempo",
  cantidad: "Igual cantidad",
});

const DIA_SEMANA = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const aMin = (hhmm) => {
  const m = /^(\d{2}):(\d{2})/.exec(hhmm ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * Dónde está un colaborador respecto a su horario en `ahoraMs`.
 * Devuelve { estado: "en_jornada" | "almuerzo" | "fuera" | "sin_horario", minutosRestantes }
 * donde minutosRestantes es lo que le queda de jornada sin contar el almuerzo.
 */
export function estadoJornada(horario, ahoraMs = Date.now()) {
  if (!horario?.zonaHoraria) return { estado: "sin_horario", minutosRestantes: null };
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: horario.zonaHoraria, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ahoraMs)).map((x) => [x.type, x.value]));
  const dia = horario.dias?.[DIA_SEMANA[p.weekday]];
  const ahora = Number(p.hour) * 60 + Number(p.minute);
  const ini = aMin(dia?.inicio), fin = aMin(dia?.fin);
  if (ini === null || fin === null || ahora < ini || ahora >= fin) return { estado: "fuera", minutosRestantes: 0 };
  const ai = aMin(horario.almuerzoInicio), af = aMin(horario.almuerzoFin);
  let restantes = fin - ahora;
  if (ai !== null && af !== null) {
    if (ahora >= ai && ahora < af) return { estado: "almuerzo", minutosRestantes: restantes - (af - ahora) };
    if (ahora < ai) restantes -= Math.max(0, Math.min(af, fin) - ai);
  }
  return { estado: "en_jornada", minutosRestantes: Math.max(0, restantes) };
}

/** Bloque en el que trabaja ahora según lo pendiente: "Instalaciones", "Mantenimientos", "ambos" o null (libre). */
export function bloqueEnCurso(carga) {
  const i = carga?.pendientesInstalaciones ?? 0;
  const m = carga?.pendientesMantenimientos ?? 0;
  if (i && m) return "ambos";
  if (i) return "Instalaciones";
  if (m) return "Mantenimientos";
  return null;
}

/**
 * ¿Entra por defecto en un reparto del bloque `bloque`? Activo, en jornada (o sin horario) y libre o en ese bloque.
 * Las correcciones son cortas y siguen al formulario principal: cualquiera en jornada puede tomarlas.
 */
export function disponibleParaBloque({ jornada, bloque: enCurso }, bloque) {
  const enHorario = jornada?.estado === "en_jornada" || jornada?.estado === "sin_horario";
  return enHorario && (bloque === "Correcciones" || enCurso === null || enCurso === bloque);
}

/**
 * Reparte `formularios` ([{ codigo, minutos }], del más antiguo al más nuevo)
 * entre `auditores` ([{ id, cargaMin, fijo? }]).
 *
 * Cada formulario, en orden de antigüedad, va al auditor con menos:
 *  - "nivelar": minutos totales (lo que ya tenía + lo que va recibiendo);
 *  - "tiempo": minutos recibidos en este reparto;
 *  - "cantidad": formularios recibidos en este reparto.
 * Así las plantillas quedan mezcladas y lo más antiguo se reparte primero.
 * `fijo` = cantidad exacta para ese auditor (ajuste manual); el resto se
 * reparte entre los demás. Lo que no cabe queda en `sinAsignar`.
 */
export function repartir(formularios, auditores, criterio = "nivelar") {
  const estado = auditores.map((a, orden) => ({
    id: a.id, orden, fijo: Number.isInteger(a.fijo) && a.fijo >= 0 ? a.fijo : null,
    base: criterio === "nivelar" ? (a.cargaMin ?? 0) : 0, minutos: 0, codigos: [],
  }));
  const sinAsignar = [];
  const clave = (e) => (criterio === "cantidad" ? e.codigos.length : e.base + e.minutos);
  formularios.forEach((f, i) => {
    const faltaFijos = estado.reduce((s, e) => s + (e.fijo === null ? 0 : Math.max(0, e.fijo - e.codigos.length)), 0);
    const quedan = formularios.length - i;
    let candidatos = estado.filter((e) => e.fijo === null || e.codigos.length < e.fijo);
    if (quedan <= faltaFijos) candidatos = candidatos.filter((e) => e.fijo !== null);
    if (candidatos.length === 0) return sinAsignar.push(f.codigo);
    const elegido = candidatos.reduce((mejor, e) =>
      clave(e) < clave(mejor) || (clave(e) === clave(mejor) && (e.codigos.length < mejor.codigos.length
        || (e.codigos.length === mejor.codigos.length && e.orden < mejor.orden))) ? e : mejor);
    elegido.codigos.push(f.codigo);
    elegido.minutos += f.minutos ?? 0;
  });
  return {
    reparto: estado.map((e) => ({ auditorId: e.id, codigos: e.codigos, minutos: e.minutos, totalMin: (auditores[e.orden].cargaMin ?? 0) + e.minutos })),
    sinAsignar,
  };
}

/**
 * Sugerencia: llena la cola de cada auditor hasta `objetivoMin` minutos (o
 * lo que le queda de jornada, si es menos), con los formularios más
 * antiguos primero y nivelando. `auditores`: [{ id, cargaMin, capacidadMin? }].
 * Un auditor deja de recibir cuando su total alcanza el tope (puede pasarse
 * por el último formulario).
 */
export function sugerirReparto(formularios, auditores, objetivoMin) {
  const estado = auditores.map((a, orden) => ({
    id: a.id, orden, total: a.cargaMin ?? 0, codigos: [], minutos: 0,
    tope: Math.min(objetivoMin, a.capacidadMin ?? Infinity),
  }));
  const usados = [];
  for (const f of formularios) {
    const candidatos = estado.filter((e) => e.total < e.tope);
    if (candidatos.length === 0) break;
    const elegido = candidatos.reduce((mejor, e) => (e.total < mejor.total || (e.total === mejor.total && e.orden < mejor.orden) ? e : mejor));
    elegido.codigos.push(f.codigo);
    elegido.minutos += f.minutos ?? 0;
    elegido.total += f.minutos ?? 0;
    usados.push(f.codigo);
  }
  return {
    reparto: estado.map((e) => ({ auditorId: e.id, codigos: e.codigos, minutos: e.minutos, totalMin: e.total })),
    codigos: usados,
  };
}

/**
 * Textos de prioridad ("Sitoc, Otra") → lista en minúsculas sin vacíos.
 * @param {string} texto
 */
export function clavesPrioridad(texto) {
  return String(texto ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/** ¿El formulario es de un proyecto prioritario? (su Proyecto contiene alguna de las claves). */
export function esPrioritario(formulario, claves) {
  const proyecto = String(formulario?.proyecto ?? "").toLowerCase();
  return claves.length > 0 && claves.some((c) => proyecto.includes(c));
}

/**
 * Orden para asignar: primero los prioritarios (p. ej. Sitoc) y, dentro de
 * cada grupo, del más antiguo al más reciente según `enviadoEl`.
 * No modifica la lista recibida.
 */
export function ordenarParaAsignar(lista, claves) {
  return lista
    .map((f, i) => ({ f, i, p: esPrioritario(f, claves) ? 0 : 1 }))
    .sort((a, b) => a.p - b.p || (a.f.enviadoEl ?? 0) - (b.f.enviadoEl ?? 0) || a.i - b.i)
    .map((x) => x.f);
}
