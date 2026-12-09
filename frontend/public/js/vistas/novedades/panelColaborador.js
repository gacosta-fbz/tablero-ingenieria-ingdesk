// Panel del colaborador arriba de su cola:
//  - "Mi jornada": pausa activa AM/PM, pausa por falla y esperas de ayuda.
//  - "¿Necesitas algo?": solicitar ayuda, reportar novedad de un formulario
//    y avisos personales (bloqueo o falla, ausencia), con su conversación.
import {
  listarNovedades, comentarNovedad, cerrarNovedad, suscribirseANovedades, listarColaboradores,
  listarPausas, iniciarPausaActiva, finalizarPausa, suscribirseAPausas, obtenerAjustes, listarHorarios,
} from "../../api.js";
import { esc, pedirDatos, textoError, avisar, formatearMinutos, confirmar, haceDiasISO } from "../../util.js";
import { situacionNovedad, MINUTOS_ACTUALIZAR_BLOQUEO } from "../../domain/novedades.js";
import { estadoPausas, duracionPausa, MINUTOS_MINIMOS_PAUSA } from "../../domain/pausas.js";
import { chipTipo, etiquetaEstadoNovedad, htmlConversacion, htmlSituacion, abrirSolicitud } from "./comun.js";

let desuscribir = [];
let reloj = null;

const hora = (ms, zona) => new Date(ms).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", timeZone: zona });

/**
 * Monta el panel en `contenedor`. `codigosPendientes()` = formularios
 * pendientes del colaborador; `alCambiarPausas(pausas)` avisa a la vista para
 * recalcular los tiempos. Devuelve { pedirAyuda(codigo), reportarNovedad(codigo) }.
 */
