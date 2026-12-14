// Importar el export de Sytex y ver la bitácora. Solo coordinador.
// (Los tiempos por plantilla están en la pestaña Configuración.)
import {
  importarSytex, listarImportaciones, listarAsignaciones, obtenerFormularios, obtenerFormulariosDeTareas, listarAlertas,
} from "../../api.js";
import { esc, formatearFechaHora, mostrarMensaje, textoError, aMs, copiarTexto, avisar } from "../../util.js";
import { GRUPOS_ACTUALIZAR, codigosPorActualizar, listaParaSytex, resumenTrasImportar } from "../../domain/actualizar.js";
import { reporTarea } from "./contexto.js";

// Lo último que se copió para Sytex (para el resumen después de importar) y los grupos elegidos.
const CLAVE_COPIA = "ingdesk.porActualizar";
const CLAVE_GRUPOS = "ingdesk.porActualizar.grupos";
const leerJSON = (clave, defecto) => { try { return JSON.parse(localStorage.getItem(clave)) ?? defecto; } catch { return defecto; } };
const guardarJSON = (clave, valor) => { try { localStorage.setItem(clave, JSON.stringify(valor)); } catch { /* sin almacenamiento */ } };

const haceTexto = (ms) => {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  return h < 48 ? `hace ${h} h ${min % 60} min` : `hace ${Math.floor(h / 24)} días`;
};
import { parsearCSV } from "../../domain/sytexImport.js";
import { filasDesdeXlsx } from "../../xlsxCliente.js";

