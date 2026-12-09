// "Mi cola de auditoría": lo que tiene asignado el auditor. Arriba las
// revisiones de auditoría (tienen prioridad), abajo los formularios.
import {
  listarAsignaciones, obtenerFormularios, obtenerFormulariosDeTareas, listarPaquetes, listarPlantillas,
  marcarNoAuditable, iniciarRevision, responderRevision, suscribirseAAsignaciones,
} from "../api.js";
import {
  esc, formatearFechaHora, formatearMinutos, textoError, avisar, pedirDatos, haceDiasISO, copiarTexto,
} from "../util.js";
import { estaViva, estadoValidacion } from "../domain/auditoria.js";
import { atrasoNeto } from "../domain/pausas.js";
import { plantillaCorta, badgeSytex, etiquetaEstado } from "./auditoria/contexto.js";
import * as panelNovedades from "./novedades/panelColaborador.js";

let desuscribir = null;
let periodo = "vivas";
let misPausas = [];

export async function render(contenedor, yo) {
  contenedor.innerHTML = `
    <div class="grid-metricas" id="metricas"></div>
    <div id="novedades"></div>
    <div id="revisiones"></div>
    <div class="card">
      <div class="cabecera-card">
        <h3>Mis formularios</h3>
        <div class="acciones-fila">
          <button class="btn btn-sm btn-primario" id="btnCopiar" title="Códigos pendientes, sus RE y las revisiones, uno por línea, para pegarlos en Sytex">Copiar códigos pendientes</button>
          <select id="fPeriodo">
            <option value="vivas">Pendientes</option>
            <option value="hoy">Asignados hoy</option>
            <option value="7d">Últimos 7 días</option>
          </select>
          <input id="fTexto" type="text" placeholder="Buscar FO-… o tarea" style="width:170px">
        </div>
      </div>
      <p class="muted" style="margin-bottom:10px">
        Una auditoría queda validada cuando la cierras en Sytex con tu usuario y, si la tarea tiene RE, también cierras el RE.
        El tablero lo confirma cada vez que se importa el export de Sytex.
      </p>
      <div class="tabla-scroll"><table>
        <thead><tr><th>Código / tarea</th><th>Plantilla</th><th>Tiempo</th><th>Sytex</th><th>Estado</th><th></th></tr></thead>
        <tbody id="filas"><tr><td colspan="6" class="muted">Cargando…</td></tr></tbody>
      </table></div>
    </div>`;

  const $ = (s) => contenedor.querySelector(s);
  $("#fPeriodo").value = periodo;
  let datos = { filas: [], revisiones: [] };

  const cargar = async () => {
    const dias = { hoy: 0, "7d": 7 }[periodo];
    const [asignaciones, vivas, plantillas] = await Promise.all([
      listarAsignaciones(periodo === "vivas" ? { auditorId: yo.uid, soloVivas: true } : { auditorId: yo.uid, cerradasDesdeISO: `${haceDiasISO(dias)}T00:00:00` }),
      periodo === "vivas" ? null : listarAsignaciones({ auditorId: yo.uid, soloVivas: true }),
      listarPlantillas(),
    ]);
    const todas = vivas ? [...new Map([...vivas, ...asignaciones].map((a) => [a.id, a])).values()] : asignaciones;
    const sla = new Map(plantillas.map((p) => [p.plantilla, p.slaMinutos]));
    const tipo = new Map(plantillas.map((p) => [p.plantilla, p.tipo]));
    const forms = new Map((await obtenerFormularios(todas.map((a) => a.codigo))).map((f) => [f.codigo, f]));
    const deTareas = await obtenerFormulariosDeTareas([...forms.values()].map((f) => f.tarea));
    const re = new Map(deTareas.filter((f) => tipo.get(f.plantilla) === "re").map((f) => [f.tarea, f]));
    const paquetes = new Map((await listarPaquetes(todas.map((a) => a.paqueteId))).map((p) => [p.id, p]));
    const cerradasHoy = (await listarAsignaciones({ auditorId: yo.uid, cerradasDesdeISO: `${haceDiasISO(1)}T00:00:00` }))
      .filter((a) => a.estado === "completada" && a.cerradoEnMs >= new Date().setHours(0, 0, 0, 0)).length;
    const ahora = Date.now();
    const fila = (a) => {
      const f = forms.get(a.codigo);
      const reF = f?.tarea ? re.get(f.tarea) : null;
      return {
        a, f, re: reF, paquete: paquetes.get(a.paqueteId), slaMin: sla.get(f?.plantilla),
        validacion: estadoValidacion(a, f, reF, yo),
      };
    };
    datos = {
      filas: asignaciones.filter((a) => a.tipo === "auditoria").map(fila),
      revisiones: todas.filter((a) => a.tipo === "revision" && estaViva(a.estado)).map(fila),
      vivas: todas.filter((a) => a.tipo === "auditoria" && estaViva(a.estado)).map(fila),
      cerradasHoy,
    };
    pintar();
  };

  const pintar = () => {
    // Tiempos netos: descuentan pausas activas, por falla y la espera de ayuda de cada formulario.
    const ahora = Date.now();
    for (const x of [...datos.filas, ...datos.revisiones, ...(datos.vivas ?? [])]) {
      x.tiempo = atrasoNeto(x.a.asignadoEnMs, x.slaMin, estaViva(x.a.estado) ? ahora : (x.a.cerradoEnMs ?? ahora), misPausas, x.a.codigo);
    }
    const { filas, revisiones, vivas, cerradasHoy } = datos;
    const pendientes = vivas.filter((x) => x.a.estado === "pendiente");
    const atrasadas = pendientes.filter((x) => x.tiempo.atrasada).length;
    $("#metricas").innerHTML = `
      <div class="metrica"><div class="etiqueta">Pendientes</div><div class="valor">${pendientes.length}</div></div>
      <div class="metrica"><div class="etiqueta">Atrasadas</div><div class="valor" style="${atrasadas ? "color:var(--red)" : ""}">${atrasadas}</div></div>
      <div class="metrica"><div class="etiqueta">Revisiones de auditoría</div><div class="valor">${revisiones.length}</div></div>
      <div class="metrica"><div class="etiqueta">Validadas hoy</div><div class="valor">${cerradasHoy}</div></div>`;

    // --- Revisiones ---
    $("#revisiones").innerHTML = revisiones.length === 0 ? "" : `
      <div class="card" style="border-color:var(--amber)">
        <h3 style="margin-bottom:4px">Revisiones de auditoría</h3>
        <p class="muted" style="margin-bottom:10px">Tienen prioridad: mientras revisas, tu reloj normal se detiene. Al terminar indica si el resultado se mantiene o cambia.</p>
        ${revisiones.map(({ a, f, paquete }) => `
          <div class="card" data-id="${esc(a.id)}" style="background:var(--bg3);margin-bottom:10px">
            <div class="cabecera-card" style="margin-bottom:6px">
              <div><span class="codigo">${esc(a.codigo)}</span> · ${esc(plantillaCorta(f?.plantilla))} <span class="muted codigo">${esc(f?.tarea ?? "")}</span></div>
              <div>Resultado actual: ${badgeSytex(f?.estadoSytex)}</div>
            </div>
            ${paquete?.nota ? `<p style="margin-bottom:6px">${esc(paquete.nota)}</p>` : ""}
            <div class="muted" style="margin-bottom:8px">Pedida ${formatearFechaHora(a.asignadoEnMs)}${a.iniciadoEnMs ? ` · la empezaste ${formatearFechaHora(a.iniciadoEnMs)}` : ""}</div>
            ${a.estado === "esperando_sytex"
              ? `<div class="aviso">Indicaste que cambia (${esc(a.comentario ?? "")}). Falta que el cambio aparezca en Sytex en la próxima importación.</div>`
              : `<div class="acciones-fila">
                  <button class="btn btn-sm" data-copiar="${esc(a.codigo)}">Copiar código</button>
                  ${a.iniciadoEnMs ? "" : '<button class="btn btn-sm" data-accion="iniciar">Iniciar revisión</button>'}
                  <button class="btn btn-sm btn-primario" data-accion="responder">Responder</button>
                </div>`}
          </div>`).join("")}
      </div>`;

    // --- Formularios ---
    const texto = $("#fTexto").value.trim().toLowerCase();
    const lista = filas.filter(({ a, f }) => !texto || [a.codigo, f?.tarea].some((v) => (v || "").toLowerCase().includes(texto)))
      .sort((x, y) => (estaViva(y.a.estado) - estaViva(x.a.estado)) || x.a.asignadoEnMs - y.a.asignadoEnMs);
    $("#filas").innerHTML = lista.map(({ a, f, re, tiempo, validacion }) => {
      const viva = estaViva(a.estado);
      const estado = a.estado === "pendiente"
        ? `<span class="etiqueta-estado ${validacion.clave === "otro_correo" ? "alerta" : validacion.clave === "falta_re" ? "espera" : ""}">${esc(validacion.texto)}</span>`
        : etiquetaEstado(a.estado);
      return `<tr data-id="${esc(a.id)}" class="${viva && tiempo.atrasada ? "fila-atrasada" : ""}">
        <td><span class="codigo">${esc(a.codigo)}</span> <button class="btn btn-sm" data-copiar="${esc(a.codigo)}" title="Copiar">⧉</button>
          ${re ? `<div><span class="chip" title="Comprobación eléctrica de la misma tarea">RE ${esc(re.codigo)} · ${esc(re.estadoSytex)}</span></div>` : ""}
          <div class="muted codigo">${esc(f?.tarea ?? "")}</div></td>
        <td>${esc(plantillaCorta(f?.plantilla))}</td>
        <td><span class="${viva && tiempo.atrasada ? "etiqueta-estado alerta" : ""}">${formatearMinutos(tiempo.minutos)}${tiempo.sla ? ` / ${tiempo.sla} min` : ""}</span>
          ${viva && tiempo.atrasada ? `<div class="etiqueta-estado alerta">+${formatearMinutos(tiempo.exceso)}</div>` : ""}
          ${tiempo.pausados ? `<div class="muted" title="Pausas y esperas de ayuda descontadas">−${formatearMinutos(tiempo.pausados)} en pausa</div>` : ""}
          <div class="muted">desde ${formatearFechaHora(a.asignadoEnMs)}</div></td>
        <td>${badgeSytex(f?.estadoSytex)}</td>
        <td>${estado}
          ${a.estado === "no_auditable_solicitada" ? `<div class="muted">Tu motivo: ${esc(a.comentario)}</div>` : ""}
          ${a.respuestaCoordinador ? `<div class="aviso">Coordinación: ${esc(a.respuestaCoordinador)}</div>` : ""}</td>
        <td class="acciones-fila">${a.estado === "pendiente" ? `<button class="btn btn-sm" data-accion="ayuda" title="Solicitar ayuda: detiene el reloj de este formulario hasta que respondan">🆘 Ayuda</button>
          <button class="btn btn-sm" data-accion="novedad" title="Reportar un hallazgo de proceso constructivo o SST">📋 Novedad</button>
          <button class="btn btn-sm" data-accion="no_auditable">No auditable</button>` : ""}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="6" class="muted">${periodo === "vivas" ? "No tienes formularios pendientes." : "No hay formularios en este periodo."}</td></tr>`;
  };

  // --- Eventos ---
  $("#fPeriodo").addEventListener("change", async (ev) => { periodo = ev.target.value; await cargar(); });
  $("#fTexto").addEventListener("input", pintar);
  $("#btnCopiar").addEventListener("click", async () => {
    const pendientes = datos.vivas.filter((x) => x.a.estado === "pendiente");
    const codigos = [
      ...datos.revisiones.filter((x) => x.a.estado === "pendiente").map((x) => x.a.codigo),
      ...pendientes.map((x) => x.a.codigo),
      ...pendientes.filter((x) => x.re && x.re.estadoSytex === "Enviado").map((x) => x.re.codigo),
    ];
    if (codigos.length === 0) return avisar("No tienes códigos pendientes.", "ok");
    await copiarTexto([...new Set(codigos)].join("\n"));
    avisar(`${new Set(codigos).size} código(s) copiados para pegar en Sytex.`, "ok");
  });

  contenedor.addEventListener("click", async (ev) => {
    if (ev.target.closest("#novedades")) return; // el panel de solicitudes maneja sus propios botones
    const copiar = ev.target.closest("[data-copiar]");
    if (copiar) {
      await copiarTexto(copiar.dataset.copiar);
      avisar(`${copiar.dataset.copiar} copiado.`, "ok");
      return;
    }
    const boton = ev.target.closest("button[data-accion]");
    if (!boton) return;
    const id = boton.closest("[data-id]").dataset.id;
    const item = [...datos.filas, ...datos.revisiones].find((x) => x.a.id === id);
    try {
      if (boton.dataset.accion === "ayuda") {
        await novedades.pedirAyuda(item.a.codigo);
        return;
      }
      if (boton.dataset.accion === "novedad") {
        await novedades.reportarNovedad(item.a.codigo);
        return;
      }
      if (boton.dataset.accion === "no_auditable") {
        const r = await pedirDatos({
          titulo: `Marcar ${item.a.codigo} como no auditable`,
          descripcion: "Le llega a la coordinación para que confirme o te indique cómo cerrarla.",
          campos: [{ nombre: "motivo", etiqueta: "¿Por qué no se puede auditar?", tipo: "textarea", requerido: true }],
          textoAceptar: "Enviar",
        });
        if (!r) return;
        await marcarNoAuditable({ asignacionId: id, motivo: r.motivo });
        avisar("Enviado a la coordinación.", "ok");
      } else if (boton.dataset.accion === "iniciar") {
        await iniciarRevision({ asignacionId: id });
      } else if (boton.dataset.accion === "responder") {
        const r = await pedirDatos({
          titulo: `Respuesta de la revisión — ${item.a.codigo}`,
          descripcion: `Resultado actual en Sytex: ${item.f?.estadoSytex}. Si cambia, actualízalo también en Sytex.`,
          campos: [
            {
              nombre: "resultado", etiqueta: "Resultado", tipo: "select", requerido: true,
              opciones: [
                { valor: "mantiene", texto: `Se mantiene (${item.f?.estadoSytex})` },
                { valor: "cambia", texto: `Cambia a ${item.f?.estadoSytex === "Aprobado" ? "Cancelado" : "Aprobado"}` },
              ],
            },
            { nombre: "comentario", etiqueta: "Comentarios", tipo: "textarea", requerido: true },
          ],
          textoAceptar: "Enviar respuesta",
        });
        if (!r) return;
        const estado = await responderRevision({ asignacionId: id, resultado: r.resultado, comentario: r.comentario });
        avisar(estado === "completada" ? "Revisión cerrada." : "Respuesta guardada: se cierra cuando Sytex refleje el cambio.", "ok");
      }
      await cargar();
    } catch (err) {
      avisar(textoError(err));
    }
  });

  desuscribir?.();
  desuscribir = suscribirseAAsignaciones(`auditor-${yo.uid}`, () => {
    if (!contenedor.isConnected) { desuscribir?.(); desuscribir = null; return; }
    cargar().catch(() => {});
  });

  let cargado = false;
  const novedades = await panelNovedades.montar($("#novedades"), yo, {
    codigosPendientes: () => (datos.vivas ?? []).filter((x) => x.a.estado === "pendiente").map((x) => x.a.codigo),
    alCambiarPausas: (pausas) => { misPausas = pausas; if (cargado && contenedor.isConnected) pintar(); },
  });
  await cargar();
  cargado = true;
}
