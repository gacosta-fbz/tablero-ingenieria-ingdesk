// Capa de acceso a datos: todo lo que toca Supabase pasa por aquí, para
// que las vistas (vistas/*.js) solo se preocupen de pintar UI.
//
// Las lecturas (los `select`) van directo a las tablas, protegidas por las
// políticas RLS de supabase/migrations/0001_init.sql. Las escrituras
// sensibles pasan por funciones de servidor — la mayoría funciones de
// Postgres (`supabase.rpc(...)`, ver 0003/0004 en supabase/migrations) y la creación de
// colaboradores por la única Edge Function del proyecto (necesita la API
// de administración de Auth, que no se puede llamar desde SQL). Ver
// docs/DATA-MODEL.md para el detalle de cada una.
import { supabase } from "./supabaseClient.js";
import { filasACampos, planearUpsert, ESTADOS_SYTEX } from "./domain/sytexImport.js";
import { aMs } from "./util.js";

// Tamaño de lote al mandar filas de Sytex a la función de importación —
// generoso pero conservador frente al límite de CPU de las funciones de
// Postgres (no es necesario acercarse al límite: es una sola sentencia SQL
// por lote, muy barata).
const TAMANO_LOTE_IMPORTACION = 500;

function porGrupos(lista, tamano) {
  const grupos = [];
  for (let i = 0; i < lista.length; i += tamano) grupos.push(lista.slice(i, i + tamano));
  return grupos;
}

async function invocarRpc(nombre, parametros) {
  const { data, error } = await supabase.rpc(nombre, parametros);
  if (error) throw new Error(error.message);
  return data;
}

async function invocarFuncion(nombre, body) {
  const { data, error } = await supabase.functions.invoke(nombre, { body });
  if (error) {
    // La petición no llegó a la función (no está publicada con ese nombre, la
    // bloqueó "Verify JWT" o falló al arrancar): el navegador no trae detalle.
    if (error.name === "FunctionsFetchError" || error.name === "FunctionsRelayError") {
      throw new Error(`No se pudo contactar la función «${nombre}» de Supabase. Revisa en Supabase → Edge Functions que exista con ese nombre `
        + "y que «Verify JWT» esté desactivado (la función valida la sesión por su cuenta); en sus Logs verás si falló al arrancar.");
    }
    let mensaje = error.message;
    try {
      const cuerpo = await error.context?.json?.();
      if (cuerpo?.error) mensaje = cuerpo.error;
    } catch {
      // si no se pudo leer el cuerpo del error, nos quedamos con error.message
    }
    throw new Error(mensaje);
  }
  return data;
}

// --- Colaboradores -------------------------------------------------------

export async function obtenerColaborador(uid) {
  const { data, error } = await supabase.from("colaboradores").select("*").eq("id", uid).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  return colaboradorDesdeFila(data);
}

export async function listarColaboradores() {
  const { data, error } = await supabase.from("colaboradores").select("*").order("nombre");
  if (error) throw new Error(error.message);
  return (data || []).map(colaboradorDesdeFila);
}

function colaboradorDesdeFila(fila) {
  return {
    uid: fila.id,
    nombre: fila.nombre,
    correo: fila.correo,
    pais: fila.pais,
    ciudadProvincia: fila.ciudad_provincia,
    activo: fila.activo,
    ultimaActividadMs: aMs(fila.ultima_actividad),
    familiaAuditoria: fila.familia_auditoria,
    correoSytex: fila.correo_sytex ?? null,
    permisos: {
      coordinadorAuditoria: fila.permiso_coordinador_auditoria,
      apoyoAuditoria: !!fila.permiso_apoyo_auditoria,
      auditor: fila.permiso_auditor,
      interventoria: fila.permiso_interventoria,
      coordinadorInterventoria: !!fila.permiso_coordinador_interventoria,
    },
  };
}

/**
 * Crea la cuenta de acceso (Supabase Auth, vía la Edge Function
 * `colaboradores` — a la persona le llega un correo de invitación para que
 * defina su propia contraseña, ver main.js) y su ficha en la tabla
 * `colaboradores`. Solo coordinador (verificado en el servidor).
 */
export async function crearColaborador({ nombre, correo, pais, ciudadProvincia, familiaAuditoria, correoSytex, permisos }) {
  const resultado = await invocarFuncion("colaboradores", {
    accion: "crear",
    nombre, correo, pais, ciudadProvincia, familiaAuditoria, correoSytex, permisos,
  });
  return resultado.uid;
}

export async function establecerActivoColaborador({ uid, activo }) {
  await invocarFuncion("colaboradores", { accion: "set_activo", uid, activo });
}

/** Cambia permisos / familia / datos básicos de alguien ya creado. */
export async function actualizarColaborador({ uid, nombre, pais, ciudadProvincia, familiaAuditoria, correoSytex, permisos }) {
  await invocarFuncion("colaboradores", {
    accion: "actualizar", uid, nombre, pais, ciudadProvincia, familiaAuditoria, correoSytex, permisos,
  });
}