export async function montar(contenedor, yo, { codigosPendientes = () => [], alCambiarPausas = () => {} } = {}) {
  contenedor.innerHTML = '<div id="miJornada"></div><div id="misSolicitudes"></div><div id="ayudasEquipo"></div>';
  const $j = contenedor.querySelector("#miJornada");
  const $s = contenedor.querySelector("#misSolicitudes");
  const $e = contenedor.querySelector("#ayudasEquipo");
  const [ajustes, horarios, equipo] = await Promise.all([
    obtenerAjustes().catch(() => ({ pausaActivaMin: 15 })), listarHorarios().catch(() => []),
    listarColaboradores().catch(() => []),
  ]);
  const nombres = new Map(equipo.map((c) => [c.uid, c.nombre]));
  const sugerida = ajustes.pausaActivaMin ?? 15;
  const zona = horarios.find((h) => h.pais.trim().toLowerCase() === (yo.pais ?? "").trim().toLowerCase())?.zonaHoraria ?? "America/Bogota";
  let lista = [];
  let ayudasEquipo = [];
  let pausas = [];
  let vistos = null;
  let ayudasVistas = null;

  const nombreDe = (uid) => (uid === yo.uid ? "Tú" : nombres.get(uid) ?? "Coordinación");

  // ------------------------------------------------------------------
  // Mi jornada
  // ------------------------------------------------------------------
  const pintarJornada = () => {
    const ahora = Date.now();
    const e = estadoPausas(pausas, ahora, { zona, sugeridaMin: sugerida });
    const hoy = pausas.filter((p) => p.tipo === "activa" && p.finMs != null && ahora - p.inicioMs < 16 * 3600e3)
      .sort((a, b) => a.inicioMs - b.inicioMs);
    let estado, borde = "";
    if (e.falla) {
      estado = `<span class="etiqueta-estado alerta">⏸ En pausa por falla</span> — ${esc(e.falla.motivo ?? "")}. La reanuda la coordinación; mientras tanto tus tiempos no corren y no recibes asignaciones.`;
      borde = "var(--red)";
    } else if (e.activa) {
      estado = `<span class="etiqueta-estado ${e.excedida ? "alerta" : "espera"}">☕ En pausa activa ${e.activa.jornada}</span> — llevas ${formatearMinutos(e.minutosEnCurso)} de ${sugerida} sugeridos.
        ${e.excedida ? "<strong>Ya pasaste el tiempo sugerido: no olvides terminarla.</strong>" : ""}`;
      borde = e.excedida ? "var(--red)" : "var(--amber)";
    } else if (e.ayudas.length) {
      estado = `<span class="etiqueta-estado espera">🆘 Esperando ayuda</span> en ${e.ayudas.map((p) => `<span class="codigo">${esc(p.codigo)}</span>`).join(", ")}: el reloj de ese formulario está detenido. Puedes seguir con los demás.`;
    } else {
      estado = '<span class="etiqueta-estado ok">● Trabajando</span>';
    }
    const marca = (j, p) => p
      ? `${j} ✓ ${formatearMinutos(duracionPausa(p))} (${hora(p.inicioMs, zona)}–${hora(p.finMs, zona)})`
      : `${j} ${e.jornada === j || (j === "PM") ? "disponible" : "no tomada"}`;
    contenedor.dataset.estado = e.falla ? "falla" : e.activa ? "pausa" : e.ayudas.length ? "ayuda" : "trabajando";
    $j.innerHTML = `
      <div class="card" ${borde ? `style="border-color:${borde}"` : ""}>
        <div class="cabecera-card" style="margin-bottom:6px">
          <h3>Mi jornada</h3>
          <div class="acciones-fila">
            ${e.activa
              ? '<button class="btn btn-sm btn-primario" data-pausa="terminar">Terminar pausa activa</button>'
              : e.puedeIniciar
                ? `<button class="btn btn-sm" data-pausa="iniciar">☕ Iniciar pausa activa (${e.jornada})</button>`
                : `<span class="muted">${e.falla ? "" : `Pausa ${e.jornada} ya tomada hoy`}</span>`}
          </div>
        </div>
        <div style="margin-bottom:6px">${estado}</div>
        <div class="muted">Pausas activas de hoy: ${marca("AM", e.am)} · ${marca("PM", e.pm)} · sugerida ${sugerida} min.
          Si un formulario tuyo se cierra en Sytex durante la pausa, la pausa se corrige sola; si dura menos de ${MINUTOS_MINIMOS_PAUSA} min no cuenta.</div>
        ${hoy.filter((p) => p.correccion || p.cuenta === false).map((p) => `
          <div class="muted" style="font-size:11px;margin-top:4px">Pausa ${p.jornada} de las ${hora(p.inicioMs, zona)}:
            ${p.cuenta === false ? `duró menos de ${MINUTOS_MINIMOS_PAUSA} min, no cuenta como pausa.` : esc(p.correccion)}</div>`).join("")}
      </div>`;
  };

  // ------------------------------------------------------------------
  // ¿Necesitas algo?
  // ------------------------------------------------------------------
  const pintarSolicitudes = () => {
    const ahora = Date.now();
    const vivas = lista.filter((n) => n.estado !== "cerrada");
    const cerradas = lista.filter((n) => n.estado === "cerrada");
    const porActualizar = vivas.filter((n) => situacionNovedad(n, ahora).debeActualizar);
    $s.innerHTML = `
      <div class="card" ${porActualizar.length ? 'style="border-color:var(--red)"' : ""}>
        <div class="cabecera-card" style="margin-bottom:6px">
          <h3>¿Necesitas algo?</h3>
          <div class="acciones-fila">
            <button class="btn btn-sm btn-primario" data-nueva="ayuda">🆘 Solicitar ayuda</button>
            <button class="btn btn-sm btn-primario" data-nueva="novedad">📋 Reportar novedad</button>
            <span class="muted" style="margin-left:6px">Avisos:</span>
            <button class="btn btn-sm" data-nueva="bloqueo">⚠ Bloqueo o falla</button>
            <button class="btn btn-sm" data-nueva="ausencia">🕓 Ausencia</button>
          </div>
        </div>
        ${porActualizar.map((n) => `
          <div class="mensaje mensaje-error" style="margin-bottom:8px">
            Tu reporte «${esc(n.detalle.slice(0, 60))}» lleva ${formatearMinutos(situacionNovedad(n, ahora).minutosSinActualizar)} sin actualizar.
            La política pide actualizarlo cada ${MINUTOS_ACTUALIZAR_BLOQUEO} minutos mientras siga.
            <button class="btn btn-sm" data-id="${esc(n.id)}" data-accion="actualizar" style="margin-left:6px">Actualizar ahora</button>
          </div>`).join("")}
        ${vivas.length === 0
          ? '<p class="muted">Solicitar ayuda: dudas sobre un formulario (detiene su reloj). Reportar novedad: hallazgos de proceso constructivo o SST. Avisos: lo que te impide trabajar o una ausencia.</p>'
          : vivas.map((n) => `
            <div class="solicitud" data-id="${esc(n.id)}">
              <div class="cabecera-card" style="margin-bottom:4px">
                <div>${chipTipo(n.tipo)} ${etiquetaEstadoNovedad(n.estado)} ${n.codigo ? `<span class="codigo">${esc(n.codigo)}</span>` : ""}</div>
                <div class="acciones-fila">
                  <button class="btn btn-sm" data-accion="actualizar">${n.tipo === "bloqueo" ? "Actualizar" : "Escribir"}</button>
                  <button class="btn btn-sm" data-accion="cerrar">${n.tipo === "ausencia" ? "Ya regresé" : "Ya se resolvió"}</button>
                </div>
              </div>
              <div class="muted" style="margin-bottom:4px">${htmlSituacion(n, ahora)}</div>
              ${htmlConversacion(n, nombreDe)}
            </div>`).join("")}
        ${cerradas.length ? `<details style="margin-top:8px"><summary class="muted">Cerradas hoy (${cerradas.length})</summary>
          ${cerradas.map((n) => `<div class="solicitud">${chipTipo(n.tipo)} ${n.codigo ? `<span class="codigo">${esc(n.codigo)}</span>` : ""}${htmlConversacion(n, nombreDe)}</div>`).join("")}
        </details>` : ""}
      </div>`;
  };

  // ------------------------------------------------------------------
  // Ayudas del equipo: las de los compañeros, que cualquiera puede responder
  // ------------------------------------------------------------------
  const pintarAyudasEquipo = () => {
    const ahora = Date.now();
    if (!ayudasEquipo.length) { $e.innerHTML = ""; return; }
    const sinRespuesta = ayudasEquipo.filter((n) => n.estado === "abierta").length;
    $e.innerHTML = `
      <div class="card">
        <div class="cabecera-card" style="margin-bottom:4px">
          <h3>Ayudas del equipo ${sinRespuesta ? `<span class="contador">${sinRespuesta}</span>` : ""}</h3>
        </div>
        <p class="muted" style="margin-bottom:8px">Si sabes la respuesta, ayúdale a tu compañero: tu respuesta reanuda el reloj de su formulario.</p>
        ${ayudasEquipo.map((n) => `
          <div class="solicitud ${n.estado === "abierta" ? "solicitud-urgente" : ""}" data-id="${esc(n.id)}" data-equipo="1">
            <div class="cabecera-card" style="margin-bottom:4px">
              <div>${chipTipo(n.tipo)} <strong>${esc(nombres.get(n.colaboradorId) ?? "")}</strong> ${etiquetaEstadoNovedad(n.estado)}
                ${n.codigo ? `<span class="codigo">${esc(n.codigo)}</span>` : ""}</div>
              <div class="acciones-fila">
                <button class="btn btn-sm btn-primario" data-accion="responder">Responder</button>
              </div>
            </div>
            <div class="muted" style="margin-bottom:4px">${htmlSituacion(n, ahora)}</div>
            ${htmlConversacion(n, nombreDe)}
          </div>`).join("")}
      </div>`;
  };

  const cargarAyudasEquipo = async () => {
    // Primero las que nadie ha respondido, de la más antigua a la más nueva.
    ayudasEquipo = (await listarNovedades()).filter((n) => n.tipo === "ayuda" && n.colaboradorId !== yo.uid)
      .sort((a, b) => (b.estado === "abierta") - (a.estado === "abierta") || a.creadaEnMs - b.creadaEnMs);
    const ids = ayudasEquipo.map((n) => n.id);
    if (ayudasVistas) {
      for (const n of ayudasEquipo.filter((x) => !ayudasVistas.has(x.id))) {
        avisar(`🆘 ${nombres.get(n.colaboradorId) ?? "Un compañero"} pide ayuda${n.codigo ? ` con ${n.codigo}` : ""}: ${n.detalle.slice(0, 70)}`, "ok");
      }
    }
    ayudasVistas = new Set(ids);
    if (contenedor.isConnected) pintarAyudasEquipo();
  };

  const cargarSolicitudes = async () => {
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);
    lista = await listarNovedades({ colaboradorId: yo.uid, cerradasDesdeISO: hoy.toISOString() });
    const deCoordinacion = lista.flatMap((n) => n.mensajes.filter((m) => m.autorId !== yo.uid).map((m) => m.id));
    if (vistos && deCoordinacion.some((id) => !vistos.has(id))) avisar("Respondieron tu solicitud.", "ok");
    vistos = new Set(deCoordinacion);
    if (contenedor.isConnected) pintarSolicitudes();
  };
  const cargarPausas = async () => {
    const antes = pausas.find((p) => p.tipo === "falla" && p.finMs == null)?.id ?? null;
    pausas = await listarPausas({ colaboradorId: yo.uid, desdeISO: `${haceDiasISO(7)}T00:00:00` });
    const ahora = pausas.find((p) => p.tipo === "falla" && p.finMs == null)?.id ?? null;
    if (antes !== ahora) avisar(ahora ? "La coordinación activó una pausa por falla para ti." : "La coordinación reanudó tu actividad.", "ok");
    alCambiarPausas(pausas);
    if (contenedor.isConnected) pintarJornada();
  };

  const pedir = async (tipo, codigo = null) => {
    if (await abrirSolicitud(tipo, { codigos: codigosPendientes(), codigo })) await Promise.all([cargarSolicitudes(), cargarPausas()]);
  };

  contenedor.addEventListener("click", async (ev) => {
    const nueva = ev.target.closest("[data-nueva]");
    if (nueva) return pedir(nueva.dataset.nueva);
    const botonPausa = ev.target.closest("[data-pausa]");
    if (botonPausa) {
      try {
        if (botonPausa.dataset.pausa === "iniciar") {
          await iniciarPausaActiva();
          avisar(`Pausa activa iniciada. La sugerida es de ${sugerida} min.`, "ok");
        } else {
          const e = estadoPausas(pausas, Date.now(), { zona, sugeridaMin: sugerida });
          if (e.minutosEnCurso < MINUTOS_MINIMOS_PAUSA && !(await confirmar("¿Terminar la pausa?",
            `Lleva ${formatearMinutos(e.minutosEnCurso)}: si dura menos de ${MINUTOS_MINIMOS_PAUSA} min no cuenta como pausa y podrás tomar otra en esta jornada.`,
            { textoAceptar: "Terminar" }))) return;
          await finalizarPausa({ pausaId: e.activa.id });
          avisar("Pausa activa terminada.", "ok");
        }
        await cargarPausas();
      } catch (err) {
        avisar(textoError(err));
      }
      return;
    }
    const boton = ev.target.closest("button[data-accion]");
    if (!boton) return;
    if (boton.closest("[data-equipo]")) {
      const n = ayudasEquipo.find((x) => x.id === boton.closest("[data-id]").dataset.id);
      if (!n) return;
      try {
        const r = await pedirDatos({
          titulo: `Responder a ${nombres.get(n.colaboradorId) ?? "tu compañero"}`,
          descripcion: `${n.codigo ? `${n.codigo} — ` : ""}${n.detalle}`,
          campos: [{ nombre: "texto", etiqueta: "Tu respuesta", tipo: "textarea", requerido: true }],
          textoAceptar: "Enviar",
        });
        if (!r) return;
        await comentarNovedad({ novedadId: n.id, texto: r.texto });
        avisar("Respuesta enviada. ¡Gracias por ayudar!", "ok");
        await cargarAyudasEquipo();
      } catch (err) {
        avisar(textoError(err));
      }
      return;
    }
    const id = boton.dataset.id ?? boton.closest("[data-id]")?.dataset.id;
    const n = lista.find((x) => x.id === id);
    if (!n) return;
    try {
      if (boton.dataset.accion === "actualizar") {
        const r = await pedirDatos({
          titulo: n.tipo === "bloqueo" ? "Actualizar el reporte" : "Escribir a la coordinación",
          descripcion: n.detalle,
          campos: [{ nombre: "texto", etiqueta: n.tipo === "bloqueo" ? "¿Cómo va?" : "Mensaje", tipo: "textarea", requerido: true,
            placeholder: n.tipo === "bloqueo" ? "Ej.: sigue caído; ya reinicié el equipo…" : "" }],
          textoAceptar: "Enviar",
        });
        if (!r) return;
        await comentarNovedad({ novedadId: n.id, texto: r.texto });
      } else if (boton.dataset.accion === "cerrar") {
        const r = await pedirDatos({
          titulo: n.tipo === "ausencia" ? "Avisar que regresaste" : "Cerrar la solicitud",
          campos: [{ nombre: "cierre", etiqueta: "Comentario (opcional)", placeholder: n.tipo === "bloqueo" ? "Ej.: volvió la conexión a las 10:40" : "" }],
          textoAceptar: "Cerrar",
        });
        if (!r) return;
        await cerrarNovedad({ novedadId: n.id, cierre: r.cierre });
      }
      await Promise.all([cargarSolicitudes(), cargarPausas()]);
    } catch (err) {
      avisar(textoError(err));
    }
  });

  desuscribir.forEach((f) => f?.());
  const conRetardo = (fn) => {
    let t = null;
    return () => {
      if (!contenedor.isConnected) { desuscribir.forEach((f) => f?.()); desuscribir = []; return; }
      clearTimeout(t);
      t = setTimeout(() => fn().catch(() => {}), 150);
    };
  };
  desuscribir = [
    suscribirseANovedades(`colaborador-${yo.uid}`, conRetardo(() => Promise.all([cargarSolicitudes(), cargarAyudasEquipo()]))),
    suscribirseAPausas(`colaborador-${yo.uid}`, conRetardo(cargarPausas)),
  ];
  clearInterval(reloj);
  // Repinta cada minuto: tiempo de la pausa en curso y recordatorio de 30 min.
  reloj = setInterval(() => {
    if (!contenedor.isConnected) { clearInterval(reloj); return; }
    pintarJornada();
    pintarSolicitudes();
    pintarAyudasEquipo();
    alCambiarPausas(pausas);
  }, 60000);

  await Promise.all([cargarSolicitudes(), cargarPausas(), cargarAyudasEquipo()]);
  return { pedirAyuda: (codigo) => pedir("ayuda", codigo), reportarNovedad: (codigo) => pedir("novedad", codigo) };
}
