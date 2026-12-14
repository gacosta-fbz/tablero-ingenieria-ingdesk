// Reglas de Auditoría que la interfaz necesita conocer de antemano. La
// validación definitiva la hace el servidor
// (supabase/migrations/0004_auditoria_paquetes.sql); estas funciones existen
// para mostrar el estado correcto y avisar antes de enviar algo inválido.

/** Estados en los que una asignación sigue "viva" (cuenta como pendiente). */
export const ESTADOS_VIVOS = Object.freeze(["pendiente", "no_auditable_solicitada", "esperando_sytex"]);

export function estaViva(estado) {
  return ESTADOS_VIVOS.includes(estado);
}

/**
 * Reparte una lista (ya ordenada, normalmente de más antiguo a más nuevo) entre
 * varios auditores en bloques consecutivos de tamaño parejo: si no da exacto,
 * los primeros reciben uno más. Devuelve el formato que espera
 * `asignar_formularios`.
 *
 * @param {string[]} codigos
 * @param {string[]} auditorIds
 * @returns {Array<{auditorId:string, codigos:string[]}>}
 */
export function repartirEquitativo(codigos, auditorIds) {
  const ids = [...new Set(auditorIds)].filter(Boolean);
  if (ids.length === 0) return [];
  const base = Math.floor(codigos.length / ids.length);
  const resto = codigos.length % ids.length;
  const reparto = [];
  let desde = 0;
  ids.forEach((auditorId, i) => {
    const cantidad = base + (i < resto ? 1 : 0);
    reparto.push({ auditorId, codigos: codigos.slice(desde, desde + cantidad) });
    desde += cantidad;
  });
  return reparto.filter((r) => r.codigos.length > 0);
}

/** Correo con el que se espera que el colaborador cierre en Sytex. */
export function correoEsperado(colaborador) {
  return String(colaborador?.correoSytex || colaborador?.correo || "").trim().toLowerCase();
}

/** Correo de quien cerró el formulario según el export de Sytex. */
export function correoCierre(formulario) {
  // Solo "Revisado por": es quien auditó en Sytex. "Aprobado por" no cuenta.
  return String(formulario?.revisadoPor || "").trim().toLowerCase();
}

/**
 * Cómo mostrar una asignación de auditoría según lo que hoy dice Sytex.
 * Devuelve una clave y un texto corto.
 *
 * @param {{estado:string, tipo:string}} asignacion
 * @param {{estadoSytex:string, revisadoPor?:string, aprobadoPor?:string}} formulario
 * @param {{estadoSytex:string}|null} re   formulario de comprobación eléctrica de la misma tarea
 * @param {{correo:string, correoSytex?:string}} auditor
 */
export function estadoValidacion(asignacion, formulario, re, auditor) {
  const textos = {
    completada: "Validada",
    cerrada_por_otro: "La cerró otra persona",
    no_auditable: "No auditable (confirmado)",
    no_auditable_solicitada: "No auditable: esperando al coordinador",
    reasignada: "Reasignada",
    devuelta: "Devuelta a la bandeja",
    esperando_sytex: "Esperando que Sytex refleje el cambio",
  };
  if (asignacion.estado !== "pendiente") return { clave: asignacion.estado, texto: textos[asignacion.estado] ?? asignacion.estado };
  if (asignacion.tipo === "revision") return { clave: "revision", texto: "Revisión pendiente" };
  if (!formulario || formulario.estadoSytex === "Enviado") return { clave: "pendiente_sytex", texto: "Pendiente en Sytex" };
  const cerro = correoCierre(formulario);
  if (cerro && cerro === correoEsperado(auditor)) {
    if (re && re.estadoSytex === "Enviado") return { clave: "falta_re", texto: "Falta cerrar el RE" };
    return { clave: "por_confirmar", texto: "Cerrada: se confirma al importar" };
  }
  return { clave: "otro_correo", texto: `Cerrada por ${cerro || "correo vacío"}` };
}

/** Minutos entre dos instantes (ms), nunca negativo. */
export function minutosEntre(desdeMs, hastaMs) {
  if (desdeMs == null || hastaMs == null) return 0;
  return Math.max(0, Math.round((hastaMs - desdeMs) / 60000));
}

/**
 * Atraso de una asignación viva respecto al tiempo por plantilla (SLA).
 * @returns {{minutos:number, sla:number|null, atrasada:boolean, exceso:number}}
 */
export function atraso(asignadoEnMs, slaMinutos, ahoraMs) {
  const minutos = minutosEntre(asignadoEnMs, ahoraMs);
  const sla = slaMinutos ?? null;
  const exceso = sla ? Math.max(0, minutos - sla) : 0;
  return { minutos, sla, atrasada: !!sla && minutos > sla, exceso };
}

/**
 * Tiempo real por plantilla a partir del export de Sytex: para cada persona
 * que cierra formularios, ordena sus cierres y toma el tiempo entre un
 * cierre y el siguiente del mismo día como lo que tardó en el segundo. Los
 * huecos largos (almuerzo, pausas, otra actividad) se descartan con
 * `maxMinutos`. Devuelve la mediana por plantilla, que es lo que se le
 * propone al coordinador como tiempo sugerido.
 *
 * @param {Array<{plantilla:string, estadoSytex:string, aprobadoEl:number|null, canceladoEl:number|null, revisadoPor?:string, aprobadoPor?:string}>} formularios
 * @param {{maxMinutos?:number, minMuestras?:number, zonaHoraria?:string}} opciones
 * @returns {Record<string, {mediana:number, muestras:number}>}
 */
export function tiemposRealesPorPlantilla(formularios, { maxMinutos = 90, minMuestras = 5, zonaHoraria } = {}) {
  const dia = (ms) => new Date(ms).toLocaleDateString("en-CA", zonaHoraria ? { timeZone: zonaHoraria } : undefined);
  const porPersona = new Map();
  for (const f of formularios) {
    const cierre = f.estadoSytex === "Aprobado" ? f.aprobadoEl : f.estadoSytex === "Cancelado" ? f.canceladoEl : null;
    const quien = correoCierre(f);
    if (cierre == null || !quien) continue;
    if (!porPersona.has(quien)) porPersona.set(quien, []);
    porPersona.get(quien).push({ cierre, plantilla: f.plantilla });
  }
  const muestras = new Map();
  for (const cierres of porPersona.values()) {
    cierres.sort((a, b) => a.cierre - b.cierre);
    for (let i = 1; i < cierres.length; i++) {
      const prev = cierres[i - 1];
      const actual = cierres[i];
      if (dia(prev.cierre) !== dia(actual.cierre)) continue;
      const min = (actual.cierre - prev.cierre) / 60000;
      if (min <= 0 || min > maxMinutos) continue;
      if (!muestras.has(actual.plantilla)) muestras.set(actual.plantilla, []);
      muestras.get(actual.plantilla).push(min);
    }
  }
  const resultado = {};
  for (const [plantilla, lista] of muestras) {
    if (lista.length < minMuestras) continue;
    lista.sort((a, b) => a - b);
    const m = lista.length / 2;
    const mediana = lista.length % 2 ? lista[Math.floor(m)] : (lista[m - 1] + lista[m]) / 2;
    resultado[plantilla] = { mediana: Math.round(mediana), muestras: lista.length };
  }
  return resultado;
}