/** Reenvía el correo de invitación (por si venció o no le llegó). */
export async function reenviarInvitacion({ uid }) {
  await invocarFuncion("colaboradores", { accion: "reenviar_invitacion", uid });
}

// --- Auditoría ----------------------------------------------------------------
//
// Modelo de 0004_auditoria_paquetes.sql: formularios de Sytex agrupados por
// tarea, paquetes de asignación con una fila por formulario (`asignaciones`),
// alertas para el coordinador. Las lecturas van directo a las tablas (RLS) y
// toda escritura pasa por funciones de Postgres.

const PAGINA = 1000; // Supabase devuelve como máximo 1000 filas por consulta

/** Recorre todas las páginas de una consulta (`armar(desde, hasta)` devuelve la consulta con .range). */
async function todasLasFilas(armar) {
  const filas = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await armar(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message);
    filas.push(...(data || []));
    if (!data || data.length < PAGINA) return filas;
  }
}

function formularioDesdeFila(fila) {
  return {
    codigo: fila.codigo,
    plantilla: fila.plantilla,
    familia: fila.familia,
    proyecto: fila.proyecto,
    tarea: fila.tarea,
    estadoSytex: fila.estado_sytex,
    // Postgres devuelve timestamptz como texto ISO; el dominio trabaja en ms.
    enviadoEl: aMs(fila.enviado_el),
    aprobadoEl: aMs(fila.aprobado_el),
    canceladoEl: aMs(fila.cancelado_el),
    revisadoPor: fila.revisado_por,
    aprobadoPor: fila.aprobado_por,
  };
}

function plantillaDesdeFila(fila) {
  return {
    plantilla: fila.plantilla,
    tipo: fila.tipo,
    bloque: fila.bloque,
    plantillaCorreccion: fila.plantilla_correccion,
    admiteRe: fila.admite_re,
    slaMinutos: fila.sla_minutos,
    activa: fila.activa,
  };
}

function asignacionDesdeFila(fila) {
  return {
    id: fila.id,
    paqueteId: fila.paquete_id,
    codigo: fila.codigo,
    auditorId: fila.auditor_id,
    tipo: fila.tipo,
    estado: fila.estado,
    asignadoEnMs: aMs(fila.asignado_en),
    asignadoPor: fila.asignado_por,
    estadoAlAsignar: fila.estado_al_asignar,
    iniciadoEnMs: aMs(fila.iniciado_en),
    respondidoEnMs: aMs(fila.respondido_en),
    cerradoEnMs: aMs(fila.cerrado_en),
    cerradoPorCorreo: fila.cerrado_por_correo,
    resultadoRevision: fila.resultado_revision,
    comentario: fila.comentario,
    respuestaCoordinador: fila.respuesta_coordinador,
    motivo: fila.motivo,
    reasignadaA: fila.reasignada_a,
  };
}

function paqueteDesdeFila(fila) {
  return {
    id: fila.id,
    auditorId: fila.auditor_id,
    tipo: fila.tipo,
    bloque: fila.bloque,
    nota: fila.nota,
    estado: fila.estado,
    creadoPor: fila.creado_por,
    creadoEnMs: aMs(fila.creado_en),
    cerradoEnMs: aMs(fila.cerrado_en),
  };
}

function alertaDesdeFila(fila) {
  return {
    id: fila.id,
    tipo: fila.tipo,
    codigo: fila.codigo,
    tarea: fila.tarea,
    asignacionId: fila.asignacion_id,
    detalle: fila.detalle,
    estado: fila.estado,
    creadaEnMs: aMs(fila.creada_en),
    actualizadaEnMs: aMs(fila.actualizada_en),
    resueltaEnMs: aMs(fila.resuelta_en),
    resueltaPor: fila.resuelta_por,
    resolucion: fila.resolucion,
  };
}

export async function listarPlantillas() {
  const { data, error } = await supabase.from("plantillas").select("*").order("plantilla");
  if (error) throw new Error(error.message);
  return (data || []).map(plantillaDesdeFila);
}

/** Formularios en "Enviado" (bandeja) — principales y sus RE. */
export async function listarFormulariosEnviados() {
  const filas = await todasLasFilas((d, h) =>
    supabase.from("formularios").select("*").eq("estado_sytex", "Enviado").order("enviado_el", { ascending: true }).range(d, h));
  return filas.map(formularioDesdeFila);
}

/** Formularios por código (en lotes), para completar los datos de las asignaciones. */
export async function obtenerFormularios(codigos) {
  const unicos = [...new Set(codigos)].filter(Boolean);
  const resultado = [];
  for (const grupo of porGrupos(unicos, 200)) {
    const { data, error } = await supabase.from("formularios").select("*").in("codigo", grupo);
    if (error) throw new Error(error.message);
    resultado.push(...(data || []).map(formularioDesdeFila));
  }
  return resultado;
}

