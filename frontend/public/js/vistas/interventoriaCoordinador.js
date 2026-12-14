import {
  listarProyectos, listarColaboradores, listarEventosEtapas, crearProyecto, actualizarProyecto,
  cambiarEstadoProyecto,
} from "../api.js";
import {
  esc, mostrarMensaje, ocultarMensaje, textoError, badgeEstado, formatearFechaHora, formatearHoras, pedirDatos,
} from "../util.js";
import { duracionEtapa, metricasInterventoria } from "../domain/interventoria.js";
import { mejorarTabla } from "../tablas.js";
import {
  progresoHtml, entregableHtml, accionesDisponibles, botonesAccionesHtml, ejecutarAccion, responsablesHtml,
} from "./etapasComun.js";

const MS_H = 3_600_000;
let proyectoAbiertoId = null; // se conserva al recargar, para no perder la vista de detalle

export async function render(contenedor, yo) {
  const [proyectos, colaboradores, eventos] = await Promise.all([
    listarProyectos(), listarColaboradores(), listarEventosEtapas(),
  ]);
  const ctx = {
    contenedor, yo, proyectos, colaboradores, eventos,
    nombreDe: (uid) => colaboradores.find((c) => c.uid === uid)?.nombre ?? "(desconocido)",
    recargar: () => render(contenedor, yo),
  };
  const abierto = proyectos.find((p) => p.id === proyectoAbiertoId);
  if (abierto) return pintarDetalle(ctx, abierto);
  proyectoAbiertoId = null;
  pintarLista(ctx);
}

// ---------------------------------------------------------------------------
// Lista de proyectos + métricas
// ---------------------------------------------------------------------------

