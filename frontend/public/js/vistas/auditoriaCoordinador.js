// Auditoría para coordinadores y apoyo de asignaciones. Pantalla con
// sub-pestañas; cada una vive en vistas/auditoria/*.js.
import { listarAlertas, listarNovedades, suscribirseANovedades } from "../api.js";
import { esc, textoError, avisar } from "../util.js";
import { TIPOS_NOVEDAD } from "../domain/novedades.js";
import { cargarContexto } from "./auditoria/contexto.js";
import * as asignar from "./auditoria/asignar.js";
import * as seguimiento from "./auditoria/seguimiento.js";
import * as formularios from "./auditoria/formularios.js";
import * as alertas from "./auditoria/alertas.js";
import * as importar from "./auditoria/importar.js";
import * as rendimiento from "./auditoria/rendimiento.js";

let subtabActual = "asignar";
let desuscribir = null;

export async function render(contenedor, yo) {
  const ctx = await cargarContexto(yo);
  const secciones = [
    { id: "asignar", texto: "Asignar", modulo: asignar },
    { id: "seguimiento", texto: "Seguimiento", modulo: seguimiento },
    { id: "formularios", texto: "Formularios", modulo: formularios },
    ...(ctx.esCoordinador ? [
      { id: "rendimiento", texto: "Rendimiento", modulo: rendimiento },
      { id: "alertas", texto: "Alertas y solicitudes", modulo: alertas },
      { id: "importar", texto: "Importar", modulo: importar },
    ] : []),
  ];
  if (!secciones.some((s) => s.id === subtabActual)) subtabActual = secciones[0].id;

  contenedor.innerHTML = `
    ${ctx.esApoyo ? '<p class="muted" style="margin-bottom:10px">Modo apoyo: asignas y reasignas, y ves el avance de los paquetes que tú creas.</p>' : ""}
    <nav class="subtabs">${secciones.map((s) => `
      <div class="subtab ${s.id === subtabActual ? "activa" : ""}" data-id="${s.id}">${esc(s.texto)}${s.id === "alertas" ? ' <span class="contador oculto" id="contadorAlertas"></span>' : ""}</div>`).join("")}
    </nav>
    <div id="subpanel"><p class="muted">Cargando…</p></div>`;

  const subpanel = contenedor.querySelector("#subpanel");
  const abrir = async (id) => {
    subtabActual = id;
    contenedor.querySelectorAll(".subtab").forEach((t) => t.classList.toggle("activa", t.dataset.id === id));
    // Cada apertura usa un contenedor nuevo: si una pantalla anterior termina
    // de redibujarse tarde (p. ej. después de una acción), escribe en un
    // elemento que ya no está en la página y no pisa la pantalla actual.
    const panel = document.createElement("div");
    panel.innerHTML = '<p class="muted">Cargando…</p>';
    subpanel.replaceChildren(panel);
    try {
      await secciones.find((s) => s.id === id).modulo.render(panel, ctx, { irA: abrir, refrescarContador });
    } catch (err) {
      panel.innerHTML = `<div class="mensaje mensaje-error">${esc(textoError(err))}</div>`;
    }
  };
  // Contador = alertas abiertas + solicitudes sin atender. Avisa las solicitudes nuevas.
  let conocidas = null;
  const refrescarContador = async () => {
    if (!ctx.esCoordinador) return;
    const [abiertas, novedades] = await Promise.all([listarAlertas().catch(() => []), listarNovedades().catch(() => [])]);
    const sinAtender = novedades.filter((n) => n.estado === "abierta");
    if (conocidas) {
      for (const n of sinAtender.filter((x) => !conocidas.has(x.id))) {
        avisar(`${TIPOS_NOVEDAD[n.tipo]?.icono ?? ""} ${ctx.nombre(n.colaboradorId)}: ${TIPOS_NOVEDAD[n.tipo]?.texto ?? n.tipo} — ${n.detalle.slice(0, 80)}`, "ok");
      }
    }
    conocidas = new Set(novedades.map((n) => n.id));
    const el = contenedor.querySelector("#contadorAlertas");
    if (!el) return;
    const total = abiertas.length + sinAtender.length;
    el.textContent = total;
    el.classList.toggle("oculto", total === 0);
  };
  contenedor.querySelectorAll(".subtab").forEach((t) => t.addEventListener("click", () => abrir(t.dataset.id)));
  refrescarContador();
  desuscribir?.();
  if (ctx.esCoordinador) {
    let pendiente = null;
    desuscribir = suscribirseANovedades("coordinacion", () => {
      if (!contenedor.isConnected) { desuscribir?.(); desuscribir = null; return; }
      clearTimeout(pendiente);
      pendiente = setTimeout(() => refrescarContador().catch(() => {}), 200);
    });
  }
  await abrir(subtabActual);
}