/** Formularios de varias tareas (para encontrar el RE de cada una). */
export async function obtenerFormulariosDeTareas(tareas) {
  const unicas = [...new Set(tareas)].filter(Boolean);
  const resultado = [];
  for (const grupo of porGrupos(unicas, 200)) {
    const { data, error } = await supabase.from("formularios").select("*").in("tarea", grupo);
    if (error) throw new Error(error.message);
    resultado.push(...(data || []).map(formularioDesdeFila));
  }
  return resultado;
}

/**
 * Lista general de formularios con filtros (pantalla "Formularios").
 * @param {{texto?:string, estado?:string, plantilla?:string, desdeISO?:string, hastaISO?:string, limite?:number}} filtros
 */
export async function buscarFormularios({ texto = "", estado = "", plantilla = "", desdeISO = "", hastaISO = "", limite = 300 } = {}) {
  // estado y plantilla: un valor o una lista (vacío = todos).
  const lista = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const t = texto.trim().replace(/[,()*]/g, "");
  const consulta = () => {
    let q = supabase.from("formularios").select("*");
    if (lista(estado).length) q = q.in("estado_sytex", lista(estado));
    if (lista(plantilla).length) q = q.in("plantilla", lista(plantilla));
    if (desdeISO) q = q.gte("enviado_el", `${desdeISO}T00:00:00`);
    if (hastaISO) q = q.lte("enviado_el", `${hastaISO}T23:59:59`);
    if (t) q = q.or(`codigo.ilike.*${t}*,tarea.ilike.*${t}*`);
    return q.order("enviado_el", { ascending: false }).order("codigo");
  };
  // Supabase entrega como máximo 1000 filas por consulta: se pide por páginas hasta el límite.
  const filas = [];
  for (let desde = 0; desde < limite; desde += PAGINA) {
    const hasta = Math.min(limite, desde + PAGINA) - 1;
    const { data, error } = await consulta().range(desde, hasta);
    if (error) throw new Error(error.message);
    filas.push(...(data || []));
    if (!data || data.length < hasta - desde + 1) break;
  }
  return filas.map(formularioDesdeFila);
}

/** Formularios cerrados (para calcular tiempos reales por plantilla). */
export async function listarFormulariosCerradosDesde(desdeISO) {
  const filas = await todasLasFilas((d, h) =>
    supabase.from("formularios").select("*").in("estado_sytex", ["Aprobado", "Cancelado"]).gte("enviado_el", desdeISO).range(d, h));
  return filas.map(formularioDesdeFila);
}

/**
 * Importa el export de Sytex. Solo se guardan plantillas configuradas en
 * `plantillas` (el servidor omite el resto y las cuenta).
 */
export async function importarSytex(filas) {
  const ESTADOS_VALIDOS = new Set(Object.values(ESTADOS_SYTEX));
  const todas = filasACampos(filas).filter((f) => (f["Código"] || "").trim() !== "");
  if (todas.length > 0 && !("Estado" in todas[0])) {
    throw new Error('El archivo no tiene la columna "Estado". ¿Es el export de formularios de Sytex?');
  }
  if (todas.length > 0 && !("Tarea" in todas[0])) {
    throw new Error('El archivo no tiene la columna "Tarea": sin ella no se pueden validar las tareas.');
  }

  // Un código repetido en el archivo cuenta una sola vez (la última aparición).
  const porCodigo = new Map();
  let estadosIgnorados = 0;
  for (const f of todas) {
    const codigo = f["Código"].trim();
    const estado = (f["Estado"] || "").trim();
    if (!ESTADOS_VALIDOS.has(estado)) {
      estadosIgnorados++;
      continue;
    }
    porCodigo.set(codigo, { ...f, "Código": codigo, Estado: estado });
  }
  const campos = [...porCodigo.values()];

  const existentePorCodigo = {};
  for (const f of await obtenerFormularios([...porCodigo.keys()])) existentePorCodigo[f.codigo] = f;

  const filasAEscribir = [];
  let sinCambios = 0;
  for (const fila of campos) {
    const existente = existentePorCodigo[fila["Código"]] ?? null;
    const { accion, patch } = planearUpsert(existente, fila);
    // Si la tarea cambió también hay que escribir (planearUpsert no la compara).
    const cambioTarea = existente && (existente.tarea || "") !== (fila["Tarea"] || "").trim();
    if (accion === "crear") filasAEscribir.push(patch);
    else if (accion === "actualizar" || cambioTarea) filasAEscribir.push({ ...existente, ...patch, tarea: (fila["Tarea"] || "").trim() });
    else sinCambios++;
  }

  let importacionId = null;
  let nuevos = 0;
  let actualizados = 0;
  let omitidas = 0;
  const grupos = porGrupos(filasAEscribir, TAMANO_LOTE_IMPORTACION);
  if (grupos.length === 0) grupos.push([]); // igual queda constancia en la bitácora
  for (const grupo of grupos) {
    const r = await invocarRpc("importar_sytex_lote", {
      p_filas: grupo,
      p_total_filas: campos.length,
      p_sin_cambios: sinCambios,
      p_importacion_id: importacionId,
    });
    importacionId = r.importacionId;
    nuevos += r.nuevos;
    actualizados += r.actualizados;
    omitidas += r.omitidas;
  }
  return {
    totalFilas: todas.length, nuevos, actualizados, sinCambios,
    omitidas, estadosIgnorados, duplicados: todas.length - estadosIgnorados - campos.length,
  };
}