function pintarLista(ctx) {
  const { contenedor, proyectos, eventos, nombreDe } = ctx;
  const ahora = Date.now();
  const cuenta = (estado) => proyectos.filter((p) => p.estadoGeneral === estado).length;
  const etapasEnCurso = proyectos.flatMap((p) => p.etapas).filter((e) => e.estado === "en_curso").length;
  const todasLasEtapas = proyectos.flatMap((p) => p.etapas);
  const metricas = metricasInterventoria(todasLasEtapas, eventos, ahora);

  contenedor.innerHTML = `
    <div class="grid-metricas">
      <div class="metrica"><div class="etiqueta">Proyectos en curso</div><div class="valor">${cuenta("en_curso")}</div></div>
      <div class="metrica"><div class="etiqueta">Pausados</div><div class="valor">${cuenta("pausado")}</div></div>
      <div class="metrica"><div class="etiqueta">Finalizados</div><div class="valor">${cuenta("finalizado")}</div></div>
      <div class="metrica"><div class="etiqueta">Etapas trabajándose ahora</div><div class="valor">${etapasEnCurso}</div></div>
    </div>

    <div class="card">
      <h3 style="margin-bottom:12px">Nuevo proyecto</h3>
      <div id="proyMensaje" class="mensaje oculto"></div>
      <div class="form-fila">
        <div class="campo"><label>Nombre</label><input id="pNombre" type="text" placeholder="ej. INT-UFI-LORICA_IV" style="min-width:260px"></div>
        <div class="campo"><label>Zona / frente</label><input id="pZona" type="text" placeholder="opcional"></div>
        <button class="btn btn-primario" id="btnCrearProyecto">Crear proyecto</button>
      </div>
      <p class="muted">Se crea con sus 13 etapas en "pendiente". Luego asignas responsables a cada etapa desde el detalle.</p>
    </div>

    <div class="card">
      <div class="cabecera-card">
        <h3>Proyectos</h3>
        <div class="acciones-fila">
          <select id="filtroEstado">
            <option value="vivos">En curso y pausados</option>
            <option value="todos">Todos</option>
            <option value="finalizado">Finalizados</option>
          </select>
          <input id="filtroTexto" type="text" placeholder="Buscar proyecto…">
        </div>
      </div>
      <div class="tabla-alta"><table>
        <thead><tr><th>Proyecto</th><th>Estado</th><th style="min-width:180px">Avance</th><th>Etapa actual</th><th>Responsables</th><th>Horas trabajadas</th></tr></thead>
        <tbody id="tablaProyectos"></tbody>
      </table></div>
    </div>

    <div class="card">
      <h3 style="margin-bottom:6px">Tiempos de Interventoría</h3>
      <p class="muted" style="margin-bottom:10px">Horas trabajadas (sin pausas). Por etapa: promedio de las etapas ya finalizadas. Por fase: promedio entre proyectos que ya cerraron esa fase completa.</p>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px">
        <div class="tabla-scroll"><table>
          <thead><tr><th>#</th><th>Etapa</th><th>Promedio</th><th>Finalizadas</th></tr></thead>
          <tbody>${metricas.porEtapa.map((m) => `
            <tr><td>${m.indice}</td><td>${esc(m.nombre)}</td><td>${formatearHoras(m.promedioHoras)}</td><td>${m.finalizadas}</td></tr>`).join("")}
          </tbody>
        </table></div>
        <div class="tabla-scroll"><table>
          <thead><tr><th>Fase</th><th>Promedio por proyecto</th><th>Proyectos</th></tr></thead>
          <tbody>${metricas.porFase.map((m) => `
            <tr><td>${esc(m.fase === "—" ? "Previa (cartografía)" : `Fase ${m.fase}`)}</td><td>${formatearHoras(m.promedioHoras)}</td><td>${m.proyectos}</td></tr>`).join("")}
          </tbody>
        </table></div>
      </div>
    </div>
  `;

  const pintarFilas = () => {
    const estado = contenedor.querySelector("#filtroEstado").value;
    const texto = contenedor.querySelector("#filtroTexto").value.trim().toLowerCase();
    const visibles = proyectos
      .filter((p) => estado === "todos" || (estado === "vivos" ? p.estadoGeneral !== "finalizado" : p.estadoGeneral === estado))
      .filter((p) => !texto || p.nombre.toLowerCase().includes(texto) || (p.zonaFrente || "").toLowerCase().includes(texto));
    contenedor.querySelector("#tablaProyectos").innerHTML = visibles.map((p) => {
      const actual = p.etapas.find((e) => e.indice === p.etapaActualIndice);
      const horas = metricas.porProyecto[p.id]?.horasTrabajadas ?? 0;
      return `
        <tr class="fila-clic" data-id="${esc(p.id)}">
          <td><strong>${esc(p.nombre)}</strong>${p.zonaFrente ? `<div class="muted">${esc(p.zonaFrente)}</div>` : ""}</td>
          <td>${badgeEstado(p.estadoGeneral)}${p.estadoGeneral === "pausado" ? `<div class="muted">${esc(p.motivoPausa)}</div>` : ""}</td>
          <td>${progresoHtml(p.etapas)}</td>
          <td>${p.estadoGeneral === "finalizado" ? '<span class="muted">—</span>' : `${actual.indice}. ${esc(actual.nombre)} ${badgeEstado(actual.estado, actual.estado === "descartada" ? "no aplica" : undefined)}`}</td>
          <td>${p.estadoGeneral === "finalizado" ? "" : responsablesHtml(actual, nombreDe)}</td>
          <td>${formatearHoras(horas)}</td>
        </tr>`;
    }).join("") || `<tr><td colspan="6" class="muted">No hay proyectos${proyectos.length ? " con ese filtro" : " todavía"}.</td></tr>`;
    contenedor.querySelectorAll("#tablaProyectos tr[data-id]").forEach((tr) =>
      tr.addEventListener("click", () => {
        proyectoAbiertoId = tr.dataset.id;
        ctx.recargar();
      })
    );
  };
  contenedor.querySelector("#filtroEstado").addEventListener("change", pintarFilas);
  contenedor.querySelector("#filtroTexto").addEventListener("input", pintarFilas);
  mejorarTabla(contenedor.querySelector("#tablaProyectos").closest("table"), { id: "proyectos-interventoria" });
  pintarFilas();

  contenedor.querySelector("#btnCrearProyecto").addEventListener("click", async (ev) => {
    const mensaje = contenedor.querySelector("#proyMensaje");
    ocultarMensaje(mensaje);
    const nombre = contenedor.querySelector("#pNombre").value.trim();
    const zonaFrente = contenedor.querySelector("#pZona").value.trim();
    if (!nombre) return mostrarMensaje(mensaje, "Indica el nombre del proyecto.", "error");
    ev.target.disabled = true;
    try {
      proyectoAbiertoId = await crearProyecto({ nombre, zonaFrente });
      await ctx.recargar();
    } catch (err) {
      mostrarMensaje(mensaje, textoError(err), "error");
      ev.target.disabled = false;
    }
  });
}

