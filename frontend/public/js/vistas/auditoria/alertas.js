// Alertas y solicitudes para la coordinación, con filtro por tipo, búsqueda
// y acciones por lote: marcar varias alertas como resueltas o cerrar varias
// solicitudes de una vez.
//   * Alertas de formularios: tareas que rompen el flujo, cerrados por otra
//     persona, correcciones por crear o eliminar y "no auditable".
//   * Solicitudes del equipo: ayuda, novedad, bloqueo y ausencia.
import {
  listarAlertas, resolverAlerta, resolverAlertas, resolverNoAuditable, listarNovedades, suscribirseANovedades,
} from "../../api.js";
import * as solicitudes from "../novedades/panelCoordinacion.js";
import { esc, formatearFechaHora, textoError, avisar, pedirDatos, haceDiasISO, copiarTexto } from "../../util.js";
import { TIPOS_NOVEDAD } from "../../domain/novedades.js";

let desuscribir = null;
// Se conservan al cambiar de subpestaña.
const filtro = { tipos: new Set(), texto: "" };

export const TIPOS_ALERTA = {
  no_auditable: { titulo: "No auditable: por confirmar", corto: "No auditable", ayuda: "El auditor no pudo auditarlo. Confirma (sale de su meta) o respóndele con la solución." },
  estructura_tarea: { titulo: "Tareas que rompen el flujo", corto: "Flujo de tarea", ayuda: "Una tarea solo puede tener un formulario principal, a lo sumo su corrección y a lo sumo un RE. Revisar y escalar." },
  generar_correccion: { titulo: "Corrección por confirmar", corto: "Corrección pendiente", ayuda: "El formulario base está Cancelado y su corrección aún no aparece en Sytex. Sytex la crea sola: confirma que quedó creada e importa de nuevo. Se cierra sola cuando la corrección llega." },
  eliminar_correccion: { titulo: "Eliminar corrección", corto: "Eliminar corrección", ayuda: "El formulario base quedó Aprobado pero tiene una corrección: ya no aplica y debe eliminarse en Sytex." },
  cerrado_por_otro: { titulo: "Cerrados por otra persona", corto: "Cerrado por otro", ayuda: "Quien cerró en Sytex no es el auditor asignado: no se le cuenta a nadie hasta que se aclare." },
};
const PREFIJO_SOL = "sol:";

const coincideTexto = (texto, ...campos) => !texto || campos.some((c) => String(c ?? "").toLowerCase().includes(texto));