export async function render(contenedor, ctx, nav) {
  const importaciones = await listarImportaciones(8);

  const ultima = importaciones[0] ? aMs(importaciones[0].creado_en) : null;
  const horas = ultima ? (Date.now() - ultima) / 3600e3 : Infinity;
  contenedor.innerHTML = `
    <div class="card" id="porActualizar">
      <div class="cabecera-card">
        <h3>Por actualizar desde Sytex</h3>
        <span class="etiqueta-estado ${horas < 3 ? "ok" : horas < 8 ? "espera" : "alerta"}">Última importación: ${ultima ? haceTexto(ultima) : "nunca"}</span>
      </div>
      <p class="muted" style="margin-bottom:10px">Códigos cuyo estado pudo cambiar en Sytex: lo asignado y lo relacionado.
        Cópialos, pégalos en el filtro de código de Sytex (uno debajo del otro), exporta e impórtalo aquí abajo.</p>
      <div id="paGrupos" class="filtros-chips"><span class="muted">Calculando…</span></div>
      <div class="acciones-fila">
        <button class="btn btn-primario" id="btnCopiarSytex" disabled>Copiar códigos</button>
        <span class="muted" id="paUltimaCopia"></span>
      </div>
    </div>
    <div class="card">
      <h3 style="margin-bottom:6px">Importar export de Sytex</h3>
      <p class="muted" style="margin-bottom:10px">
        Sube el .xlsx de formularios en Enviado, Aprobado o Cancelado. Solo se guardan las plantillas que maneja el equipo (ver Configuración → Tiempos por plantilla); el resto se omite.
        Al importar se validan las tareas, se cierran las auditorías hechas por el auditor asignado y se generan las alertas.
      </p>
      <div id="importMensaje" class="mensaje oculto"></div>
      <div class="acciones-fila">
        <input type="file" id="archivoImportar" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
        <button class="btn btn-primario" id="btnImportar">Importar</button>
      </div>
      <details style="margin-top:12px"><summary>Últimas importaciones</summary>
        <table><thead><tr><th>Cuándo</th><th>Quién</th><th>Filas</th><th>Nuevas</th><th>Actualizadas</th><th>Sin cambios</th><th>Omitidas</th></tr></thead>
        <tbody>${importaciones.map((i) => `<tr>
          <td>${formatearFechaHora(aMs(i.creado_en))}</td><td>${esc(ctx.nombre(i.ejecutado_por))}</td>
          <td>${i.total_filas}</td><td>${i.nuevos}</td><td>${i.actualizados}</td><td>${i.sin_cambios}</td><td>${i.omitidas ?? 0}</td>
        </tr>`).join("") || '<tr><td colspan="7" class="muted">Todavía no hay importaciones.</td></tr>'}</tbody></table>
      </details>
    </div>`;


  const $ = (s) => contenedor.querySelector(s);

  // --- Por actualizar desde Sytex ---
  let grupos = null;
  let estados = new Map(); // código → formulario (para guardar el estado al copiar)
  const elegidos = new Set(leerJSON(CLAVE_GRUPOS, GRUPOS_ACTUALIZAR.map((g) => g.clave)));
  const pintarPorActualizar = () => {
    if (!grupos) return;
    $("#paGrupos").innerHTML = GRUPOS_ACTUALIZAR.map((g) => `<button class="filtro-chip ${elegidos.has(g.clave) ? "activo" : ""}" data-grupo="${g.clave}" title="${esc(g.ayuda)}">
      ${elegidos.has(g.clave) ? "✔ " : ""}${esc(g.texto)}<span class="n">${grupos[g.clave].length}</span></button>`).join("");
    const n = listaParaSytex(grupos, [...elegidos]).length;
    $("#btnCopiarSytex").disabled = n === 0;
    $("#btnCopiarSytex").textContent = n ? `Copiar ${n} código(s)` : "Nada por actualizar";
    const copia = leerJSON(CLAVE_COPIA, null);
    $("#paUltimaCopia").textContent = copia?.enMs ? `Última copia: ${Object.keys(copia.estados ?? {}).length} código(s), ${haceTexto(copia.enMs)}${copia.revisadoEnMs > copia.enMs ? " · ya importada" : " · pendiente de importar"}.` : "";
  };
  (async () => {
    const [asignaciones, alertas] = await Promise.all([listarAsignaciones({ soloVivas: true }), listarAlertas().catch(() => [])]);
    const forms = await obtenerFormularios(asignaciones.map((a) => a.codigo));
    const formularios = new Map(forms.map((f) => [f.codigo, f]));
    const deTareas = await obtenerFormulariosDeTareas(forms.map((f) => f.tarea));
    grupos = codigosPorActualizar({ asignaciones, formularios, rePorTarea: reporTarea(deTareas, ctx), alertas });
    estados = new Map([...forms, ...deTareas].map((f) => [f.codigo, f]));
    pintarPorActualizar();
  })().catch((err) => { $("#paGrupos").innerHTML = `<span class="aviso">${esc(textoError(err))}</span>`; });

  $("#paGrupos").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-grupo]");
    if (!b) return;
    if (elegidos.has(b.dataset.grupo)) elegidos.delete(b.dataset.grupo); else elegidos.add(b.dataset.grupo);
    guardarJSON(CLAVE_GRUPOS, [...elegidos]);
    pintarPorActualizar();
  });
  $("#btnCopiarSytex").addEventListener("click", async () => {
    const lista = listaParaSytex(grupos, [...elegidos]);
    if (!lista.length) return;
    // Uno debajo del otro, sin separadores: así lo acepta el filtro de código de Sytex.
    await copiarTexto(lista.join("\n"));
    guardarJSON(CLAVE_COPIA, { enMs: Date.now(), estados: Object.fromEntries(lista.map((c) => [c, estados.get(c)?.estadoSytex ?? "Enviado"])) });
    avisar(`${lista.length} código(s) copiados: pégalos en el filtro de código de Sytex.`, "ok");
    pintarPorActualizar();
  });

  $("#btnImportar").addEventListener("click", async (ev) => {
    const mensaje = $("#importMensaje");
    const archivo = $("#archivoImportar").files[0];
    if (!archivo) return mostrarMensaje(mensaje, "Selecciona un archivo primero.", "error");
    ev.target.disabled = true;
    mostrarMensaje(mensaje, "Importando… puede tardar un poco con archivos grandes.", "ok");
    try {
      const filas = archivo.name.toLowerCase().endsWith(".xlsx") ? await filasDesdeXlsx(archivo) : parsearCSV(await archivo.text());
      const r = await importarSytex(filas);
      const partes = [`Listo: ${r.nuevos} nuevos, ${r.actualizados} actualizados, ${r.sinCambios} sin cambios.`];
      // ¿Qué pasó con los códigos que se copiaron para actualizar?
      const copia = leerJSON(CLAVE_COPIA, null);
      if (copia?.estados && Date.now() - copia.enMs < 3 * 24 * 3600e3) {
        const ahora = new Map((await obtenerFormularios(Object.keys(copia.estados))).map((f) => [f.codigo, f]));
        const res = resumenTrasImportar(copia.estados, ahora);
        partes.push(`De los ${res.total} código(s) que copiaste para actualizar: ${res.cambiaron} cambiaron de estado y ${res.siguenEnviado} siguen en Enviado${res.sinDato ? `; ${res.sinDato} aún no están en el tablero` : ""}.`);
        guardarJSON(CLAVE_COPIA, { ...copia, revisadoEnMs: Date.now() });
      }
      if (r.omitidas) partes.push(`${r.omitidas} fila(s) omitidas por ser de plantillas que no manejamos.`);
      if (r.estadosIgnorados) partes.push(`${r.estadosIgnorados} fila(s) en otros estados (no Enviado/Aprobado/Cancelado) no se importaron.`);
      if (r.duplicados) partes.push(`${r.duplicados} código(s) repetido(s) en el archivo se tomaron una sola vez.`);
      await render(contenedor, ctx, nav);
      mostrarMensaje(contenedor.querySelector("#importMensaje"), partes.join(" "), "ok");
      nav?.refrescarContador?.();
    } catch (err) {
      mostrarMensaje(mensaje, textoError(err), "error");
      ev.target.disabled = false;
    }
  });
}
