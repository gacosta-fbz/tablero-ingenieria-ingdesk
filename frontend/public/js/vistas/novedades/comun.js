// Piezas compartidas de las solicitudes (ayuda, bloqueo, ausencia): el
// diálogo para crearlas, la conversación y las etiquetas.
import { crearNovedad, listarCategoriasNovedad } from "../../api.js";
import { campoFotos, subirFotos, htmlFotos } from "../../fotos.js";
import { esc, formatearFechaHora, formatearMinutos, pedirDatos, textoError, avisar } from "../../util.js";
import { TIPOS_NOVEDAD, ESTADOS_NOVEDAD, CATEGORIAS_NOVEDAD, situacionNovedad } from "../../domain/novedades.js";

const CLASE_ESTADO = { abierta: "alerta", en_atencion: "espera", cerrada: "ok" };

export const chipTipo = (tipo) =>
  `<span class="chip chip-${esc(tipo)}">${TIPOS_NOVEDAD[tipo]?.icono ?? ""} ${esc(TIPOS_NOVEDAD[tipo]?.texto ?? tipo)}</span>`;

export const etiquetaEstadoNovedad = (estado) =>
  `<span class="etiqueta-estado ${CLASE_ESTADO[estado] ?? ""}">${esc(ESTADOS_NOVEDAD[estado] ?? estado)}</span>`;

const horaCorta = (ms) => new Date(ms).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" });

/** Conversación de una solicitud. `nombreDe(uid)` da el nombre a mostrar de cada autor. */
export function htmlConversacion(n, nombreDe) {
  const lineas = [
    { autorId: n.colaboradorId, texto: n.detalle, creadoEnMs: n.creadaEnMs, inicial: true },
    ...n.mensajes,
  ];
  return `<div class="conversacion">${lineas.map((m) => `
    <div class="mensaje-hilo ${m.autorId === n.colaboradorId ? "" : "de-coordinacion"}">
      <div class="muted" style="font-size:11px">${esc(nombreDe(m.autorId))} · ${formatearFechaHora(m.creadoEnMs)}</div>
      <div>${esc(m.texto)}</div>
      ${m.inicial ? htmlFotos(n) : ""}
    </div>`).join("")}
    ${n.estado === "cerrada" ? `<div class="muted" style="font-size:11px">Cerrada por ${esc(nombreDe(n.cerradaPor))} · ${formatearFechaHora(n.cerradaEnMs)}${n.cierre ? ` — ${esc(n.cierre)}` : ""}</div>` : ""}
  </div>`;
}

/** Línea de situación: tiempos, recordatorios y regreso estimado. */
export function htmlSituacion(n, ahoraMs, { paraCoordinacion = false } = {}) {
  const s = situacionNovedad(n, ahoraMs);
  const hace = (m) => (m < 1 ? "hace un momento" : `hace ${formatearMinutos(m)}`);
  const partes = [hace(s.minutosAbierta)];
  if (n.tipo === "novedad" && n.categoria) {
    partes.unshift(`<strong>${esc(textoCategoria(n.categoria))}</strong>: ${esc(n.subcategoria ?? "")}`);
  }
  if (n.enlace && /^https?:\/\//i.test(n.enlace)) {
    partes.push(`<a href="${esc(n.enlace)}" target="_blank" rel="noopener noreferrer">Abrir enlace ↗</a>`);
  }
  if (n.tipo === "ayuda" && n.codigo && n.estado === "abierta") {
    partes.push(paraCoordinacion
      ? '<span class="etiqueta-estado espera">el reloj de este formulario está detenido hasta la primera respuesta</span>'
      : "el reloj de este formulario está detenido hasta la primera respuesta");
  }
  if (n.tipo === "ausencia" && n.regresoEstimadoMs) {
    partes.push(s.ausenciaVencida
      ? `<span class="etiqueta-estado alerta">debía regresar a las ${horaCorta(n.regresoEstimadoMs)}</span>`
      : `regreso estimado ${horaCorta(n.regresoEstimadoMs)}`);
  }
  if (n.tipo === "bloqueo" && s.viva) {
    partes.push(s.debeActualizar
      ? `<span class="etiqueta-estado alerta">sin noticias hace ${formatearMinutos(s.minutosSinActualizar)}</span>`
      : `última actualización ${hace(s.minutosSinActualizar)}`);
  }
  if (paraCoordinacion && s.proponerReasignar) {
    partes.push('<span class="etiqueta-estado alerta">más de 30 min bloqueado: considera reasignar sus pendientes</span>');
  }
  return partes.join(" · ");
}

/** Deja el código como FO-26-123: si se pega un texto más largo, toma el código que contenga. */
export function normalizarCodigo(texto) {
  const t = (texto ?? "").trim();
  const m = /\b[A-Z]{2,4}-\d{2}-\d+\b/i.exec(t);
  return (m ? m[0] : t).toUpperCase();
}

/** Convierte "HH:MM" de hoy (hora local del navegador) en ISO; null si no es válida. */
export function horaDeHoyISO(hhmm) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((hhmm ?? "").trim());
  if (!m) return null;
  const d = new Date();
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  return d.toISOString();
}

/**
 * Diálogo para crear una solicitud. `codigos` = formularios pendientes del
 * colaborador para elegir (opcional). Devuelve true si la creó.
 */