export async function listarImportaciones(limite = 5) {
  const { data, error } = await supabase.from("importaciones").select("*").order("creado_en", { ascending: false }).limit(limite);
  if (error) throw new Error(error.message);
  return data || [];
}

/** Asignaciones (las vivas, o también las cerradas desde una fecha). RLS decide qué ve cada rol. */
export async function listarAsignaciones({ soloVivas = true, cerradasDesdeISO = null, auditorId = null } = {}) {
  const filas = await todasLasFilas((d, h) => {
    let q = supabase.from("asignaciones").select("*");
    if (auditorId) q = q.eq("auditor_id", auditorId);
    if (soloVivas && !cerradasDesdeISO) q = q.in("estado", ["pendiente", "no_auditable_solicitada", "esperando_sytex"]);
    if (cerradasDesdeISO) q = q.gte("asignado_en", cerradasDesdeISO);
    return q.order("asignado_en", { ascending: true }).range(d, h);
  });
  return filas.map(asignacionDesdeFila);
}

export async function listarAsignacionesDeCodigos(codigos) {
  const resultado = [];
  for (const grupo of porGrupos([...new Set(codigos)], 200)) {
    const { data, error } = await supabase.from("asignaciones").select("*").in("codigo", grupo).order("asignado_en");
    if (error) throw new Error(error.message);
    resultado.push(...(data || []).map(asignacionDesdeFila));
  }
  return resultado;
}

export async function listarPaquetes(ids) {
  const resultado = [];
  for (const grupo of porGrupos([...new Set(ids)], 200)) {
    const { data, error } = await supabase.from("paquetes").select("*").in("id", grupo);
    if (error) throw new Error(error.message);
    resultado.push(...(data || []).map(paqueteDesdeFila));
  }
  return resultado;
}

export async function listarAlertas({ incluirResueltasDesdeISO = null } = {}) {
  // Todas las abiertas (por páginas: pueden ser más de mil tras una importación grande).
  const filas = await todasLasFilas((d, h) => {
    let q = supabase.from("alertas").select("*");
    q = incluirResueltasDesdeISO
      ? q.or(`estado.eq.abierta,resuelta_en.gte.${incluirResueltasDesdeISO}`)
      : q.eq("estado", "abierta");
    return q.order("creada_en", { ascending: false }).order("id").range(d, h);
  });
  return filas.map(alertaDesdeFila);
}

