// Piezas compartidas entre la vista de coordinación de Interventoría y
// "Mis etapas": qué acciones se ofrecen para cada etapa, los diálogos de
// cada acción y cómo se pinta el progreso de un proyecto.
import {
  asignarResponsablesEtapa, iniciarEtapa, pausarEtapa, reanudarEtapa, registrarEntregableEtapa,
  finalizarEtapa, descartarEtapa, reabrirEtapa,
} from "../api.js";
import { esc, pedirDatos, confirmar, avisar } from "../util.js";
import { puedeIniciarEtapa, validarAsignacionEtapa, revisoresDe, PLANTILLA_ETAPAS } from "../domain/interventoria.js";

const CLASE_PROGRESO = { finalizada: "fin", en_curso: "curso", pausada: "pausa", descartada: "desc" };

export function progresoHtml(etapas) {
  return `<div class="progreso" title="${etapas.filter((e) => e.estado === "finalizada" || e.estado === "descartada").length} de 13 etapas cerradas">
    ${etapas.map((e) => `<span class="${CLASE_PROGRESO[e.estado] ?? ""}" title="${e.indice}. ${esc(e.nombre)} — ${e.estado === "descartada" ? "no aplica" : esc(e.estado.replace("_", " "))}"></span>`).join("")}
  </div>`;
}

/** Muestra la ubicación del entregable como enlace si es una URL. */
export function entregableHtml(ubicacion) {
  if (!ubicacion) return '<span class="muted">—</span>';
  if (/^https?:\/\//i.test(ubicacion)) {
    return `<a href="${esc(ubicacion)}" target="_blank" rel="noopener noreferrer">abrir</a>`;
  }
  return `<span title="${esc(ubicacion)}">${esc(ubicacion.length > 40 ? ubicacion.slice(0, 40) + "…" : ubicacion)}</span>`;
}

/**
 * Acciones que tiene sentido ofrecer a esta persona sobre esta etapa. El
 * servidor vuelve a validar todo; esto solo evita mostrar botones que van a
 * fallar.
 */
export function accionesDisponibles(etapa, proyecto, { esCoordinador, uid }) {
  const esResponsable = etapa.responsables.includes(uid);
  const puedeOperar = esCoordinador || esResponsable;
  const proyectoActivo = proyecto.estadoGeneral === "en_curso";
  const acciones = [];
  const cerrada = etapa.estado === "finalizada" || etapa.estado === "descartada";

  if (esCoordinador && !cerrada) acciones.push("responsables");
  if (puedeOperar && etapa.estado === "pendiente" && proyectoActivo && etapa.responsables.length > 0
      && puedeIniciarEtapa(proyecto.etapas, etapa.indice).ok) acciones.push("iniciar");
  if (puedeOperar && etapa.estado === "en_curso") acciones.push("pausar");
  if (puedeOperar && etapa.estado === "pausada") acciones.push("reanudar");
  if (puedeOperar && (etapa.estado === "en_curso" || etapa.estado === "pausada")) acciones.push("entregable", "finalizar");
  if (esCoordinador && !cerrada) acciones.push("descartar");
  if (esCoordinador && cerrada) {
    const siguiente = proyecto.etapas.find((e) => e.indice === etapa.indice + 1);
    if (!siguiente || siguiente.estado === "pendiente") acciones.push("reabrir");
  }
  return acciones;
}

const ETIQUETAS = {
  responsables: "Responsables",
  iniciar: "Iniciar",
  pausar: "Pausar",
  reanudar: "Reanudar",
  entregable: "Entregable",
  finalizar: "Finalizar",
  descartar: "No aplica",
  reabrir: "Reabrir",
};

export function botonesAccionesHtml(acciones) {
  return acciones.map((a) => {
    const clase = a === "finalizar" || a === "iniciar" ? "btn-primario" : a === "descartar" ? "btn-peligro" : "";
    return `<button class="btn btn-sm ${clase}" data-accion="${a}">${ETIQUETAS[a]}</button>`;
  }).join("");
}

/**
 * Ejecuta una acción con su diálogo. Devuelve true si se hizo algo (para
 * que la vista recargue), false si la persona canceló.
 */