// Tipos de novedad (editables): se cargan una vez y se reutilizan.
let categorias = null;
export async function cargarCategorias(forzar = false) {
  if (!categorias || forzar) categorias = await listarCategoriasNovedad({ incluirInactivas: true }).catch(() => categorias ?? []);
  return categorias;
}
const textoCategoria = (clave) =>
  categorias?.find((c) => c.categoria === clave)?.categoriaTexto ?? CATEGORIAS_NOVEDAD[clave]?.texto ?? clave;

export async function abrirSolicitud(tipo, { codigos = [], codigo = null } = {}) {
  const t = TIPOS_NOVEDAD[tipo];
  const descripcion = {
    ayuda: "Le llega al instante a todo el equipo y a la coordinación; cualquiera puede responder. El reloj del formulario se detiene hasta la primera respuesta.",
    novedad: "Hallazgo en un formulario: proceso constructivo o SST. Le llega a la coordinación para gestionarlo.",
    bloqueo: "Algo que te impide trabajar (Sytex caído, conexión, equipo). Repórtalo apenas ocurra y actualízalo cada 30 minutos mientras siga.",
    ausencia: "Avisa antes de una ausencia prolongada (cita, diligencia, capacitación).",
  }[tipo];
  const sugerencias = [...new Set([codigo, ...codigos].filter(Boolean))];
  const campos = [];
  if (tipo === "ayuda" || tipo === "novedad") {
    // Misma plantilla para ayuda y novedad: código (escrito, pegado o sugerido), enlace y descripción.
    campos.push({
      nombre: "codigo", etiqueta: "Código del formulario",
      requerido: true, valor: codigo ?? "", sugerencias, placeholder: "Pega o escribe FO-26-…",
      normalizar: normalizarCodigo,
      ayuda: sugerencias.length ? "Escribe o pega cualquier código; la flecha muestra tus asignados." : "",
    });
    campos.push({
      nombre: "enlace", etiqueta: "Enlace a la tarea o formulario en Sytex (opcional)", tipo: "url",
      placeholder: "https://app.sytex.io/…", validar: (v) => (/^https?:\/\/\S+$/i.test(v) ? null : "El enlace debe empezar por http:// o https://."),
    });
  }
  if (tipo === "novedad") {
    const lista = (await cargarCategorias(true)).filter((c) => c.activo);
    campos.push({
      nombre: "clase", etiqueta: "Tipo de novedad", tipo: "select", requerido: true,
      opciones: lista.map((c) => ({ valor: `${c.categoria}|${c.subcategoria}`, texto: c.subcategoria, grupo: c.categoriaTexto, titulo: c.descripcion ?? "" })),
      ayuda: "Pasa el mouse sobre una opción para ver su descripción. La lista se ajusta en Configuración → Novedades.",
    });
  }
  campos.push({
    nombre: "detalle", etiqueta: { ausencia: "Motivo", novedad: "Descripción de la novedad", ayuda: "Descripción de la ayuda que necesitas" }[tipo] ?? "¿Qué pasa?", tipo: "textarea", requerido: true,
    placeholder: {
      ayuda: "Ej.: no sé si la foto de la roseta cumple; el RE no tiene medición…",
      novedad: "Qué encontraste, dónde y qué parámetro no se cumple",
      bloqueo: "Qué falla, desde qué hora y qué intentaste",
      ausencia: "Ej.: cita médica",
    }[tipo],
  });
  const fotos = tipo === "ayuda" || tipo === "novedad" ? campoFotos() : null;
  if (fotos) campos.push({ nombre: "fotos", tipo: "personalizado", html: fotos.html, conectar: fotos.conectar });
  if (tipo === "ausencia") {
    campos.push({ nombre: "regreso", etiqueta: "Hora estimada de regreso hoy (HH:MM, opcional)", placeholder: "15:30" });
  }
  const r = await pedirDatos({ titulo: `${t.icono} ${t.titulo}`, descripcion, campos, textoAceptar: tipo === "ayuda" ? "Pedir ayuda" : "Enviar a la coordinación" });
  if (!r) return false;
  let regresoEstimadoISO = null;
  if (tipo === "ausencia" && r.regreso?.trim()) {
    regresoEstimadoISO = horaDeHoyISO(r.regreso);
    if (!regresoEstimadoISO) {
      avisar("La hora de regreso debe tener el formato HH:MM, por ejemplo 15:30.");
      return false;
    }
  }
  const [categoria, ...resto] = tipo === "novedad" ? r.clase.split("|") : [null];
  const subcategoria = tipo === "novedad" ? resto.join("|") : null;
  try {
    const id = await crearNovedad({ tipo, detalle: r.detalle, codigo: r.codigo || null, regresoEstimadoISO, categoria, subcategoria, enlace: r.enlace || null });
    const archivos = fotos?.archivos() ?? [];
    if (archivos.length) {
      const fallas = await subirFotos(id, archivos);
      if (fallas) avisar(`${fallas} de ${archivos.length} foto(s) no se pudieron subir. La solicitud sí quedó enviada.`);
    }
    avisar({
      ayuda: `Enviado al equipo y a la coordinación. El reloj de ${r.codigo} queda detenido hasta la primera respuesta.`,
      novedad: "Novedad reportada a la coordinación.",
      bloqueo: "Reporte enviado. Recuerda actualizarlo cada 30 minutos mientras siga.",
      ausencia: "Aviso enviado a la coordinación.",
    }[tipo], "ok");
    return true;
  } catch (err) {
    avisar(textoError(err));
    return false;
  }
}
