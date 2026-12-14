// Datos y utilidades que comparten las pantallas de Auditoría.
import { listarColaboradores, listarPlantillas } from "../../api.js";
import { esc } from "../../util.js";

/** Carga colaboradores y plantillas una vez por apertura de la pestaña. */
export async function cargarContexto(yo) {
  const [colaboradores, plantillas] = await Promise.all([listarColaboradores(), listarPlantillas()]);
  const porUid = new Map(colaboradores.map((c) => [c.uid, c]));
  const porPlantilla = new Map(plantillas.map((p) => [p.plantilla, p]));
  const p = yo.permisos ?? {};
  return {
    yo,
    esCoordinador: !!p.coordinadorAuditoria,
    esApoyo: !p.coordinadorAuditoria && !!p.apoyoAuditoria,
    colaboradores,
    auditores: colaboradores.filter((c) => c.activo && c.permisos?.auditor).sort((a, b) => a.nombre.localeCompare(b.nombre)),
    plantillas,
    porPlantilla,
    nombre: (uid) => porUid.get(uid)?.nombre ?? "(desconocido)",
    colaborador: (uid) => porUid.get(uid),
    sla: (plantilla) => porPlantilla.get(plantilla)?.slaMinutos ?? null,
    tipoPlantilla: (plantilla) => porPlantilla.get(plantilla)?.tipo ?? null,
  };
}

/** Nombre corto de una plantilla de Sytex: "Ops - Instalaciones - Traslados" → "Traslados". */
export function plantillaCorta(plantilla) {
  const partes = String(plantilla ?? "").split(" - ");
  return partes.length >= 3 ? partes.slice(2).join(" - ") : String(plantilla ?? "");
}

/** Mapa tarea → formulario RE de esa tarea (si hay). */
export function reporTarea(formularios, ctx) {
  const mapa = new Map();
  for (const f of formularios) if (f.tarea && ctx.tipoPlantilla(f.plantilla) === "re") mapa.set(f.tarea, f);
  return mapa;
}

export const ETIQUETA_BLOQUE = { Instalaciones: "Instalaciones y traslados", Mantenimientos: "Mantenimientos", Correcciones: "Correcciones" };

/** Opciones de plantilla para el filtro múltiple, agrupadas por bloque y tipo. */
export function opcionesPlantillas(plantillas, { soloPrincipales = false, bloque = null } = {}) {
  const grupo = (p) => (p.tipo === "re" ? "RE (comprobación eléctrica)" : p.tipo !== "principal" ? "Correcciones"
    : ETIQUETA_BLOQUE[p.bloque] ?? "Otras");
  const orden = (g) => ["Instalaciones y traslados", "Mantenimientos", "Otras", "RE (comprobación eléctrica)", "Correcciones"].indexOf(g);
  return plantillas
    .filter((p) => bloque === "Correcciones" ? p.tipo === "correccion"
      : (!soloPrincipales || p.tipo === "principal") && (!bloque || p.bloque === bloque))
    .map((p) => ({ valor: p.plantilla, texto: plantillaCorta(p.plantilla), grupo: grupo(p) }))
    .sort((a, b) => orden(a.grupo) - orden(b.grupo) || a.texto.localeCompare(b.texto, "es"));
}

export const ESTADO_ASIGNACION = {
  pendiente: ["Pendiente", "espera"],
  no_auditable_solicitada: ["No auditable: por confirmar", "alerta"],
  esperando_sytex: ["Esperando a Sytex", "espera"],
  completada: ["Validada", "ok"],
  cerrada_por_otro: ["La cerró otra persona", "alerta"],
  no_auditable: ["No auditable", ""],
  reasignada: ["Reasignada", ""],
  devuelta: ["Devuelta a la bandeja", ""],
};

export function etiquetaEstado(estado, textoAlterno) {
  const [texto, clase] = ESTADO_ASIGNACION[estado] ?? [estado, ""];
  return `<span class="etiqueta-estado ${clase}">${esc(textoAlterno ?? texto)}</span>`;
}

export function badgeSytex(estado) {
  const clase = { Enviado: "badge-pausada", Aprobado: "badge-activa", Cancelado: "badge-descartada" }[estado] ?? "badge-pendiente";
  return `<span class="badge ${clase}">${esc(estado ?? "—")}</span>`;
}

/** Opciones de auditor para un <select>, con su carga pendiente en minutos. */
export function opcionesAuditores(ctx, cargaPorAuditor = new Map(), { excluir = null } = {}) {
  return ctx.auditores
    .filter((a) => a.uid !== excluir)
    .map((a) => {
      const c = cargaPorAuditor.get(a.uid);
      const extra = c ? ` — ${c.pendientes} pend.` : "";
      return `<option value="${esc(a.uid)}">${esc(a.nombre)}${extra}</option>`;
    })
    .join("");
}
