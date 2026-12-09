// Importar el export de Sytex y ver la bitácora. Solo coordinador.
// (Los tiempos por plantilla están en la pestaña Configuración.)
import { importarSytex, listarImportaciones } from "../../api.js";
import { esc, formatearFechaHora, mostrarMensaje, textoError, aMs } from "../../util.js";
import { parsearCSV } from "../../domain/sytexImport.js";
import { filasDesdeXlsx } from "../../xlsxCliente.js";

export async function render(contenedor, ctx, nav) {
  const importaciones = await listarImportaciones(8);

  contenedor.innerHTML = `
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
