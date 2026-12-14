// Seguimiento: cada formulario asignado (cola viva), con reasignación y
// devolución por lote. El coordinador ve todo; el apoyo, sus paquetes.
import {
  listarPausas,
  listarAsignaciones, obtenerFormularios, obtenerFormulariosDeTareas, listarPaquetes,
  reasignarAsignaciones, devolverAsignaciones, suscribirseAAsignaciones,
} from "../../api.js";
import {
  esc, formatearFechaHora, formatearMinutos, textoError, avisar, pedirDatos, haceDiasISO, copiarTexto,
} from "../../util.js";
import { estaViva, estadoValidacion } from "../../domain/auditoria.js";
import { textoMotivos } from "../../domain/pausas.js";
import { prepararReloj, tiempoDe } from "../../reloj.js";
import { plantillaCorta, reporTarea, etiquetaEstado, badgeSytex, opcionesPlantillas } from "./contexto.js";
import { crearSelectorMultiple } from "../../selectorMultiple.js";
import { mejorarTabla } from "../../tablas.js";

const filtros = { auditores: [], plantillas: [], tipo: "", periodo: "vivas", texto: "", soloAtrasadas: false };
let desuscribir = null;

export async function render(contenedor, ctx, nav) {
  contenedor.innerHTML = `
    <div class="card">
      <div class="cabecera-card">
        <div class="acciones-fila">
          <span id="fAuditor"></span>
          <span id="fPlantillaS"></span>
          <select id="fTipo">
            <option value="">Auditorías y revisiones</option>
            <option value="auditoria">Solo auditorías</option>
            <option value="revision">Solo revisiones de auditoría</option>
          </select>
          <select id="fPeriodo">
            <option value="vivas">Pendientes</option>
            <option value="hoy">Asignadas hoy (todas)</option>
            <option value="7d">Últimos 7 días (todas)</option>
            <option value="30d">Últimos 30 días (todas)</option>
          </select>
          <input id="fTexto" type="text" placeholder="Código o tarea" style="width:160px">
          <label class="muted" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="fAtrasadas"> Solo atrasadas</label>
        </div>
        <div class="acciones-fila">
          <button class="btn btn-sm" id="btnCopiarVisibles" title="Códigos de lo que ves (con su RE en Enviado), uno debajo del otro, para el filtro de código de Sytex">Copiar códigos de lo visible</button>
          <button class="btn btn-sm" id="btnRefrescar">Actualizar</button>
        </div>
      </div>
      <div class="muted" id="resumen" style="margin-bottom:8px"></div>
      <div class="tabla-alta">
        <table>
          <thead><tr>
            <th style="width:28px"><input type="checkbox" id="selTodos"></th>
            <th>Código / tarea</th><th>Plantilla</th><th data-oculta>Proyecto</th><th>Auditor</th><th>Asignado</th><th>Sytex</th><th>Estado</th><th data-sin-orden>Detalle</th>
          </tr></thead>
          <tbody id="filas"><tr><td colspan="9" class="muted">Cargando…</td></tr></tbody>
        </table>
      </div>
      <div class="barra-accion oculto" id="barra">
        <div><strong id="nSel">0</strong> seleccionados</div>
        <div class="acciones-fila">
          <button class="btn btn-primario" id="btnReasignar">Reasignar…</button>
          <button class="btn btn-peligro" id="btnDevolver">Devolver a la bandeja…</button>
        </div>
      </div>
    </div>`;

  const $ = (s) => contenedor.querySelector(s);
  $("#fAuditor").replaceWith(crearSelectorMultiple({
    etiqueta: "Auditor", seleccion: filtros.auditores,
    opciones: ctx.auditores.map((a) => ({ valor: a.uid, texto: a.nombre })),
    alCambiar: (v) => { filtros.auditores = v; pintar(); },
  }));
  $("#fPlantillaS").replaceWith(crearSelectorMultiple({
    etiqueta: "Plantilla", textoTodos: "Todas", seleccion: filtros.plantillas, opciones: opcionesPlantillas(ctx.plantillas, { soloPrincipales: true }),
    alCambiar: (v) => { filtros.plantillas = v; pintar(); },
  }));
  $("#fTipo").value = filtros.tipo;
  $("#fPeriodo").value = filtros.periodo;
  $("#fTexto").value = filtros.texto;
  $("#fAtrasadas").checked = filtros.soloAtrasadas;

  const seleccion = new Set();
  let filas = [];

  const cargar = async () => {
    const periodo = filtros.periodo;
    const dias = { hoy: 0, "7d": 7, "30d": 30 }[periodo];
    const asignaciones = await listarAsignaciones(periodo === "vivas"
      ? { soloVivas: true }
      : { cerradasDesdeISO: `${haceDiasISO(dias)}T00:00:00` });
    const formularios = await obtenerFormularios(asignaciones.map((a) => a.codigo));
    const porCodigo = new Map(formularios.map((f) => [f.codigo, f]));
    const deTareas = await obtenerFormulariosDeTareas(formularios.map((f) => f.tarea));
    const re = reporTarea(deTareas, ctx);
    const paquetes = new Map((await listarPaquetes(asignaciones.map((a) => a.paqueteId))).map((p) => [p.id, p]));
    const desde = Math.min(Date.now(), ...asignaciones.map((a) => a.asignadoEnMs));
    const [pausas, datosReloj] = await Promise.all([
      listarPausas({ desdeISO: new Date(desde - 24 * 3600e3).toISOString() }).catch(() => []),
      prepararReloj({ desdeMs: desde - 24 * 3600e3 }),
    ]);
    const ahora = Date.now();
    filas = asignaciones.map((a) => {
      const f = porCodigo.get(a.codigo);
      // El RE solo cuenta para el formulario principal; la corrección se valida sola.
      const reF = f?.tarea && ctx.tipoPlantilla(f.plantilla) === "principal" ? re.get(f.tarea) : null;
      return {
        a, f, re: reF, paquete: paquetes.get(a.paqueteId),
        // Tiempo neto: descuenta pausas, espera de ayuda, fuera de horario, almuerzo, ausencias y revisiones.
        tiempo: tiempoDe(datosReloj, ctx.colaborador(a.auditorId), a, a.tipo === "auditoria" ? ctx.sla(f?.plantilla) : null,
          estaViva(a.estado) ? ahora : (a.cerradoEnMs ?? ahora), pausas.filter((p) => p.colaboradorId === a.auditorId)),
        validacion: estadoValidacion(a, f, reF, ctx.colaborador(a.auditorId)),
      };
    });
    seleccion.clear();
    $("#btnRefrescar").textContent = "Actualizar";
    pintar();
  };

  const visibles = () => filas.filter(({ a, f, tiempo }) =>
    (filtros.auditores.length === 0 || filtros.auditores.includes(a.auditorId))
    && (filtros.plantillas.length === 0 || filtros.plantillas.includes(f?.plantilla))
    && (!filtros.tipo || a.tipo === filtros.tipo)
    && (!filtros.soloAtrasadas || (estaViva(a.estado) && tiempo.atrasada))
    && (!filtros.texto || [a.codigo, f?.tarea].some((v) => (v || "").toLowerCase().includes(filtros.texto.toLowerCase()))));

  const detalle = ({ a, re, paquete }) => {
    const partes = [];
    if (a.tipo === "revision") partes.push(`<span class="chip">Revisión (estaba ${esc(a.estadoAlAsignar)})</span>`);
    if (re) partes.push(`<span class="chip" title="Comprobación eléctrica">RE ${esc(re.codigo)}: ${esc(re.estadoSytex)}</span>`);
    if (a.comentario) partes.push(`<div class="muted">Auditor: ${esc(a.comentario)}</div>`);
    if (a.respuestaCoordinador) partes.push(`<div class="muted">Coordinación: ${esc(a.respuestaCoordinador)}</div>`);
    if (a.cerradoPorCorreo && a.estado === "cerrada_por_otro") partes.push(`<div class="muted">Cerró: ${esc(a.cerradoPorCorreo)}</div>`);
    if (a.motivo) partes.push(`<div class="muted">Motivo: ${esc(a.motivo)}</div>`);
    if (paquete?.nota) partes.push(`<div class="muted">Nota: ${esc(paquete.nota)}</div>`);
    if (paquete && paquete.creadoPor !== ctx.yo.uid) partes.push(`<div class="muted">Asignó: ${esc(ctx.nombre(paquete.creadoPor))}</div>`);
    return partes.join("");
  };

  const pintar = () => {
    const lista = visibles();
    const vivas = lista.filter((x) => estaViva(x.a.estado));
    const atrasadas = vivas.filter((x) => x.tiempo.atrasada).length;
    $("#resumen").textContent = `${lista.length} formulario(s) · ${vivas.length} pendiente(s)${atrasadas ? ` · ${atrasadas} atrasado(s)` : ""}`;
    $("#filas").innerHTML = lista.map((x) => {
      const { a, f, tiempo, validacion } = x;
      const viva = estaViva(a.estado);
      const sel = seleccion.has(a.id);
      const estadoHtml = a.estado === "pendiente"
        ? `<span class="etiqueta-estado ${validacion.clave === "otro_correo" ? "alerta" : "espera"}">${esc(validacion.texto)}</span>`
        : etiquetaEstado(a.estado);
      return `<tr data-id="${esc(a.id)}" class="${sel ? "fila-sel" : ""} ${viva && tiempo.atrasada ? "fila-atrasada" : ""}">
        <td>${viva ? `<input type="checkbox" ${sel ? "checked" : ""}>` : ""}</td>
        <td><span class="codigo">${esc(a.codigo)}</span><div class="muted codigo">${esc(f?.tarea ?? "")}</div></td>
        <td>${esc(plantillaCorta(f?.plantilla))}${ctx.tipoPlantilla(f?.plantilla) === "correccion" ? ' <span class="chip">corrección</span>' : ""}</td>
        <td class="muted">${esc(f?.proyecto ?? "")}</td>
        <td>${esc(ctx.nombre(a.auditorId))}</td>
        <td data-orden="${a.asignadoEnMs ?? ""}">${formatearFechaHora(a.asignadoEnMs)}
          <div class="${viva && tiempo.atrasada ? "etiqueta-estado alerta" : "muted"}" title="${esc(textoMotivos(tiempo) || "Tiempo efectivo")}">${formatearMinutos(tiempo.minutos)}${tiempo.sla ? ` / ${tiempo.sla} min` : ""}${tiempo.pausados ? " ⏸" : ""}</div></td>
        <td>${badgeSytex(f?.estadoSytex)}</td>
        <td>${estadoHtml}</td>
        <td>${detalle(x)}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="9" class="muted">No hay formularios en este filtro.</td></tr>`;
    const seleccionables = lista.filter((x) => estaViva(x.a.estado));
    $("#selTodos").checked = seleccionables.length > 0 && seleccionables.every((x) => seleccion.has(x.a.id));
    $("#nSel").textContent = seleccion.size;
    $("#barra").classList.toggle("oculto", seleccion.size === 0);
  };

  // --- Eventos ---
  const alCambiarFiltro = (clave, el, evento = "change") => el.addEventListener(evento, async () => {
    const antes = filtros.periodo;
    filtros[clave] = el.type === "checkbox" ? el.checked : el.value;
    if (clave === "periodo" && antes !== filtros.periodo) await cargar(); else pintar();
  });
  alCambiarFiltro("tipo", $("#fTipo"));
  alCambiarFiltro("periodo", $("#fPeriodo"));
  alCambiarFiltro("texto", $("#fTexto"), "input");
  alCambiarFiltro("soloAtrasadas", $("#fAtrasadas"));
  $("#btnRefrescar").addEventListener("click", cargar);
  $("#btnCopiarVisibles").addEventListener("click", async () => {
    const codigos = [...new Set(visibles().flatMap(({ a, re }) =>
      [a.codigo, a.tipo === "auditoria" && estaViva(a.estado) && re?.estadoSytex === "Enviado" ? re.codigo : null]).filter(Boolean))];
    if (!codigos.length) return avisar("No hay códigos en la vista.", "ok");
    await copiarTexto(codigos.join("\n"));
    avisar(`${codigos.length} código(s) copiados: pégalos en el filtro de código de Sytex.`, "ok");
  });

  $("#filas").addEventListener("change", (ev) => {
    const tr = ev.target.closest("tr[data-id]");
    if (!tr || ev.target.type !== "checkbox") return;
    if (ev.target.checked) seleccion.add(tr.dataset.id); else seleccion.delete(tr.dataset.id);
    pintar();
  });
  $("#selTodos").addEventListener("change", (ev) => {
    visibles().filter((x) => estaViva(x.a.estado)).forEach((x) => (ev.target.checked ? seleccion.add(x.a.id) : seleccion.delete(x.a.id)));
    pintar();
  });

  $("#btnReasignar").addEventListener("click", async () => {
    const elegidas = filas.filter((x) => seleccion.has(x.a.id));
    const tipos = new Set(elegidas.map((x) => x.a.tipo));
    if (tipos.size > 1) return avisar("Reasigna auditorías y revisiones por separado.");
    const actuales = new Set(elegidas.map((x) => x.a.auditorId));
    const opciones = ctx.auditores.filter((a) => !(actuales.size === 1 && actuales.has(a.uid)))
      .map((a) => ({ valor: a.uid, texto: a.nombre }));
    const r = await pedirDatos({
      titulo: `Reasignar ${elegidas.length} formulario(s)`,
      descripcion: "El tiempo de revisión vuelve a contar desde cero para la nueva persona. Lo que llevaba la anterior queda en su historial.",
      campos: [
        { nombre: "auditor", etiqueta: "Nuevo auditor", tipo: "select", opciones, requerido: true },
        { nombre: "motivo", etiqueta: "Motivo", placeholder: "sin conexión, carga alta…" },
      ],
      textoAceptar: "Reasignar",
    });
    if (!r) return;
    try {
      await reasignarAsignaciones({ ids: elegidas.map((x) => x.a.id), nuevoAuditorId: r.auditor, motivo: r.motivo || null });
      avisar(`${elegidas.length} formulario(s) reasignado(s) a ${ctx.nombre(r.auditor)}.`, "ok");
      await cargar();
      nav?.refrescarContador?.();
    } catch (err) {
      avisar(textoError(err));
    }
  });

  $("#btnDevolver").addEventListener("click", async () => {
    const elegidas = filas.filter((x) => seleccion.has(x.a.id));
    const r = await pedirDatos({
      titulo: `Devolver ${elegidas.length} formulario(s) a la bandeja`,
      descripcion: "Quedan sin asignar para que se repartan de nuevo.",
      campos: [{ nombre: "motivo", etiqueta: "Motivo" }],
      textoAceptar: "Devolver",
      peligro: true,
    });
    if (!r) return;
    try {
      await devolverAsignaciones({ ids: elegidas.map((x) => x.a.id), motivo: r.motivo || null });
      avisar(`${elegidas.length} formulario(s) devuelto(s) a la bandeja.`, "ok");
      await cargar();
      nav?.refrescarContador?.();
    } catch (err) {
      avisar(textoError(err));
    }
  });

  // Se actualiza solo cuando cambian las asignaciones (p. ej. un auditor marca "no auditable").
  desuscribir?.();
  desuscribir = suscribirseAAsignaciones("seguimiento", () => {
    if (!contenedor.isConnected) { desuscribir?.(); desuscribir = null; return; }
    // Si la persona está seleccionando, no se le borra la selección: solo se avisa.
    if (seleccion.size > 0) {
      $("#btnRefrescar").textContent = "Hay cambios: actualizar";
      return;
    }
    cargar().catch(() => {});
    nav?.refrescarContador?.();
  });

  mejorarTabla($("#filas").closest("table"), { id: "seguimiento" });
  await cargar();
}