export async function ejecutarAccion(accion, etapa, proyecto, { colaboradores }) {
  const ids = { proyectoId: proyecto.id, indice: etapa.indice };
  const nombreDe = (uid) => colaboradores.find((c) => c.uid === uid)?.nombre ?? "(desconocido)";

  if (accion === "responsables") {
    // Quién NO puede estar aquí por la regla analista/revisor, y por qué.
    const relacionadas = [...(PLANTILLA_ETAPAS[etapa.indice].revisaIndices), ...revisoresDe(etapa.indice)];
    const motivoExclusion = {};
    for (const idx of relacionadas) {
      const otra = proyecto.etapas.find((e) => e.indice === idx);
      for (const uid of otra?.responsables ?? []) motivoExclusion[uid] = `está en la etapa ${idx}`;
    }
    const candidatos = colaboradores
      .filter((c) => c.activo && c.permisos?.interventoria)
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
    if (candidatos.length === 0) {
      avisar('No hay colaboradores activos con permiso de Interventoría. Actívalo en "Colaboradores".');
      return false;
    }
    const r = await pedirDatos({
      titulo: `Responsables — ${etapa.indice}. ${etapa.nombre}`,
      descripcion: etapa.multiplesResponsables
        ? "Esta etapa admite varios responsables."
        : "Esta etapa admite un solo responsable.",
      campos: [{
        nombre: "uids",
        etiqueta: etapa.multiplesResponsables ? "Responsables (Ctrl/Cmd + clic para varios)" : "Responsable",
        tipo: etapa.multiplesResponsables ? "multiselect" : "select",
        valor: etapa.multiplesResponsables ? etapa.responsables : etapa.responsables[0] ?? "",
        opciones: candidatos.map((c) => ({
          valor: c.uid,
          texto: motivoExclusion[c.uid] ? `${c.nombre} — no disponible: ${motivoExclusion[c.uid]}` : c.nombre,
        })),
      }],
      textoAceptar: "Guardar",
    });
    if (!r) return false;
    const lista = [].concat(r.uids || []).filter(Boolean);
    const v = validarAsignacionEtapa(proyecto.etapas, etapa.indice, lista);
    if (!v.ok) throw new Error(`${v.error}${v.conflictos.length ? " Conflicto con: " + v.conflictos.map(nombreDe).join(", ") : ""}`);
    await asignarResponsablesEtapa({ ...ids, colaboradores: lista });
    return true;
  }

  if (accion === "iniciar") {
    if (!(await confirmar(`¿Iniciar "${etapa.nombre}"?`, "Desde ahora empieza a contar el tiempo de la etapa."))) return false;
    await iniciarEtapa(ids);
    return true;
  }

  if (accion === "pausar") {
    const r = await pedirDatos({
      titulo: `Pausar "${etapa.nombre}"`,
      descripcion: "El tiempo en pausa no cuenta como tiempo trabajado.",
      campos: [{ nombre: "motivo", etiqueta: "Motivo", requerido: true, placeholder: "esperando información, sin energía…" }],
      textoAceptar: "Pausar",
    });
    if (!r) return false;
    await pausarEtapa({ ...ids, motivo: r.motivo });
    return true;
  }

  if (accion === "reanudar") {
    await reanudarEtapa(ids);
    return true;
  }

  if (accion === "entregable" || accion === "finalizar") {
    const esFinalizar = accion === "finalizar";
    const exige = esFinalizar && etapa.rol === "analista";
    const r = await pedirDatos({
      titulo: esFinalizar ? `Finalizar "${etapa.nombre}"` : `Entregable de "${etapa.nombre}"`,
      descripcion: esFinalizar
        ? (etapa.rol === "analista"
          ? "Indica dónde quedó el entregable: lo necesita quien revise después."
          : "Deja el resultado de la revisión en comentarios.")
        : "Puedes registrarlo antes de terminar y actualizarlo después.",
      campos: [
        { nombre: "ubicacion", etiqueta: "Ubicación del entregable (enlace, carpeta o ruta)", valor: etapa.ubicacionEntregable ?? "", requerido: exige },
        { nombre: "comentarios", etiqueta: "Comentarios", tipo: "textarea", valor: etapa.comentarios ?? "" },
      ],
      textoAceptar: esFinalizar ? "Finalizar etapa" : "Guardar",
    });
    if (!r) return false;
    const datos = { ...ids, ubicacion: r.ubicacion, comentarios: r.comentarios };
    if (esFinalizar) await finalizarEtapa(datos);
    else await registrarEntregableEtapa(datos);
    return true;
  }

  if (accion === "descartar") {
    const r = await pedirDatos({
      titulo: `Marcar "${etapa.nombre}" como "no aplica"`,
      descripcion: "La etapa queda cerrada y la siguiente puede iniciar. Se puede reabrir mientras la siguiente no haya empezado.",
      campos: [{ nombre: "motivo", etiqueta: "Motivo", requerido: true }],
      textoAceptar: "Marcar no aplica",
      peligro: true,
    });
    if (!r) return false;
    await descartarEtapa({ ...ids, motivo: r.motivo });
    return true;
  }

  if (accion === "reabrir") {
    const r = await pedirDatos({
      titulo: `Reabrir "${etapa.nombre}"`,
      descripcion: "Vuelve a quedar en curso (o pendiente si nunca empezó) y su tiempo sigue sumando.",
      campos: [{ nombre: "motivo", etiqueta: "Motivo", requerido: true }],
      textoAceptar: "Reabrir",
    });
    if (!r) return false;
    await reabrirEtapa({ ...ids, motivo: r.motivo });
    return true;
  }
  return false;
}

export function responsablesHtml(etapa, nombreDe) {
  if (etapa.responsables.length === 0) return '<span class="muted">sin asignar</span>';
  return etapa.responsables.map((uid) => `<span class="chip">${esc(nombreDe(uid))}</span>`).join("");
}
