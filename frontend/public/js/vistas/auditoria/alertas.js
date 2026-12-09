// Alertas para el coordinador: tareas que rompen el flujo, formularios
// cerrados por otra persona, correcciones por crear o eliminar y solicitudes
// de "no auditable".
import { listarAlertas, resolverAlerta, resolverNoAuditable, suscribirseANovedades } from "../../api.js";
import * as solicitudes from "../novedades/panelCoordinacion.js";

let desuscribir = null;
import { esc, formatearFechaHora, textoError, avisar, pedirDatos, haceDiasISO, copiarTexto } from "../../util.js";

const TIPOS = {
  no_auditable: { titulo: "No auditable: por confirmar", ayuda: "El auditor no pudo auditarlo. Confirma (sale de su meta) o respóndele con la solución." },
  estructura_tarea: { titulo: "Tareas que rompen el flujo", ayuda: "Una tarea solo puede tener un formulario principal, a lo sumo su corrección y a lo sumo un RE. Revisar y escalar." },
  generar_correccion: { titulo: "Generar corrección", ayuda: "El resultado pasó de Aprobado a Cancelado: falta crear la corrección en Sytex." },
  eliminar_correccion: { titulo: "Eliminar corrección", ayuda: "El resultado pasó de Cancelado a Aprobado: la corrección ya no aplica y debe eliminarse en Sytex." },
  cerrado_por_otro: { titulo: "Cerrados por otra persona", ayuda: "Quien cerró en Sytex no es el auditor asignado: no se le cuenta a nadie hasta que se aclare." },
};

export async function render(contenedor, ctx, nav) {
  const todas = await listarAlertas({ incluirResueltasDesdeISO: `${haceDiasISO(7)}T00:00:00` });
  const abiertas = todas.filter((a) => a.estado === "abierta");
  const resueltas = todas.filter((a) => a.estado === "resuelta");

  const grupo = (tipo) => {
    const lista = abiertas.filter((a) => a.tipo === tipo);
    if (lista.length === 0) return "";
    return `<div class="card">
      <div class="cabecera-card" style="margin-bottom:4px">
        <h3>${esc(TIPOS[tipo].titulo)} <span class="contador">${lista.length}</span></h3>
        ${lista.some((a) => a.codigo) ? `<button class="btn btn-sm" data-copiar="${esc(tipo)}">Copiar códigos</button>` : ""}
      </div>
      <p class="muted" style="margin-bottom:10px">${esc(TIPOS[tipo].ayuda)}</p>
      <table><tbody>${lista.map((a) => `
        <tr data-id="${esc(a.id)}">
          <td style="width:130px"><span class="codigo">${esc(a.codigo ?? a.tarea ?? "")}</span>${a.codigo && a.tarea ? `<div class="muted codigo">${esc(a.tarea)}</div>` : ""}</td>
          <td>${esc(a.detalle)}<div class="muted">${formatearFechaHora(a.actualizadaEnMs ?? a.creadaEnMs)}</div></td>
          <td class="acciones-fila" style="justify-content:flex-end">
            ${tipo === "no_auditable"
              ? `<button class="btn btn-sm" data-accion="responder">Responder con solución</button>
                 <button class="btn btn-sm btn-primario" data-accion="confirmar">Confirmar no auditable</button>`
              : '<button class="btn btn-sm" data-accion="resolver">Marcar resuelta</button>'}
          </td>
        </tr>`).join("")}</tbody></table>
    </div>`;
  };

  contenedor.innerHTML = `
    <div id="solicitudes"></div>
    ${abiertas.length === 0 ? '<div class="card"><p class="muted">No hay alertas de formularios abiertas.</p></div>' : ""}
    ${Object.keys(TIPOS).map(grupo).join("")}
    ${resueltas.length ? `<div class="card"><details><summary>Resueltas en los últimos 7 días (${resueltas.length})</summary>
      <table><tbody>${resueltas.map((a) => `<tr>
        <td style="width:130px"><span class="codigo">${esc(a.codigo ?? a.tarea ?? "")}</span></td>
        <td>${esc(TIPOS[a.tipo]?.titulo ?? a.tipo)}<div class="muted">${esc(a.detalle)}</div></td>
        <td class="muted">${esc(a.resolucion ?? "")}<div>${a.resueltaPor ? esc(ctx.nombre(a.resueltaPor)) + " · " : ""}${formatearFechaHora(a.resueltaEnMs)}</div></td>
      </tr>`).join("")}</tbody></table></details></div>` : ""}`;

  contenedor.querySelectorAll("[data-copiar]").forEach((b) => b.addEventListener("click", async () => {
    const cods = abiertas.filter((a) => a.tipo === b.dataset.copiar && a.codigo).map((a) => a.codigo);
    await copiarTexto(cods.join("\n"));
    avisar(`${cods.length} código(s) copiados.`, "ok");
  }));

  // Solo los botones de las alertas de formularios (las solicitudes manejan los suyos).
  contenedor.querySelectorAll("tr[data-id] button[data-accion]").forEach((b) => b.addEventListener("click", async () => {
    const alerta = abiertas.find((a) => a.id === b.closest("tr").dataset.id);
    try {
      if (b.dataset.accion === "resolver") {
        const r = await pedirDatos({
          titulo: "Marcar alerta como resuelta",
          descripcion: alerta.detalle,
          campos: [{ nombre: "nota", etiqueta: "Qué se hizo", placeholder: "Ej.: corrección eliminada en Sytex; escalado a operaciones…" }],
          textoAceptar: "Marcar resuelta",
        });
        if (!r) return;
        await resolverAlerta({ alertaId: alerta.id, resolucion: r.nota });
      } else if (b.dataset.accion === "confirmar") {
        const r = await pedirDatos({
          titulo: `Confirmar ${alerta.codigo} como no auditable`,
          descripcion: "Sale de la meta del auditor y del pendiente.",
          campos: [{ nombre: "nota", etiqueta: "Comentario (opcional)" }],
          textoAceptar: "Confirmar",
        });
        if (!r) return;
        await resolverNoAuditable({ asignacionId: alerta.asignacionId, confirmar: true, respuesta: r.nota || null });
      } else {
        const r = await pedirDatos({
          titulo: `Responder al auditor — ${alerta.codigo}`,
          descripcion: alerta.detalle,
          campos: [{ nombre: "respuesta", etiqueta: "Solución para cerrar la auditoría", tipo: "textarea", requerido: true }],
          textoAceptar: "Enviar y devolver al auditor",
        });
        if (!r) return;
        await resolverNoAuditable({ asignacionId: alerta.asignacionId, confirmar: false, respuesta: r.respuesta });
      }
      avisar("Hecho.", "ok");
      await render(contenedor, ctx, nav);
      nav?.refrescarContador?.();
    } catch (err) {
      avisar(textoError(err));
    }
  }));

  // Solicitudes del equipo (ayuda, bloqueo, ausencia), al día con Realtime.
  const panel = contenedor.querySelector("#solicitudes");
  const pintarSolicitudes = () => solicitudes.render(panel, ctx, { irA: nav?.irA, alCambiar: () => nav?.refrescarContador?.() });
  await pintarSolicitudes();
  desuscribir?.();
  let pendiente = null;
  desuscribir = suscribirseANovedades("alertas", () => {
    if (!panel.isConnected) { desuscribir?.(); desuscribir = null; return; }
    clearTimeout(pendiente);
    pendiente = setTimeout(() => pintarSolicitudes().catch(() => {}), 150);
  });
}
