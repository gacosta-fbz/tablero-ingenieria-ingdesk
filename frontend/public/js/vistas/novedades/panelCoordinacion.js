// Solicitudes del equipo para la coordinación (en la pestaña Alertas):
// ayudas, bloqueos y ausencias, con conversación, atención y cierre.
import { listarNovedades, comentarNovedad, atenderNovedad, cerrarNovedad } from "../../api.js";
import { esc, pedirDatos, textoError, avisar, haceDiasISO } from "../../util.js";
import { ordenarNovedades, situacionNovedad } from "../../domain/novedades.js";
import { chipTipo, etiquetaEstadoNovedad, htmlConversacion, htmlSituacion } from "./comun.js";

/** Pinta las solicitudes en `contenedor`. `alCambiar` se llama tras cada acción (contador). */
export async function render(contenedor, ctx, { irA = null, alCambiar = () => {} } = {}) {
  const todas = await listarNovedades({ cerradasDesdeISO: `${haceDiasISO(7)}T00:00:00` });
  const ahora = Date.now();
  const vivas = ordenarNovedades(todas.filter((n) => n.estado !== "cerrada"), ahora);
  const cerradas = todas.filter((n) => n.estado === "cerrada");
  const sinAtender = vivas.filter((n) => n.estado === "abierta").length;
  const nombreDe = (uid) => (uid ? ctx.nombre(uid) : "");

  const tarjeta = (n) => {
    const s = situacionNovedad(n, ahora);
    const urgente = n.estado === "abierta" || s.debeActualizar || s.ausenciaVencida;
    return `<div class="solicitud ${urgente ? "solicitud-urgente" : ""}" data-id="${esc(n.id)}">
      <div class="cabecera-card" style="margin-bottom:4px">
        <div>${chipTipo(n.tipo)} <strong>${esc(ctx.nombre(n.colaboradorId))}</strong> ${etiquetaEstadoNovedad(n.estado)}
          ${n.codigo ? `<span class="codigo">${esc(n.codigo)}</span>` : ""}</div>
        <div class="acciones-fila">
          ${s.proponerReasignar && irA ? '<button class="btn btn-sm" data-accion="reasignar">Ir a Seguimiento</button>' : ""}
          ${n.estado === "abierta" ? '<button class="btn btn-sm" data-accion="atender">Atender</button>' : ""}
          <button class="btn btn-sm btn-primario" data-accion="responder">Responder</button>
          <button class="btn btn-sm" data-accion="cerrar">Cerrar</button>
        </div>
      </div>
      <div class="muted" style="margin-bottom:4px">${htmlSituacion(n, ahora, { paraCoordinacion: true })}</div>
      ${htmlConversacion(n, nombreDe)}
    </div>`;
  };

  contenedor.innerHTML = `
    <div class="card">
      <div class="cabecera-card" style="margin-bottom:4px">
        <h3>Solicitudes del equipo ${sinAtender ? `<span class="contador">${sinAtender}</span>` : ""}</h3>
      </div>
      <p class="muted" style="margin-bottom:10px">Ayudas, novedades, bloqueos y ausencias que reporta el equipo. Las ayudas también las ven y responden los
      compañeros. Un bloqueo debe actualizarse cada 30 minutos; si pasa de 30 minutos, conviene reasignar sus pendientes.</p>
      ${vivas.length ? vivas.map(tarjeta).join("") : '<p class="muted">No hay solicitudes abiertas.</p>'}
      ${cerradas.length ? `<details style="margin-top:8px"><summary class="muted">Cerradas en los últimos 7 días (${cerradas.length})</summary>
        ${cerradas.map((n) => `<div class="solicitud">${chipTipo(n.tipo)} <strong>${esc(ctx.nombre(n.colaboradorId))}</strong>
          ${n.codigo ? `<span class="codigo">${esc(n.codigo)}</span>` : ""}${htmlConversacion(n, nombreDe)}</div>`).join("")}
      </details>` : ""}
    </div>`;

  contenedor.querySelectorAll("button[data-accion]").forEach((b) => b.addEventListener("click", async () => {
    const n = vivas.find((x) => x.id === b.closest("[data-id]").dataset.id);
    try {
      if (b.dataset.accion === "reasignar") return irA("seguimiento");
      if (b.dataset.accion === "atender") {
        await atenderNovedad({ novedadId: n.id });
      } else if (b.dataset.accion === "responder") {
        const r = await pedirDatos({
          titulo: `Responder a ${ctx.nombre(n.colaboradorId)}`,
          descripcion: n.detalle,
          campos: [{ nombre: "texto", etiqueta: "Respuesta", tipo: "textarea", requerido: true }],
          textoAceptar: "Enviar",
        });
        if (!r) return;
        await comentarNovedad({ novedadId: n.id, texto: r.texto });
      } else if (b.dataset.accion === "cerrar") {
        const r = await pedirDatos({
          titulo: "Cerrar la solicitud",
          descripcion: n.detalle,
          campos: [{ nombre: "cierre", etiqueta: "Cómo se resolvió (opcional)" }],
          textoAceptar: "Cerrar",
        });
        if (!r) return;
        await cerrarNovedad({ novedadId: n.id, cierre: r.cierre });
      }
      await render(contenedor, ctx, { irA, alCambiar });
      alCambiar();
    } catch (err) {
      avisar(textoError(err));
    }
  }));
}