// ---------------------------------------------------------------------------
// Detalle de un proyecto: las 13 etapas
// ---------------------------------------------------------------------------

function pintarDetalle(ctx, proyecto) {
  const { contenedor, yo, eventos, colaboradores, nombreDe } = ctx;
  const ahora = Date.now();
  const opciones = { esCoordinador: true, uid: yo.uid };

  contenedor.innerHTML = `
    <div class="acciones-fila" style="margin-bottom:12px"><button class="btn btn-sm" id="btnVolver">← Todos los proyectos</button></div>
    <div class="card">
      <div class="cabecera-card">
        <div>
          <h3>${esc(proyecto.nombre)} ${badgeEstado(proyecto.estadoGeneral)}</h3>
          <div class="muted">${esc(proyecto.zonaFrente || "Sin zona/frente")} · creado ${formatearFechaHora(proyecto.creadoEnMs)}
            ${proyecto.finalizadoEnMs ? ` · finalizado ${formatearFechaHora(proyecto.finalizadoEnMs)}` : ""}</div>
          ${proyecto.estadoGeneral === "pausado" ? `<div class="aviso">Pausado: ${esc(proyecto.motivoPausa)}</div>` : ""}
        </div>
        <div class="acciones-fila">
          <button class="btn btn-sm" id="btnEditarProyecto">Editar datos</button>
          ${proyecto.estadoGeneral === "en_curso" ? '<button class="btn btn-sm" id="btnPausarProyecto">Pausar proyecto</button>' : ""}
          ${proyecto.estadoGeneral === "pausado" ? '<button class="btn btn-sm btn-primario" id="btnReanudarProyecto">Reanudar proyecto</button>' : ""}
        </div>
      </div>
      ${progresoHtml(proyecto.etapas)}
      <div id="detalleMensaje" class="mensaje oculto" style="margin-top:10px"></div>
    </div>

    <div class="card">
      <div class="tabla-scroll"><table>
        <thead><tr><th>#</th><th>Etapa</th><th>Fase</th><th>Responsables</th><th>Estado</th><th>Inicio → fin</th><th>Horas</th><th>Entregable</th><th></th></tr></thead>
        <tbody>${proyecto.etapas.map((e) => {
          const d = duracionEtapa(eventos[`${proyecto.id}:${e.indice}`] ?? [], ahora);
          const acciones = accionesDisponibles(e, proyecto, opciones);
          return `
            <tr data-indice="${e.indice}" ${e.indice === proyecto.etapaActualIndice && proyecto.estadoGeneral !== "finalizado" ? 'style="outline:1px solid var(--accent);outline-offset:-1px"' : ""}>
              <td>${e.indice}</td>
              <td>${esc(e.nombre)}${e.rol === "auditor" ? `<div class="muted">revisión de ${e.revisaIndices.join(", ")}</div>` : ""}</td>
              <td>${esc(e.fase)}</td>
              <td>${responsablesHtml(e, nombreDe)}</td>
              <td>${badgeEstado(e.estado, e.estado === "descartada" ? "no aplica" : undefined)}${e.motivoPausaActual ? `<div class="muted">${esc(e.motivoPausaActual)}</div>` : ""}</td>
              <td class="muted">${e.fechaInicioMs ? formatearFechaHora(e.fechaInicioMs) : "—"}<br>${e.fechaFinMs ? formatearFechaHora(e.fechaFinMs) : ""}</td>
              <td>${d.inicioMs ? formatearHoras(d.activoMs / MS_H) : "—"}${d.pausadoMs > 0 ? `<div class="muted">+${formatearHoras(d.pausadoMs / MS_H)} pausa</div>` : ""}</td>
              <td>${entregableHtml(e.ubicacionEntregable)}${e.comentarios ? `<div class="muted" title="${esc(e.comentarios)}">💬 comentario</div>` : ""}</td>
              <td style="width:1%"><div class="acciones-fila" style="flex-wrap:nowrap">${botonesAccionesHtml(acciones)}</div></td>
            </tr>`;
        }).join("")}</tbody>
      </table></div>
    </div>

    <div class="card">
      <details>
        <summary>Bitácora del proyecto</summary>
        <div id="bitacora"></div>
      </details>
    </div>
  `;

  contenedor.querySelector("#bitacora").innerHTML = bitacoraHtml(proyecto, eventos, nombreDe);
  const mensaje = contenedor.querySelector("#detalleMensaje");

  contenedor.querySelector("#btnVolver").addEventListener("click", () => {
    proyectoAbiertoId = null;
    ctx.recargar();
  });

  const conManejo = (fn) => async (ev) => {
    ocultarMensaje(mensaje);
    try {
      if (await fn(ev)) await ctx.recargar();
    } catch (err) {
      mostrarMensaje(mensaje, textoError(err), "error");
      mensaje.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  contenedor.querySelector("#btnEditarProyecto").addEventListener("click", conManejo(async () => {
    const r = await pedirDatos({
      titulo: "Editar proyecto",
      campos: [
        { nombre: "nombre", etiqueta: "Nombre", valor: proyecto.nombre, requerido: true },
        { nombre: "zona", etiqueta: "Zona / frente", valor: proyecto.zonaFrente ?? "" },
      ],
      textoAceptar: "Guardar",
    });
    if (!r) return false;
    await actualizarProyecto({ proyectoId: proyecto.id, nombre: r.nombre, zonaFrente: r.zona });
    return true;
  }));
  contenedor.querySelector("#btnPausarProyecto")?.addEventListener("click", conManejo(async () => {
    const r = await pedirDatos({
      titulo: "Pausar proyecto",
      descripcion: "Mientras esté pausado no se pueden iniciar etapas nuevas (las que ya están en curso siguen).",
      campos: [{ nombre: "motivo", etiqueta: "Motivo", requerido: true, placeholder: "esperando permisos, cliente…" }],
      textoAceptar: "Pausar",
    });
    if (!r) return false;
    await cambiarEstadoProyecto({ proyectoId: proyecto.id, estado: "pausado", motivo: r.motivo });
    return true;
  }));
  contenedor.querySelector("#btnReanudarProyecto")?.addEventListener("click", conManejo(async () => {
    await cambiarEstadoProyecto({ proyectoId: proyecto.id, estado: "en_curso" });
    return true;
  }));

  contenedor.querySelectorAll("tr[data-indice] button[data-accion]").forEach((btn) => {
    btn.addEventListener("click", conManejo(async (ev) => {
      const indice = Number(ev.target.closest("tr").dataset.indice);
      const etapa = proyecto.etapas.find((e) => e.indice === indice);
      return ejecutarAccion(ev.target.dataset.accion, etapa, proyecto, { colaboradores });
    }));
  });
}

const TEXTO_EVENTO = {
  responsables: "cambió responsables",
  iniciada: "inició",
  pausada: "pausó",
  reanudada: "reanudó",
  finalizada: "finalizó",
  descartada: "marcó como no aplica",
  entregable: "registró entregable",
  reabierta: "reabrió",
};

function bitacoraHtml(proyecto, eventos, nombreDe) {
  const filas = proyecto.etapas
    .flatMap((e) => (eventos[`${proyecto.id}:${e.indice}`] ?? []).map((ev) => ({ ...ev, etapa: e })))
    .sort((a, b) => b.timestampMs - a.timestampMs);
  if (filas.length === 0) return '<p class="muted">Sin movimientos todavía.</p>';
  return `<div class="tabla-scroll"><table>
    <thead><tr><th>Cuándo</th><th>Quién</th><th>Qué</th><th>Etapa</th><th>Detalle</th></tr></thead>
    <tbody>${filas.map((f) => {
      let detalle = f.motivo ?? "";
      if (f.tipo === "responsables" && f.detalle?.despues) detalle = f.detalle.despues.map(nombreDe).join(", ") || "(ninguno)";
      if ((f.tipo === "entregable" || f.tipo === "finalizada") && f.detalle?.ubicacion) detalle = f.detalle.ubicacion;
      return `<tr><td class="muted">${formatearFechaHora(f.timestampMs)}</td><td>${esc(nombreDe(f.actorId))}</td>
        <td>${esc(TEXTO_EVENTO[f.tipo] ?? f.tipo)}</td><td>${f.etapa.indice}. ${esc(f.etapa.nombre)}</td><td>${esc(detalle)}</td></tr>`;
    }).join("")}</tbody>
  </table></div>`;
}
