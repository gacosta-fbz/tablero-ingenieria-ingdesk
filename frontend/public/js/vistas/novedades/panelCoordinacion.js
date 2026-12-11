// Solicitudes del equipo para la coordinación (en la pestaña Alertas):
// ayudas, bloqueos y ausencias, con conversación, atención y cierre.
import { listarNovedades, comentarNovedad, atenderNovedad, cerrarNovedad } from "../../api.js";
import { esc, pedirDatos, textoError, avisar, haceDiasISO } from "../../util.js";
import { ordenarNovedades, situacionNovedad } from "../../domain/novedades.js";
import { chipTipo, etiquetaEstadoNovedad, htmlConversacion, htmlSituacion } from "./comun.js";

const seleccion = new Set();

/** Pinta las solicitudes en `contenedor`. `alCambiar` se llama tras cada acción (contador). */
// `novedades`: lista ya cargada (si no, se consulta). `tipos`: Set de tipos a
// mostrar (null = todos). `texto`: búsqueda en código, persona y conversación.
export async function render(contenedor, ctx, { irA = null, alCambiar = () => {}, novedades = null, tipos = null, texto = "" } = {}) {
  const lista = novedades ?? await listarNovedades({ cerradasDesdeISO: `${haceDiasISO(7)}T00:00:00` });
  const t = String(texto ?? "").trim().toLowerCase();
  const coincide = (n) => (!tipos || tipos.has(n.tipo)) && (!t || [n.codigo, n.detalle, ctx.nombre(n.colaboradorId), n.subcategoria,
    ...n.mensajes.map((m) => m.texto)].some((v) => String(v ?? "").toLowerCase().includes(t)));
  const todas = lista.filter(coincide);
  const ahora = Date.now();
  const vivas = ordenarNovedades(todas.filter((n) => n.estado !== "cerrada"), ahora);
  const cerradas = todas.filter((n) => n.estado === "cerrada");
  // La selección sobrevive a los repintados (Realtime, filtros) mientras la solicitud siga abierta.
  for (const id of [...seleccion]) if (!vivas.some((n) => n.id === id)) seleccion.delete(id);
  const sinAtender = vivas.filter((n) => n.estado === "abierta").length;
  const nombreDe = (uid) => (uid ? ctx.nombre(uid) : "");

  const tarjeta = (n) => {
    const s = situacionNovedad(n, ahora);
    const urgente = n.estado === "abierta" || s.debeActualizar || s.ausenciaVencida;
    return `<div class="solicitud ${urgente ? "solicitud-urgente" : ""}" data-id="${esc(n.id)}">
      <div class="cabecera-card" style="margin-bottom:4px">
        <div><input type="checkbox" data-sel ${seleccion.has(n.id) ? "checked" : ""} title="Seleccionar para cerrar varias" style="margin-right:6px">${chipTipo(n.tipo)} <strong>${esc(ctx.nombre(n.colaboradorId))}</strong> ${etiquetaEstadoNovedad(n.estado)}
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
        <div class="acciones-fila oculto" data-lote>
          <span class="muted"><strong data-nsel>0</strong> seleccionada(s)</span>
          <button class="btn btn-sm" data-lote-quitar>Quitar selección</button>
          <button class="btn btn-sm btn-primario" data-lote-cerrar>Cerrar seleccionadas…</button>
        </div>
      </div>
      <p class="muted" style="margin-bottom:10px">Ayudas, novedades, bloqueos y ausencias que reporta el equipo. Las ayudas también las ven y responden los
      compañeros. Un bloqueo debe actualizarse cada 30 minutos; si pasa de 30 minutos, conviene reasignar sus pendientes.</p>
      ${vivas.length ? vivas.map(tarjeta).join("") : `<p class="muted">${lista.some((n) => n.estado !== "cerrada") ? "Ninguna solicitud coincide con el filtro." : "No hay solicitudes abiertas."}</p>`}
      ${cerradas.length ? `<details style="margin-top:8px"><summary class="muted">Cerradas en los últimos 7 días (${cerradas.length})</summary>
        ${cerradas.map((n) => `<div class="solicitud">${chipTipo(n.tipo)} <strong>${esc(ctx.nombre(n.colaboradorId))}</strong>
          ${n.codigo ? `<span class="codigo">${esc(n.codigo)}</span>` : ""}${htmlConversacion(n, nombreDe)}</div>`).join("")}
      </details>` : ""}
    </div>`;

  const repintar = () => render(contenedor, ctx, { irA, alCambiar, tipos, texto });
  const pintarLote = () => {
    contenedor.querySelector("[data-lote]").classList.toggle("oculto", seleccion.size === 0);
    contenedor.querySelector("[data-nsel]").textContent = seleccion.size;
  };
  pintarLote();
  contenedor.querySelectorAll("[data-sel]").forEach((cb) => cb.addEventListener("change", () => {
    const id = cb.closest("[data-id]").dataset.id;
    if (cb.checked) seleccion.add(id); else seleccion.delete(id);
    pintarLote();
  }));
  contenedor.querySelector("[data-lote-quitar]").addEventListener("click", () => {
    seleccion.clear();
    contenedor.querySelectorAll("[data-sel]").forEach((cb) => (cb.checked = false));
    pintarLote();
  });
  contenedor.querySelector("[data-lote-cerrar]").addEventListener("click", async () => {
    const elegidas = vivas.filter((n) => seleccion.has(n.id));
    const r = await pedirDatos({
      titulo: `Cerrar ${elegidas.length} solicitud(es)`,
      descripcion: "La misma nota de cierre queda en todas. Las ayudas cerradas devuelven el reloj al auditor.",
      campos: [{ nombre: "cierre", etiqueta: "Cómo se resolvió (opcional)" }],
      textoAceptar: `Cerrar ${elegidas.length}`,
    });
    if (!r) return;
    seleccion.clear();
    let ok = 0;
    const fallos = [];
    for (const n of elegidas) {
      try {
        await cerrarNovedad({ novedadId: n.id, cierre: r.cierre });
        ok++;
      } catch (err) {
        fallos.push(`${n.codigo ?? ctx.nombre(n.colaboradorId)}: ${textoError(err)}`);
      }
    }
    avisar(fallos.length ? `Se cerraron ${ok}; ${fallos.length} no se pudieron cerrar (${fallos.join("; ")}).` : `${ok} solicitud(es) cerradas.`, fallos.length ? "error" : "ok");
    alCambiar();
    if (!novedades) await repintar();
  });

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
      alCambiar();
      // Con lista propia se repinta aquí; si vino de fuera, quien la pasó la recarga en alCambiar.
      if (!novedades) await repintar();
    } catch (err) {
      avisar(textoError(err));
    }
  }));
}