export async function render(contenedor, ctx, nav) {
  const desde = `${haceDiasISO(7)}T00:00:00`;
  let [todas, novedades] = await Promise.all([
    listarAlertas({ incluirResueltasDesdeISO: desde }),
    listarNovedades({ cerradasDesdeISO: desde }).catch(() => []),
  ]);
  const abiertas = todas.filter((a) => a.estado === "abierta");
  const resueltas = todas.filter((a) => a.estado === "resuelta");
  const seleccion = new Set(); // ids de alertas

  contenedor.innerHTML = `
    <div class="card" style="padding-bottom:6px">
      <div class="cabecera-card" style="margin-bottom:8px">
        <h3>Filtrar</h3>
        <input id="fTexto" type="search" placeholder="Código, tarea, persona o texto" style="min-width:240px">
      </div>
      <div class="filtros-chips" id="chips"></div>
    </div>
    <div id="solicitudes"></div>
    <div id="alertas"></div>
    <div class="barra-lote oculto" id="barraLote">
      <div><strong id="nSel">0</strong> alerta(s) seleccionada(s)</div>
      <div class="acciones-fila">
        <button class="btn btn-sm" id="loteCopiar">Copiar códigos</button>
        <button class="btn btn-sm" id="loteQuitar">Quitar selección</button>
        <button class="btn btn-sm btn-primario" id="loteResolver">Marcar resueltas…</button>
      </div>
    </div>
    <div id="resueltas"></div>`;

  const $ = (s) => contenedor.querySelector(s);
  $("#fTexto").value = filtro.texto;

  const verTipo = (clave) => filtro.tipos.size === 0 || filtro.tipos.has(clave);
  const texto = () => filtro.texto.trim().toLowerCase();
  const alertaVisible = (a) => verTipo(a.tipo) && coincideTexto(texto(), a.codigo, a.tarea, a.detalle);

  // --- Chips de filtro con conteos ---
  const pintarChips = () => {
    const vivas = novedades.filter((n) => n.estado !== "cerrada");
    const chip = (clave, etiqueta, n) => `<button class="filtro-chip ${filtro.tipos.has(clave) ? "activo" : ""}" data-tipo="${esc(clave)}">${etiqueta}<span class="n">${n}</span></button>`;
    $("#chips").innerHTML = [
      `<button class="filtro-chip ${filtro.tipos.size === 0 ? "activo" : ""}" data-tipo="">Todo<span class="n">${abiertas.length + vivas.length}</span></button>`,
      ...Object.entries(TIPOS_NOVEDAD).map(([k, t]) => chip(PREFIJO_SOL + k, `${t.icono} ${esc(t.texto)}`, vivas.filter((n) => n.tipo === k).length)),
      ...Object.entries(TIPOS_ALERTA).map(([k, t]) => chip(k, esc(t.corto), abiertas.filter((a) => a.tipo === k).length)),
    ].join("");
  };

  // --- Solicitudes del equipo (filtradas por los chips de solicitud) ---
  const tiposSolicitud = () => {
    const elegidos = [...filtro.tipos].filter((t) => t.startsWith(PREFIJO_SOL)).map((t) => t.slice(PREFIJO_SOL.length));
    if (filtro.tipos.size === 0) return null; // todas
    return new Set(elegidos); // vacío = el filtro solo tiene alertas: no se muestran solicitudes
  };
  const pintarSolicitudes = async (recargar = false) => {
    if (recargar) novedades = await listarNovedades({ cerradasDesdeISO: desde }).catch(() => novedades);
    pintarChips();
    const tipos = tiposSolicitud();
    if (tipos && tipos.size === 0) { $("#solicitudes").innerHTML = ""; return; }
    await solicitudes.render($("#solicitudes"), ctx, {
      irA: nav?.irA, novedades, tipos, texto: texto(),
      alCambiar: () => { nav?.refrescarContador?.(); pintarSolicitudes(true).catch(() => {}); },
    });
  };

  // --- Alertas de formularios ---
  const pintarAlertas = () => {
    const visibles = abiertas.filter(alertaVisible);
    // La selección solo conserva lo que sigue visible.
    for (const id of [...seleccion]) if (!visibles.some((a) => a.id === id)) seleccion.delete(id);
    const grupo = (tipo) => {
      const lista = visibles.filter((a) => a.tipo === tipo);
      if (lista.length === 0) return "";
      const masivo = tipo !== "no_auditable";
      const todasSel = masivo && lista.every((a) => seleccion.has(a.id));
      return `<div class="card" data-grupo="${esc(tipo)}">
        <div class="cabecera-card" style="margin-bottom:4px">
          <h3>${masivo ? `<input type="checkbox" data-sel-grupo ${todasSel ? "checked" : ""} title="Seleccionar todas las de este grupo" style="margin-right:8px">` : ""}${esc(TIPOS_ALERTA[tipo].titulo)} <span class="contador">${lista.length}</span></h3>
          ${lista.some((a) => a.codigo) ? `<button class="btn btn-sm" data-copiar="${esc(tipo)}">Copiar códigos</button>` : ""}
        </div>
        <p class="muted" style="margin-bottom:10px">${esc(TIPOS_ALERTA[tipo].ayuda)}${masivo ? "" : " Estas se atienden una por una."}</p>
        <div class="tabla-alta" data-alto-fijo style="max-height:420px"><table><tbody>${lista.map((a) => `
          <tr data-id="${esc(a.id)}" class="${seleccion.has(a.id) ? "fila-sel" : ""}">
            <td style="width:28px">${masivo ? `<input type="checkbox" data-sel ${seleccion.has(a.id) ? "checked" : ""}>` : ""}</td>
            <td style="width:150px"><span class="codigo">${esc(a.codigo ?? a.tarea ?? "")}</span>${a.codigo && a.tarea ? `<div class="muted codigo">${esc(a.tarea)}</div>` : ""}</td>
            <td>${esc(a.detalle)}<div class="muted">${formatearFechaHora(a.actualizadaEnMs ?? a.creadaEnMs)}</div></td>
            <td style="width:1%"><div class="acciones-fila" style="justify-content:flex-end;flex-wrap:nowrap">
              ${tipo === "no_auditable"
                ? `<button class="btn btn-sm" data-accion="responder">Responder con solución</button>
                   <button class="btn btn-sm btn-primario" data-accion="confirmar">Confirmar no auditable</button>`
                : '<button class="btn btn-sm" data-accion="resolver">Marcar resuelta</button>'}
            </div></td>
          </tr>`).join("")}</tbody></table></div>
      </div>`;
    };
    const algunTipoAlerta = filtro.tipos.size === 0 || Object.keys(TIPOS_ALERTA).some((k) => filtro.tipos.has(k));
    $("#alertas").innerHTML = !algunTipoAlerta ? "" : visibles.length === 0
      ? `<div class="card"><p class="muted">${abiertas.length ? "Ninguna alerta coincide con el filtro." : "No hay alertas de formularios abiertas."}</p></div>`
      : `<div class="acciones-fila" style="margin-bottom:8px;justify-content:flex-end">
          <button class="btn btn-sm" id="selVisibles">Seleccionar las ${visibles.filter((a) => a.tipo !== "no_auditable").length} visibles</button>
        </div>${Object.keys(TIPOS_ALERTA).map(grupo).join("")}`;
    pintarBarra();
  };

  const pintarBarra = () => {
    $("#nSel").textContent = seleccion.size;
    $("#barraLote").classList.toggle("oculto", seleccion.size === 0);
  };

  const pintarResueltas = () => {
    const lista = resueltas.filter(alertaVisible);
    $("#resueltas").innerHTML = lista.length ? `<div class="card"><details><summary>Resueltas en los últimos 7 días (${lista.length})</summary>
      <table><tbody>${lista.map((a) => `<tr>
        <td style="width:150px"><span class="codigo">${esc(a.codigo ?? a.tarea ?? "")}</span></td>
        <td>${esc(TIPOS_ALERTA[a.tipo]?.titulo ?? a.tipo)}<div class="muted">${esc(a.detalle)}</div></td>
        <td class="muted">${esc(a.resolucion ?? "")}<div>${a.resueltaPor ? esc(ctx.nombre(a.resueltaPor)) + " · " : ""}${formatearFechaHora(a.resueltaEnMs)}</div></td>
      </tr>`).join("")}</tbody></table></details></div>` : "";
  };

  const recargar = async () => {
    await render(contenedor, ctx, nav);
    nav?.refrescarContador?.();
  };

  // --- Eventos: filtros ---
  $("#chips").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-tipo]");
    if (!b) return;
    const t = b.dataset.tipo;
    if (!t) filtro.tipos.clear();
    else if (filtro.tipos.has(t)) filtro.tipos.delete(t);
    else filtro.tipos.add(t);
    pintarSolicitudes().catch(() => {});
    pintarAlertas();
    pintarResueltas();
  });
  let espera = null;
  $("#fTexto").addEventListener("input", (ev) => {
    filtro.texto = ev.target.value;
    clearTimeout(espera);
    espera = setTimeout(() => {
      pintarSolicitudes().catch(() => {});
      pintarAlertas();
      pintarResueltas();
    }, 150);
  });

  // --- Eventos: selección de alertas ---
  $("#alertas").addEventListener("change", (ev) => {
    if (ev.target.matches("[data-sel]")) {
      const tr = ev.target.closest("tr[data-id]");
      if (ev.target.checked) seleccion.add(tr.dataset.id); else seleccion.delete(tr.dataset.id);
      tr.classList.toggle("fila-sel", ev.target.checked);
      const card = tr.closest("[data-grupo]");
      card.querySelector("[data-sel-grupo]").checked = [...card.querySelectorAll("[data-sel]")].every((c) => c.checked);
      pintarBarra();
    } else if (ev.target.matches("[data-sel-grupo]")) {
      const card = ev.target.closest("[data-grupo]");
      card.querySelectorAll("tr[data-id]").forEach((tr) => {
        if (ev.target.checked) seleccion.add(tr.dataset.id); else seleccion.delete(tr.dataset.id);
      });
      pintarAlertas();
    }
  });

  $("#alertas").addEventListener("click", async (ev) => {
    if (ev.target.id === "selVisibles") {
      abiertas.filter(alertaVisible).filter((a) => a.tipo !== "no_auditable").forEach((a) => seleccion.add(a.id));
      return pintarAlertas();
    }
    const copiar = ev.target.closest("[data-copiar]");
    if (copiar) {
      const cods = abiertas.filter((a) => a.tipo === copiar.dataset.copiar && a.codigo && alertaVisible(a)).map((a) => a.codigo);
      await copiarTexto(cods.join("\n"));
      return avisar(`${cods.length} código(s) copiados.`, "ok");
    }
    const b = ev.target.closest("tr[data-id] button[data-accion]");
    if (!b) return;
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
      await recargar();
    } catch (err) {
      avisar(textoError(err));
    }
  });

  // --- Acciones por lote ---
  $("#loteQuitar").addEventListener("click", () => { seleccion.clear(); pintarAlertas(); });
  $("#loteCopiar").addEventListener("click", async () => {
    const cods = abiertas.filter((a) => seleccion.has(a.id) && a.codigo).map((a) => a.codigo);
    await copiarTexto(cods.join("\n"));
    avisar(`${cods.length} código(s) copiados.`, "ok");
  });
  $("#loteResolver").addEventListener("click", async () => {
    const ids = [...seleccion];
    const porTipo = Object.entries(TIPOS_ALERTA)
      .map(([k, t]) => [t.corto, abiertas.filter((a) => a.tipo === k && seleccion.has(a.id)).length])
      .filter(([, n]) => n).map(([t, n]) => `${n} ${t.toLowerCase()}`).join(", ");
    const r = await pedirDatos({
      titulo: `Marcar ${ids.length} alerta(s) como resueltas`,
      descripcion: `${porTipo}. La misma nota queda en todas.`,
      campos: [{ nombre: "nota", etiqueta: "Qué se hizo", placeholder: "Ej.: revisadas con operaciones; correcciones creadas en Sytex" }],
      textoAceptar: `Marcar ${ids.length} resueltas`,
    });
    if (!r) return;
    try {
      const n = await resolverAlertas({ ids, resolucion: r.nota });
      avisar(`${n} alerta(s) marcadas como resueltas.`, "ok");
      await recargar();
    } catch (err) {
      avisar(textoError(err));
    }
  });

  pintarAlertas();
  pintarResueltas();
  await pintarSolicitudes();

  // Solicitudes al día con Realtime.
  desuscribir?.();
  let pendiente = null;
  desuscribir = suscribirseANovedades("alertas", () => {
    if (!contenedor.isConnected) { desuscribir?.(); desuscribir = null; return; }
    clearTimeout(pendiente);
    pendiente = setTimeout(() => pintarSolicitudes(true).catch(() => {}), 150);
  });
}
