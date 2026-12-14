// Formularios: lista general (lo importado de Sytex) con búsqueda y filtros.
// Desde aquí se asigna una "revisión de auditoría" de formularios ya cerrados.
import { buscarFormularios, listarAsignacionesDeCodigos, asignarFormularios } from "../../api.js";
import { esc, formatearFechaHora, textoError, avisar, pedirDatos, haceDiasISO, hoyISO } from "../../util.js";
import { estaViva } from "../../domain/auditoria.js";
import { plantillaCorta, badgeSytex, etiquetaEstado, opcionesPlantillas } from "./contexto.js";
import { crearSelectorMultiple } from "../../selectorMultiple.js";
import { mejorarTabla } from "../../tablas.js";

const filtros = { texto: "", estados: [], plantillas: [], desde: "", hasta: "" };
// Cuántos formularios traer (los más recientes primero); se recuerda en este navegador.
const OPCIONES_LIMITE = [100, 300, 1000, 3000];
let limite = (() => { try { return Number(localStorage.getItem("ingdesk.formularios.mostrar")) || 300; } catch { return 300; } })();

export async function render(contenedor, ctx) {
  if (!filtros.desde) filtros.desde = haceDiasISO(14);
  if (!filtros.hasta) filtros.hasta = hoyISO();

  contenedor.innerHTML = `
    <div class="card">
      <div class="cabecera-card">
        <div class="acciones-fila">
          <input id="fTexto" type="text" placeholder="Código o tarea (FO-…, TA-…)" style="min-width:200px">
          <span id="fEstado"></span>
          <span id="fPlantilla"></span>
          <label class="muted">Enviado del <input id="fDesde" type="date"></label>
          <label class="muted">al <input id="fHasta" type="date"></label>
          <label class="muted">Mostrar <select id="fLimite">${OPCIONES_LIMITE.map((n) => `<option value="${n}" ${n === limite ? "selected" : ""}>${n}</option>`).join("")}</select></label>
          <button class="btn btn-sm" id="btnBuscar">Buscar</button>
        </div>
      </div>
      <p class="muted" id="resumen" style="margin-bottom:8px"></p>
      <div class="tabla-alta">
        <table>
          <thead><tr>
            <th style="width:28px"></th>
            <th>Código / tarea</th><th>Plantilla</th><th data-oculta>Proyecto</th><th>Estado</th><th>Enviado</th><th>Cierre</th><th>Cerrado por</th><th>Asignación</th>
          </tr></thead>
          <tbody id="filas"><tr><td colspan="9" class="muted">Cargando…</td></tr></tbody>
        </table>
      </div>
      <div class="barra-accion oculto" id="barra">
        <div><strong id="nSel">0</strong> seleccionados para revisión</div>
        <button class="btn btn-primario" id="btnRevision">Asignar revisión de auditoría…</button>
      </div>
    </div>`;

  const $ = (s) => contenedor.querySelector(s);
  $("#fTexto").value = filtros.texto;
  $("#fEstado").replaceWith(crearSelectorMultiple({
    etiqueta: "Estado", seleccion: filtros.estados,
    opciones: ["Enviado", "Aprobado", "Cancelado"].map((e) => ({ valor: e, texto: e })),
    alCambiar: (v) => { filtros.estados = v; buscar().catch((err) => avisar(textoError(err))); },
  }));
  $("#fPlantilla").replaceWith(crearSelectorMultiple({
    etiqueta: "Plantilla", textoTodos: "Todas", seleccion: filtros.plantillas, opciones: opcionesPlantillas(ctx.plantillas),
    alCambiar: (v) => { filtros.plantillas = v; buscar().catch((err) => avisar(textoError(err))); },
  }));
  $("#fDesde").value = filtros.desde;
  $("#fHasta").value = filtros.hasta;

  const seleccion = new Set();
  let filas = [];

  const buscar = async () => {
    Object.assign(filtros, {
      texto: $("#fTexto").value, desde: $("#fDesde").value, hasta: $("#fHasta").value,
    });
    $("#filas").innerHTML = '<tr><td colspan="9" class="muted">Buscando…</td></tr>';
    // Si se busca un código o tarea puntual, no se limita por fechas.
    const conTexto = filtros.texto.trim() !== "";
    const forms = await buscarFormularios({
      texto: filtros.texto, estado: filtros.estados, plantilla: filtros.plantillas,
      desdeISO: conTexto ? "" : filtros.desde, hastaISO: conTexto ? "" : filtros.hasta, limite,
    });
    const asignaciones = await listarAsignacionesDeCodigos(forms.map((f) => f.codigo));
    const porCodigo = new Map();
    for (const a of asignaciones) (porCodigo.get(a.codigo) ?? porCodigo.set(a.codigo, []).get(a.codigo)).push(a);
    filas = forms.map((f) => {
      const historial = (porCodigo.get(f.codigo) ?? []).sort((x, y) => x.asignadoEnMs - y.asignadoEnMs);
      const auditoria = historial.filter((a) => a.tipo === "auditoria").at(-1) ?? null;
      const revisionViva = historial.find((a) => a.tipo === "revision" && estaViva(a.estado)) ?? null;
      const ultimaRevision = historial.filter((a) => a.tipo === "revision").at(-1) ?? null;
      const tipo = ctx.tipoPlantilla(f.plantilla);
      const revisable = tipo === "principal" && (f.estadoSytex === "Aprobado" || f.estadoSytex === "Cancelado") && !revisionViva;
      return { f, auditoria, revisionViva, ultimaRevision, revisable, tipo };
    });
    seleccion.clear();
    pintar(forms.length);
  };

  const pintar = (total = filas.length) => {
    $("#resumen").textContent = `${total} formulario(s)${total >= limite ? ` — se muestran los ${limite} más recientes; sube «Mostrar» o afina la búsqueda para ver otros` : ""}.`;
    $("#filas").innerHTML = filas.map(({ f, auditoria, revisionViva, ultimaRevision, revisable, tipo }) => {
      const cierre = f.estadoSytex === "Aprobado" ? f.aprobadoEl : f.estadoSytex === "Cancelado" ? f.canceladoEl : null;
      const sel = seleccion.has(f.codigo);
      let asig = '<span class="muted">—</span>';
      if (revisionViva) asig = `<span class="chip">Revisión: ${esc(ctx.nombre(revisionViva.auditorId))}</span> ${etiquetaEstado(revisionViva.estado)}`;
      else if (auditoria) asig = `${esc(ctx.nombre(auditoria.auditorId))} ${etiquetaEstado(auditoria.estado)}`;
      if (!revisionViva && ultimaRevision) asig += `<div class="muted">Última revisión: ${ultimaRevision.resultadoRevision === "cambia" ? "cambió" : ultimaRevision.resultadoRevision === "mantiene" ? "se mantuvo" : ultimaRevision.estado}</div>`;
      return `<tr data-codigo="${esc(f.codigo)}" class="${sel ? "fila-sel" : ""}">
        <td>${revisable ? `<input type="checkbox" ${sel ? "checked" : ""} title="Seleccionar para revisión de auditoría">` : ""}</td>
        <td><span class="codigo">${esc(f.codigo)}</span><div class="muted codigo">${esc(f.tarea ?? "")}</div></td>
        <td>${esc(plantillaCorta(f.plantilla))}${tipo && tipo !== "principal" ? ` <span class="chip">${tipo === "re" ? "RE" : "corrección"}</span>` : ""}</td>
        <td class="muted">${esc(f.proyecto ?? "")}</td>
        <td>${badgeSytex(f.estadoSytex)}</td>
        <td data-orden="${f.enviadoEl ?? ""}">${formatearFechaHora(f.enviadoEl)}</td>
        <td data-orden="${cierre ?? ""}">${cierre ? formatearFechaHora(cierre) : "—"}</td>
        <td class="muted">${esc(f.revisadoPor || f.aprobadoPor || "—")}</td>
        <td>${asig}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="9" class="muted">No hay formularios con estos filtros.</td></tr>`;
    $("#nSel").textContent = seleccion.size;
    $("#barra").classList.toggle("oculto", seleccion.size === 0);
  };

  $("#btnBuscar").addEventListener("click", () => buscar().catch((err) => avisar(textoError(err))));
  $("#fTexto").addEventListener("keydown", (ev) => { if (ev.key === "Enter") $("#btnBuscar").click(); });

  $("#filas").addEventListener("change", (ev) => {
    const tr = ev.target.closest("tr[data-codigo]");
    if (!tr || ev.target.type !== "checkbox") return;
    if (ev.target.checked) seleccion.add(tr.dataset.codigo); else seleccion.delete(tr.dataset.codigo);
    tr.classList.toggle("fila-sel", ev.target.checked);
    $("#nSel").textContent = seleccion.size;
    $("#barra").classList.toggle("oculto", seleccion.size === 0);
  });

  $("#btnRevision").addEventListener("click", async () => {
    const elegidas = filas.filter((x) => seleccion.has(x.f.codigo));
    // Por lo regular la revisa quien la auditó: se propone esa persona si es una sola.
    const quienes = new Set(elegidas.map((x) => x.auditoria?.auditorId).filter(Boolean));
    const sugerido = quienes.size === 1 ? [...quienes][0] : "";
    const r = await pedirDatos({
      titulo: `Revisión de auditoría — ${elegidas.length} formulario(s)`,
      descripcion: "El auditor la verá primero en su cola. Mientras la revisa, su reloj normal se detiene; al terminar indica si el resultado se mantiene o cambia.",
      campos: [
        {
          nombre: "auditor", etiqueta: "Auditor", tipo: "select", requerido: true, valor: sugerido,
          opciones: ctx.auditores.map((a) => ({ valor: a.uid, texto: `${a.nombre}${quienes.has(a.uid) ? " (lo auditó)" : ""}` })),
        },
        { nombre: "nota", etiqueta: "Qué hay que revisar", tipo: "textarea", requerido: true, placeholder: "Ej.: el cliente reporta que la instalación sí cumple; revisar fotos de la roseta." },
      ],
      textoAceptar: "Asignar revisión",
    });
    if (!r) return;
    try {
      await asignarFormularios({ reparto: [{ auditorId: r.auditor, codigos: elegidas.map((x) => x.f.codigo) }], tipo: "revision", nota: r.nota });
      avisar(`Revisión asignada a ${ctx.nombre(r.auditor)} (${elegidas.length}).`, "ok");
      await buscar();
    } catch (err) {
      avisar(textoError(err));
    }
  });

  $("#fLimite").addEventListener("change", (ev) => {
    limite = Number(ev.target.value);
    try { localStorage.setItem("ingdesk.formularios.mostrar", String(limite)); } catch { /* sin almacenamiento */ }
    buscar().catch((err) => avisar(textoError(err)));
  });
  mejorarTabla($("#filas").closest("table"), { id: "formularios" });
  await buscar();
}