/** Avisa cuando cambian las asignaciones (Realtime). Devuelve la función para dejar de escuchar. */
export function suscribirseAAsignaciones(nombre, callback) {
  const canal = supabase
    .channel(`asignaciones-${nombre}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "asignaciones" }, () => callback())
    .subscribe();
  return () => supabase.removeChannel(canal);
}

/** Marca varias alertas como resueltas de una vez (salta las de "no auditable"). Devuelve cuántas. */
export const resolverAlertas = ({ ids, resolucion = null }) =>
  invocarRpc("resolver_alertas", { p_ids: ids, p_resolucion: resolucion });

export const asignarFormularios = ({ reparto, tipo = "auditoria", nota = null }) =>
  invocarRpc("asignar_formularios", { p_reparto: reparto, p_tipo: tipo, p_nota: nota });

export const reasignarAsignaciones = ({ ids, nuevoAuditorId, motivo = null }) =>
  invocarRpc("reasignar_asignaciones", { p_ids: ids, p_nuevo_auditor: nuevoAuditorId, p_motivo: motivo });

export const devolverAsignaciones = ({ ids, motivo = null }) =>
  invocarRpc("devolver_asignaciones", { p_ids: ids, p_motivo: motivo });

export const marcarNoAuditable = ({ asignacionId, motivo }) =>
  invocarRpc("marcar_no_auditable", { p_asignacion: asignacionId, p_motivo: motivo });

export const resolverNoAuditable = ({ asignacionId, confirmar, respuesta = null }) =>
  invocarRpc("resolver_no_auditable", { p_asignacion: asignacionId, p_confirmar: confirmar, p_respuesta: respuesta });

export const iniciarRevision = ({ asignacionId }) =>
  invocarRpc("iniciar_revision", { p_asignacion: asignacionId });

export const responderRevision = ({ asignacionId, resultado, comentario }) =>
  invocarRpc("responder_revision", { p_asignacion: asignacionId, p_resultado: resultado, p_comentario: comentario });

export const resolverAlerta = ({ alertaId, resolucion }) =>
  invocarRpc("resolver_alerta", { p_alerta: alertaId, p_resolucion: resolucion });

export const actualizarSlaPlantilla = ({ plantilla, slaMinutos }) =>
  invocarRpc("actualizar_sla_plantilla", { p_plantilla: plantilla, p_sla_minutos: slaMinutos });

// --- Interventoría ---------------------------------------------------------
//
// Igual que Auditoría: las lecturas van directo a las tablas (RLS) y toda
// escritura pasa por funciones de Postgres (0003_interventoria.sql), que
// validan permisos, secuencia de etapas y exclusión analista/revisor.

function proyectoDesdeFila(fila) {
  return {
    id: fila.id,
    nombre: fila.nombre,
    zonaFrente: fila.zona_frente,
    estadoGeneral: fila.estado_general,
    etapaActualIndice: fila.etapa_actual_indice,
    motivoPausa: fila.motivo_pausa,
    creadoEnMs: aMs(fila.creado_en),
    finalizadoEnMs: aMs(fila.finalizado_en),
    etapas: (fila.etapas || []).map(etapaDesdeFila).sort((a, b) => a.indice - b.indice),
  };
}

function etapaDesdeFila(fila) {
  return {
    proyectoId: fila.proyecto_id,
    indice: fila.indice,
    nombre: fila.nombre,
    fase: fila.fase,
    rol: fila.rol,
    multiplesResponsables: fila.permite_multiples_responsables,
    estado: fila.estado,
    fechaInicioMs: aMs(fila.fecha_inicio),
    fechaFinMs: aMs(fila.fecha_fin),
    ubicacionEntregable: fila.ubicacion_entregable,
    comentarios: fila.comentarios,
    motivoPausaActual: fila.motivo_pausa_actual,
    revisaIndices: fila.etapas_revisadas_indices || [],
    responsables: (fila.etapa_responsables || []).map((r) => r.colaborador_id),
  };
}

const SELECT_PROYECTO = "*, etapas(*, etapa_responsables(colaborador_id))";

export async function listarProyectos() {
  const { data, error } = await supabase.from("proyectos").select(SELECT_PROYECTO).order("creado_en", { ascending: false });
  if (error) throw new Error(error.message);
  return (data || []).map(proyectoDesdeFila);
}

export async function obtenerProyecto(proyectoId) {
  const { data, error } = await supabase.from("proyectos").select(SELECT_PROYECTO).eq("id", proyectoId).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? proyectoDesdeFila(data) : null;
}

/** Bitácora de etapas, agrupada por `${proyectoId}:${indice}`. */
export async function listarEventosEtapas(proyectoIds = null) {
  let consulta = supabase.from("eventos_etapa").select("*").order("creado_en");
  if (proyectoIds) consulta = consulta.in("proyecto_id", proyectoIds);
  const { data, error } = await consulta;
  if (error) throw new Error(error.message);
  const agrupados = {};
  for (const f of data || []) {
    (agrupados[`${f.proyecto_id}:${f.indice}`] ??= []).push({
      id: f.id,
      tipo: f.tipo,
      actorId: f.actor_id,
      motivo: f.motivo,
      detalle: f.detalle,
      timestampMs: Date.parse(f.creado_en),
    });
  }
  return agrupados;
}

export function suscribirseAEtapas(callback) {
  const canal = supabase
    .channel("etapas-interventoria")
    .on("postgres_changes", { event: "*", schema: "public", table: "etapas" }, () => callback())
    .subscribe();
  return () => supabase.removeChannel(canal);
}

export const crearProyecto = ({ nombre, zonaFrente }) =>
  invocarRpc("crear_proyecto", { p_nombre: nombre, p_zona_frente: zonaFrente ?? null });

export const actualizarProyecto = ({ proyectoId, nombre, zonaFrente }) =>
  invocarRpc("actualizar_proyecto", { p_proyecto_id: proyectoId, p_nombre: nombre, p_zona_frente: zonaFrente ?? null });

export const cambiarEstadoProyecto = ({ proyectoId, estado, motivo }) =>
  invocarRpc("cambiar_estado_proyecto", { p_proyecto_id: proyectoId, p_estado: estado, p_motivo: motivo ?? null });

export const asignarResponsablesEtapa = ({ proyectoId, indice, colaboradores }) =>
  invocarRpc("asignar_responsables_etapa", { p_proyecto_id: proyectoId, p_indice: indice, p_colaboradores: colaboradores });

export const iniciarEtapa = ({ proyectoId, indice }) =>
  invocarRpc("iniciar_etapa", { p_proyecto_id: proyectoId, p_indice: indice });

export const pausarEtapa = ({ proyectoId, indice, motivo }) =>
  invocarRpc("pausar_etapa", { p_proyecto_id: proyectoId, p_indice: indice, p_motivo: motivo });

export const reanudarEtapa = ({ proyectoId, indice }) =>
  invocarRpc("reanudar_etapa", { p_proyecto_id: proyectoId, p_indice: indice });

export const registrarEntregableEtapa = ({ proyectoId, indice, ubicacion, comentarios }) =>
  invocarRpc("registrar_entregable_etapa", { p_proyecto_id: proyectoId, p_indice: indice, p_ubicacion: ubicacion ?? null, p_comentarios: comentarios ?? null });

export const finalizarEtapa = ({ proyectoId, indice, ubicacion, comentarios }) =>
  invocarRpc("finalizar_etapa", { p_proyecto_id: proyectoId, p_indice: indice, p_ubicacion: ubicacion ?? null, p_comentarios: comentarios ?? null });

export const descartarEtapa = ({ proyectoId, indice, motivo }) =>
  invocarRpc("descartar_etapa", { p_proyecto_id: proyectoId, p_indice: indice, p_motivo: motivo });

export const reabrirEtapa = ({ proyectoId, indice, motivo }) =>
  invocarRpc("reabrir_etapa", { p_proyecto_id: proyectoId, p_indice: indice, p_motivo: motivo });

// Lecturas agregadas (coordinador y apoyo) — ver 0004_auditoria_paquetes.sql.
export async function obtenerCodigosAsignados() {
  const { data, error } = await supabase.rpc("codigos_asignados");
  if (error) throw new Error(error.message);
  return new Set((data || []).map((x) => (typeof x === "string" ? x : x.codigos_asignados ?? Object.values(x)[0])));
}

/** Carga de cada auditor: pendientes, minutos pendientes (suma de SLA), cerradas desde `desdeMs`, atrasadas. */
export async function obtenerCargaAuditores(desdeMs) {
  const { data, error } = await supabase.rpc("carga_auditores", { p_desde: new Date(desdeMs).toISOString() });
  if (error) throw new Error(error.message);
  return new Map((data || []).map((f) => [f.auditor_id, {
    pendientes: f.pendientes, revisiones: f.revisiones, minutosPendientes: f.minutos_pendientes,
    cerradas: f.cerradas, atrasadas: f.atrasadas,
    pendientesInstalaciones: f.pendientes_instalaciones ?? 0, pendientesMantenimientos: f.pendientes_mantenimientos ?? 0,
  }]));
}

// =====================================================================
// Configuración (0005_configuracion.sql)
// =====================================================================

export async function obtenerAjustes() {
  const { data, error } = await supabase.from("ajustes").select("*").maybeSingle();
  if (error) throw new Error(error.message);
  return {
    pausaActivaMin: data?.pausa_activa_min ?? 15,
    colaObjetivoMin: data?.cola_objetivo_min ?? 60,
    prioridadProyectos: data?.prioridad_proyectos ?? "Sitoc",
    telegramGrupoId: data?.telegram_grupo_id ?? "",
    telegramTemas: data?.telegram_temas ?? {},
    actualizadoEn: data?.actualizado_en ?? null,
    actualizadoPor: data?.actualizado_por ?? null,
  };
}

/** Textos (separados por coma) que marcan un proyecto como prioritario al asignar. */
export const guardarPrioridadReparto = (texto) =>
  invocarRpc("guardar_prioridad_reparto", { p_prioridad_proyectos: texto ?? "" });

export async function guardarAjustes({ pausaActivaMin, telegramGrupoId, telegramTemas, colaObjetivoMin }) {
  await invocarRpc("guardar_ajustes", {
    p_cola_objetivo_min: colaObjetivoMin ?? null,
    p_pausa_activa_min: pausaActivaMin,
    p_telegram_grupo_id: telegramGrupoId || null,
    p_telegram_temas: telegramTemas ?? {},
  });
}

// --- Lo que detiene el reloj además de las pausas (ver domain/pausas.js tramosSinReloj) ---
/** Ausencias avisadas desde `desdeISO` (o aún abiertas), sin la conversación. */
export async function listarAusencias({ colaboradorId = null, desdeISO }) {
  let q = supabase.from("novedades").select("id, colaborador_id, creada_en, cerrada_en, regreso_estimado, estado").eq("tipo", "ausencia");
  if (colaboradorId) q = q.eq("colaborador_id", colaboradorId);
  const { data, error } = await q.or(`estado.neq.cerrada,cerrada_en.gte.${desdeISO}`).limit(1000);
  if (error) throw new Error(error.message);
  return (data || []).map((f) => ({
    id: f.id, colaboradorId: f.colaborador_id, creadaEnMs: aMs(f.creada_en), cerradaEnMs: aMs(f.cerrada_en),
    regresoEstimadoMs: aMs(f.regreso_estimado),
  }));
}
/** Revisiones que el auditor empezó a atender desde `desdeISO`. */
export async function listarRevisionesAtendidas({ auditorId = null, desdeISO }) {
  let q = supabase.from("asignaciones").select("*").eq("tipo", "revision").gte("iniciado_en", desdeISO);
  if (auditorId) q = q.eq("auditor_id", auditorId);
  const { data, error } = await q.limit(1000);
  if (error) throw new Error(error.message);
  return (data || []).map(asignacionDesdeFila);
}

export async function listarHorarios() {
  const { data, error } = await supabase.from("horarios_pais").select("*").order("pais");
  if (error) throw new Error(error.message);
  const hhmm = (t) => (t ? String(t).slice(0, 5) : "");
  return (data || []).map((f) => ({
    pais: f.pais,
    zonaHoraria: f.zona_horaria,
    dias: f.dias ?? {},
    almuerzoInicio: hhmm(f.almuerzo_inicio),
    almuerzoFin: hhmm(f.almuerzo_fin),
    actualizadoEn: f.actualizado_en,
    actualizadoPor: f.actualizado_por,
  }));
}

export async function guardarHorario({ pais, zonaHoraria, dias, almuerzoInicio, almuerzoFin }) {
  await invocarRpc("guardar_horario_pais", {
    p_pais: pais,
    p_zona_horaria: zonaHoraria,
    p_dias: dias,
    p_almuerzo_inicio: almuerzoInicio || null,
    p_almuerzo_fin: almuerzoFin || null,
  });
}

/** Map colaboradorId → chatId (el coordinador ve todos; los demás, el suyo). */
export async function listarTelegramChats() {
  const { data, error } = await supabase.from("telegram_chats").select("colaborador_id, chat_id");
  if (error) throw new Error(error.message);
  return new Map((data || []).map((f) => [f.colaborador_id, f.chat_id]));
}

export async function guardarTelegramChat({ colaboradorId, chatId }) {
  await invocarRpc("guardar_telegram_chat", { p_colaborador: colaboradorId, p_chat_id: chatId || null });
}

// =====================================================================
// Solicitudes del colaborador: ayuda, bloqueo, ausencia (0007_novedades.sql)
// =====================================================================

const novedadDesdeFila = (f) => ({
  id: f.id,
  colaboradorId: f.colaborador_id,
  tipo: f.tipo,
  codigo: f.codigo,
  detalle: f.detalle,
  regresoEstimadoMs: aMs(f.regreso_estimado),
  estado: f.estado,
  creadaEnMs: aMs(f.creada_en),
  ultimaActualizacionMs: aMs(f.ultima_actualizacion),
  atendidaPor: f.atendida_por,
  atendidaEnMs: aMs(f.atendida_en),
  cerradaPor: f.cerrada_por,
  cerradaEnMs: aMs(f.cerrada_en),
  cierre: f.cierre,
  categoria: f.categoria,
  subcategoria: f.subcategoria,
  enlace: f.enlace,
  mensajes: [],
  fotos: [], // rutas vigentes en Storage
  fotosBorradas: 0,
});

/**
 * Solicitudes visibles para quien consulta (las suyas, o todas si es
 * coordinador): las que siguen abiertas y las cerradas desde `cerradasDesdeISO`,
 * cada una con su conversación.
 */
export async function listarNovedades({ colaboradorId = null, cerradasDesdeISO = null } = {}) {
  let q = supabase.from("novedades").select("*");
  if (colaboradorId) q = q.eq("colaborador_id", colaboradorId);
  q = cerradasDesdeISO ? q.or(`estado.neq.cerrada,cerrada_en.gte.${cerradasDesdeISO}`) : q.neq("estado", "cerrada");
  const { data, error } = await q.order("creada_en", { ascending: false }).limit(300);
  if (error) throw new Error(error.message);
  const lista = (data || []).map(novedadDesdeFila);
  if (lista.length) {
    const { data: msgs, error: e2 } = await supabase.from("novedad_mensajes").select("*")
      .in("novedad_id", lista.map((n) => n.id)).order("creado_en", { ascending: true });
    if (e2) throw new Error(e2.message);
    const porId = new Map(lista.map((n) => [n.id, n]));
    for (const m of msgs || []) {
      porId.get(m.novedad_id)?.mensajes.push({ id: m.id, autorId: m.autor_id, texto: m.texto, creadoEnMs: aMs(m.creado_en) });
    }
    const { data: fotos } = await supabase.from("novedad_fotos").select("novedad_id, ruta, borrada_en")
      .in("novedad_id", lista.map((n) => n.id)).order("creada_en", { ascending: true });
    for (const f of fotos || []) {
      const n = porId.get(f.novedad_id);
      if (!n) continue;
      if (f.borrada_en) n.fotosBorradas++;
      else n.fotos.push(f.ruta);
    }
  }
  return lista;
}

// --- Tipos de novedad (editables en Configuración) ---
export async function listarCategoriasNovedad({ incluirInactivas = false } = {}) {
  let q = supabase.from("categorias_novedad").select("*");
  if (!incluirInactivas) q = q.eq("activo", true);
  const { data, error } = await q.order("categoria_texto").order("orden").order("subcategoria");
  if (error) throw new Error(error.message);
  return (data || []).map((f) => ({
    id: f.id, categoria: f.categoria, categoriaTexto: f.categoria_texto, subcategoria: f.subcategoria,
    descripcion: f.descripcion, activo: f.activo, orden: f.orden,
  }));
}
export const guardarCategoriaNovedad = ({ id = null, categoria, subcategoria, descripcion = null, activo = true, orden = null }) =>
  invocarRpc("guardar_categoria_novedad", {
    p_id: id, p_categoria: categoria, p_subcategoria: subcategoria, p_descripcion: descripcion, p_activo: activo, p_orden: orden,
  });

export const crearNovedad = ({ tipo, detalle, codigo = null, regresoEstimadoISO = null, categoria = null, subcategoria = null, enlace = null }) =>
  invocarRpc("crear_novedad", {
    p_tipo: tipo, p_detalle: detalle, p_codigo: codigo || null, p_regreso_estimado: regresoEstimadoISO,
    p_categoria: categoria, p_subcategoria: subcategoria, p_enlace: enlace || null,
  });

export const comentarNovedad = ({ novedadId, texto }) =>
  invocarRpc("comentar_novedad", { p_novedad: novedadId, p_texto: texto });

export const atenderNovedad = ({ novedadId }) => invocarRpc("atender_novedad", { p_novedad: novedadId });

export async function cerrarNovedad({ novedadId, cierre = null }) {
  const r = await invocarRpc("cerrar_novedad", { p_novedad: novedadId, p_cierre: cierre || null });
  // Al cerrarse (descartada o escalada) sus fotos ya no hacen falta: se borran; el registro queda.
  limpiarFotosVencidas().catch((e) => console.warn("No se pudieron borrar fotos:", e.message));
  return r;
}

// --- Fotos de ayudas y novedades (0017_fotos_novedades.sql, bucket "evidencias") ---
const BUCKET_FOTOS = "evidencias";
export async function subirFotoNovedad(novedadId, blob, indice = 0) {
  const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
  const ruta = `${novedadId}/${Date.now()}-${indice}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET_FOTOS).upload(ruta, blob, { contentType: blob.type || "image/jpeg", upsert: false });
  if (error) throw new Error(error.message);
  await invocarRpc("registrar_foto", { p_novedad: novedadId, p_ruta: ruta, p_bytes: blob.size });
  return ruta;
}
export async function descargarFoto(ruta) {
  const { data, error } = await supabase.storage.from(BUCKET_FOTOS).download(ruta);
  if (error) throw new Error(error.message);
  return data;
}
/** Borra de Storage las fotos de solicitudes cerradas o con más de un mes, y lo deja anotado. */
export async function limpiarFotosVencidas() {
  const rutas = (await invocarRpc("fotos_por_borrar", {}) || []).map((f) => f.ruta ?? f);
  if (!rutas.length) return 0;
  const { error } = await supabase.storage.from(BUCKET_FOTOS).remove(rutas);
  if (error) throw new Error(error.message);
  return invocarRpc("marcar_fotos_borradas", { p_rutas: rutas });
}

