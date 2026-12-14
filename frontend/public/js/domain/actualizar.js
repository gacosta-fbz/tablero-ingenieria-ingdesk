// "Por actualizar desde Sytex": los códigos cuyo estado en el tablero pudo
// cambiar ya en Sytex, para filtrarlos allá, exportarlos e importarlos.
// Solo lo asignado y lo relacionado (RE de la misma tarea, revisiones,
// correcciones pendientes). Funciones puras.

export const GRUPOS_ACTUALIZAR = [
  { clave: "pendientes", texto: "Auditorías pendientes", ayuda: "Asignadas y sin validar: el auditor pudo cerrarlas en Sytex." },
  { clave: "re", texto: "RE de esas tareas", ayuda: "Comprobación eléctrica en Enviado: sin cerrarla, la auditoría no se valida." },
  { clave: "revisiones", texto: "Revisiones de auditoría", ayuda: "Se confirman cuando Sytex refleja el cambio." },
  { clave: "no_auditables", texto: "No auditables en espera", ayuda: "Esperan al coordinador; pudieron cerrarse mientras tanto." },
  { clave: "correcciones", texto: "Correcciones por crear o eliminar", ayuda: "Alertas abiertas: verificar que la corrección ya se hizo en Sytex." },
];

/**
 * @param {object} d
 * @param {Array<{codigo, tipo, estado, asignadoEnMs}>} d.asignaciones  vivas
 * @param {Map<string, {tarea?, estadoSytex}>} d.formularios  por código
 * @param {Map<string, {codigo, estadoSytex}>} d.rePorTarea  RE de cada tarea
 * @param {Array<{tipo, codigo, estado}>} [d.alertas]
 * @returns {Record<string, string[]>} códigos por grupo, sin repetir dentro del grupo
 */
export function codigosPorActualizar({ asignaciones, formularios, rePorTarea, alertas = [] }) {
  const vivas = asignaciones.slice().sort((a, b) => (a.asignadoEnMs ?? 0) - (b.asignadoEnMs ?? 0));
  const unicos = (lista) => [...new Set(lista.filter(Boolean))];
  const auditorias = vivas.filter((a) => a.tipo === "auditoria");
  const pendientes = auditorias.filter((a) => a.estado === "pendiente");
  const noAuditables = auditorias.filter((a) => a.estado === "no_auditable_solicitada");

  const reDe = (a) => {
    const tarea = formularios.get(a.codigo)?.tarea;
    const re = tarea ? rePorTarea.get(tarea) : null;
    return re && re.estadoSytex === "Enviado" ? re.codigo : null;
  };

  return {
    pendientes: unicos(pendientes.map((a) => a.codigo)),
    re: unicos([...pendientes, ...noAuditables].map(reDe)),
    revisiones: unicos(vivas.filter((a) => a.tipo === "revision" && ["pendiente", "esperando_sytex"].includes(a.estado)).map((a) => a.codigo)),
    no_auditables: unicos(noAuditables.map((a) => a.codigo)),
    correcciones: unicos(alertas
      .filter((x) => x.estado === "abierta" && (x.tipo === "generar_correccion" || x.tipo === "eliminar_correccion"))
      .map((x) => x.codigo)),
  };
}

/** Lista final para pegar en Sytex: grupos elegidos, en orden, sin repetidos; uno por línea. */
export function listaParaSytex(grupos, elegidos) {
  const lista = [];
  const vistos = new Set();
  for (const g of GRUPOS_ACTUALIZAR) {
    if (!elegidos.includes(g.clave)) continue;
    for (const c of grupos[g.clave] ?? []) {
      const codigo = String(c).trim().toUpperCase();
      if (codigo && !vistos.has(codigo)) { vistos.add(codigo); lista.push(codigo); }
    }
  }
  return lista;
}

/**
 * Compara el estado de los códigos copiados (antes) con el de ahora (tras importar).
 * @param {Record<string, string>} antes  código → estado Sytex cuando se copió
 * @param {Map<string, {estadoSytex}>} ahora
 */
export function resumenTrasImportar(antes, ahora) {
  const r = { total: 0, cambiaron: 0, siguenEnviado: 0, sinDato: 0 };
  for (const [codigo, estadoAntes] of Object.entries(antes)) {
    r.total++;
    const f = ahora.get(codigo);
    if (!f) r.sinDato++;
    else if (f.estadoSytex !== estadoAntes) r.cambiaron++;
    else if (f.estadoSytex === "Enviado") r.siguenEnviado++;
  }
  return r;
}