/** Avisa cuando cambian las solicitudes o sus mensajes (Realtime). */
export function suscribirseANovedades(nombre, callback) {
  const canal = supabase
    .channel(`novedades-${nombre}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "novedades" }, () => callback())
    .on("postgres_changes", { event: "*", schema: "public", table: "novedad_mensajes" }, () => callback())
    .subscribe();
  return () => supabase.removeChannel(canal);
}

// =====================================================================
// Pausas: activa, por falla y de ayuda (0008_pausas.sql)
// =====================================================================

const pausaDesdeFila = (f) => ({
  id: f.id,
  colaboradorId: f.colaborador_id,
  tipo: f.tipo,
  jornada: f.jornada,
  motivo: f.motivo,
  codigo: f.codigo,
  novedadId: f.novedad_id,
  inicioMs: aMs(f.inicio),
  finMs: aMs(f.fin),
  finRegistradoMs: aMs(f.fin_registrado),
  cuenta: f.cuenta,
  correccion: f.correccion,
  creadaPor: f.creada_por,
  finalizadaPor: f.finalizada_por,
});

/** Pausas abiertas y las que empezaron desde `desdeISO` (de una persona o de todo el equipo visible). */
export async function listarPausas({ colaboradorId = null, desdeISO } = {}) {
  let q = supabase.from("pausas").select("*");
  if (colaboradorId) q = q.eq("colaborador_id", colaboradorId);
  q = desdeISO ? q.or(`fin.is.null,inicio.gte.${desdeISO}`) : q.is("fin", null);
  const { data, error } = await q.order("inicio", { ascending: false }).limit(1000);
  if (error) throw new Error(error.message);
  return (data || []).map(pausaDesdeFila);
}

export const iniciarPausaActiva = () => invocarRpc("iniciar_pausa_activa", {});
export const iniciarPausaFalla = ({ colaboradorId, motivo }) =>
  invocarRpc("iniciar_pausa_falla", { p_colaborador: colaboradorId, p_motivo: motivo });
export const finalizarPausa = ({ pausaId }) => invocarRpc("finalizar_pausa", { p_pausa: pausaId });

export function suscribirseAPausas(nombre, callback) {
  const canal = supabase
    .channel(`pausas-${nombre}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "pausas" }, () => callback())
    .subscribe();
  return () => supabase.removeChannel(canal);
}

// --- Presencia en línea (0016_presencia.sql) ---
export const marcarActividad = () => invocarRpc("marcar_actividad", {});
/** Última actividad de cada colaborador: Map uid → ms. */
export async function listarUltimaActividad() {
  const { data, error } = await supabase.from("colaboradores").select("id, ultima_actividad");
  if (error) throw new Error(error.message);
  return new Map((data || []).map((f) => [f.id, aMs(f.ultima_actividad)]));
}
