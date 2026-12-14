// Asignar: bandeja de formularios "Enviado" sin asignar, por bloque, con
// selección por lote, reparto entre varios auditores y sugerencia de reparto.
import {
  listarFormulariosEnviados, obtenerCodigosAsignados, obtenerCargaAuditores, asignarFormularios,
  listarHorarios, obtenerAjustes, listarNovedades, listarPausas, iniciarPausaFalla, finalizarPausa,
  obtenerFormulariosDeTareas, listarAsignacionesDeCodigos,
} from "../../api.js";
import {
  esc, formatearFechaHora, formatearMinutos, mostrarMensaje, ocultarMensaje, textoError, avisar, pedirDatos, confirmar,
} from "../../util.js";
import { minutosEntre } from "../../domain/auditoria.js";
import {
  CRITERIOS, repartir, sugerirReparto, estadoJornada, bloqueEnCurso, disponibleParaBloque,
  clavesPrioridad, esPrioritario, ordenarParaAsignar,
} from "../../domain/reparto.js";
import { mejorarTabla } from "../../tablas.js";
import { estadoPausas, pausasPendientesMin } from "../../domain/pausas.js";
import { plantillaCorta, reporTarea, ETIQUETA_BLOQUE, opcionesPlantillas } from "./contexto.js";
import { crearSelectorMultiple } from "../../selectorMultiple.js";
import { htmlPresencia, conexionDe } from "../../presencia.js";

let bloqueActual = "Instalaciones";
let criterio = "nivelar";
let plantillasElegidas = []; // filtro de plantillas de la bandeja (vacío = todas)
// Cantidad de filas a mostrar: se recuerda en este navegador.
const leerNumero = (clave, defecto) => { try { return Number(localStorage.getItem(clave)) || defecto; } catch { return defecto; } };
const guardarNumero = (clave, n) => { try { localStorage.setItem(clave, String(n)); } catch { /* sin almacenamiento */ } };
let mostrar = leerNumero("ingdesk.asignar.mostrar", 100); // 0 = todos

const ETIQUETA_JORNADA = {
  en_jornada: ["En jornada", "ok"],
  almuerzo: ["Almuerzo", "espera"],
  fuera: ["Fuera de horario", ""],
  sin_horario: ["Sin horario", "espera"],
  ausente: ["Ausente", "alerta"],
  bloqueado: ["Bloqueado", "alerta"],
  falla: ["Pausa por falla", "alerta"],
};
const BLOQUE_CORTO = { Instalaciones: "Instalaciones", Mantenimientos: "Mantenimientos", ambos: "Ambos bloques" };
const BLOQUES = ["Instalaciones", "Mantenimientos", "Correcciones"];
const norm = (s) => String(s ?? "").trim().toLowerCase();

function inicioDeHoyMs() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export async function render(contenedor, ctx) {
  const [enviados, asignados, carga, horarios, ajustes, novedades, pausas] = await Promise.all([
    listarFormulariosEnviados(), obtenerCodigosAsignados(), obtenerCargaAuditores(inicioDeHoyMs()),
    listarHorarios().catch(() => []), obtenerAjustes().catch(() => ({ colaObjetivoMin: 60, pausaActivaMin: 15 })),
    // Solo la coordinación ve las solicitudes; el apoyo no (RLS).
    ctx.esCoordinador ? listarNovedades().catch(() => []) : Promise.resolve([]),
    listarPausas({ desdeISO: new Date(inicioDeHoyMs() - 12 * 3600e3).toISOString() }).catch(() => []),
  ]);
  // Un bloqueo o una ausencia abierta saca al auditor del reparto.
  const fueraPorNovedad = new Map(novedades
    .filter((n) => n.tipo === "ausencia" || n.tipo === "bloqueo")
    .map((n) => [n.colaboradorId, n.tipo === "ausencia" ? "ausente" : "bloqueado"]));
  const re = reporTarea(enviados, ctx); // RE todavía en "Enviado", por tarea
  // Siempre en orden de asignación: proyectos prioritarios (p. ej. Sitoc) primero y luego lo más antiguo.
  const claves = clavesPrioridad(ajustes.prioridadProyectos ?? "Sitoc");
  const libres = ordenarParaAsignar(
    enviados.filter((f) => ["principal", "correccion"].includes(ctx.tipoPlantilla(f.plantilla)) && !asignados.has(f.codigo)), claves);
  const esCorreccion = (f) => ctx.tipoPlantilla(f.plantilla) === "correccion";
  // Bandeja de cada bloque: las correcciones van aparte, sin importar su familia.
  const enBloque = (f, b) => (b === "Correcciones" ? esCorreccion(f) : !esCorreccion(f) && f.familia === b);

  // Cada corrección, con su formulario principal y quien lo auditó (por defecto se le asigna a esa persona).
  // Quien auditó = la última asignación de auditoría del principal; si se auditó fuera del tablero,
  // la persona cuyo correo de Sytex coincide con quien lo cerró.
  const origen = new Map();
  const correcciones = libres.filter(esCorreccion);
  if (correcciones.length) {
    const deTareas = await obtenerFormulariosDeTareas(correcciones.map((f) => f.tarea)).catch(() => []);
    const principales = deTareas.filter((f) => ctx.tipoPlantilla(f.plantilla) === "principal");
    const historial = await listarAsignacionesDeCodigos(principales.map((f) => f.codigo)).catch(() => []);
    const porCorreo = new Map();
    for (const a of ctx.auditores) for (const c of [a.correoSytex, a.correo]) if (c) porCorreo.set(c.trim().toLowerCase(), a.uid);
    for (const c of correcciones) {
      const p = c.tarea ? principales.find((x) => x.tarea === c.tarea) : null;
      const ultima = p ? historial.filter((a) => a.codigo === p.codigo && a.tipo === "auditoria").sort((x, y) => y.asignadoEnMs - x.asignadoEnMs)[0] : null;
      const cerro = String(p?.revisadoPor || "").trim().toLowerCase();
      origen.set(c.codigo, { principal: p ?? null, auditorId: ultima?.auditorId ?? porCorreo.get(cerro) ?? null });
    }
  }
  const prioritario = (f) => esPrioritario(f, claves);
  const seleccion = new Set();
  const ahora = Date.now();
  const objetivo = ajustes.colaObjetivoMin ?? 60;

  // Situación de cada auditor: carga, bloque en curso y jornada.
  const horarioDe = (c) => horarios.find((h) => norm(h.pais) === norm(c?.pais)) ?? null;
  const situacion = new Map(ctx.auditores.map((a) => {
    const c = carga.get(a.uid) ?? { pendientes: 0, minutosPendientes: 0, cerradas: 0, atrasadas: 0, revisiones: 0 };
    const zona = horarioDe(a)?.zonaHoraria ?? "America/Bogota";
    const p = estadoPausas(pausas.filter((x) => x.colaboradorId === a.uid), ahora, { zona, sugeridaMin: ajustes.pausaActivaMin ?? 15 });
    const fuera = p.falla ? "falla" : fueraPorNovedad.get(a.uid);
    let jornada = fuera ? { estado: fuera, minutosRestantes: 0 } : estadoJornada(horarioDe(a), ahora);
    // Capacidad: lo que le queda de jornada menos las pausas activas que aún le corresponden hoy.
    if (jornada.estado === "en_jornada") {
      jornada = { ...jornada, minutosRestantes: Math.max(0, jornada.minutosRestantes - pausasPendientesMin(p, ajustes.pausaActivaMin ?? 15)) };
    }
    return [a.uid, { auditor: a, carga: c, bloque: bloqueEnCurso(c), jornada, pausas: p }];
  }));
  const disponible = (uid) => disponibleParaBloque(situacion.get(uid), bloqueActual);

  // Reparto entre varios: auditores marcados y cantidades fijadas a mano.
  const selAud = new Set();
  const fijos = new Map();
  const marcarDisponibles = () => {
    selAud.clear();
    fijos.clear();
    ctx.auditores.forEach((a) => disponible(a.uid) && selAud.add(a.uid));
  };
  marcarDisponibles();

  contenedor.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="cabecera-card">
          <div class="segmentado" id="bloques"></div>
          <div class="acciones-fila">
            <span id="fPlantilla"></span>
            <input id="fTexto" type="text" placeholder="Código, tarea o proyecto" style="min-width:200px">
            <label class="muted" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="fRe"> Solo con RE pendiente</label>
          </div>
        </div>
        <div class="acciones-fila" style="margin-bottom:10px">
          <span class="muted">Tomar los</span>
          <input id="lote" type="number" min="1" value="15" style="width:70px">
          <span class="muted" title="Primero los proyectos prioritarios (${esc(ajustes.prioridadProyectos || "ninguno")}) y luego los más antiguos">primeros ${claves.length ? `(${esc(ajustes.prioridadProyectos)} primero, luego los más antiguos)` : "(los más antiguos)"}</span>
          <button class="btn btn-sm" id="btnLote">Seleccionar</button>
          <button class="btn btn-sm" id="btnLimpiar">Quitar selección</button>
          <button class="btn btn-sm btn-primario oculto" id="btnOriginal" title="Cada corrección seleccionada (o todas las visibles si no hay selección) va a quien auditó su formulario principal">↩ A su auditor original</button>
          <button class="btn btn-sm btn-primario" id="btnSugerir" title="Llena la cola de los auditores disponibles y conectados hasta ${objetivo} min con lo más antiguo">✨ Sugerir reparto</button>
          <span class="muted" id="conteoVisible"></span>
          <label class="muted" style="display:flex;gap:6px;align-items:center;margin-left:auto">Mostrar
            <select id="mostrar">${[25, 50, 100, 200, 500, 0].map((n) => `<option value="${n}" ${n === mostrar ? "selected" : ""}>${n || "Todos"}</option>`).join("")}</select></label>
        </div>
        <div class="tabla-alta">
          <table>
            <thead><tr>
              <th style="width:28px"><input type="checkbox" id="selTodos" title="Seleccionar los visibles"></th>
              <th>Código / tarea</th><th>Plantilla</th><th>Proyecto</th><th>Enviado</th><th>Antigüedad</th><th>SLA</th><th>RE</th>
            </tr></thead>
            <tbody id="filas"></tbody>
          </table>
        </div>
        <div class="barra-accion">
          <div><strong id="nSel">0</strong> seleccionados <span class="muted" id="minSel"></span></div>
          <div class="acciones-fila">
            <div class="segmentado" id="modo">
              <button data-modo="uno" class="activo">A un auditor</button>
              <button data-modo="varios">Repartir entre varios</button>
            </div>
            <select id="auditorUno"></select>
            <select id="criterio" class="oculto" title="Cómo repartir">${Object.entries(CRITERIOS).map(([k, t]) =>
              `<option value="${k}" ${k === criterio ? "selected" : ""}>${esc(t)}${k === "nivelar" ? " (recomendado)" : ""}</option>`).join("")}</select>
            <input id="nota" type="text" placeholder="Nota (opcional)" style="width:160px">
            <button class="btn btn-primario" id="btnAsignar">Asignar</button>
          </div>
          <div id="panelVarios" class="oculto" style="width:100%">
            <div class="acciones-fila" style="margin-bottom:6px">
              <button class="btn btn-sm" id="audDisponibles"></button>
              <button class="btn btn-sm" id="audTodos">Todos</button>
              <button class="btn btn-sm" id="audNinguno">Ninguno</button>
              <span class="muted" id="ayudaCriterio"></span>
            </div>
            <div class="tabla-scroll"><table>
              <thead><tr><th style="width:28px"></th><th>Auditor</th><th>Estado</th><th>Trabajando en</th><th>Pendiente</th><th>Recibe</th><th>Queda con</th></tr></thead>
              <tbody id="filasAud"></tbody>
            </table></div>
            <div class="muted" id="previaVarios" style="margin-top:6px"></div>
          </div>
        </div>
        <div id="msg" class="mensaje oculto" style="margin-top:10px"></div>
      </div>

      <div class="card">
        <h3 style="margin-bottom:4px">Carga del equipo</h3>
        <p class="muted" style="margin-bottom:10px">Minutos pendientes = suma del tiempo por plantilla de lo que tiene sin cerrar. La barra se compara con la cola objetivo (${objetivo} min).</p>
        <div id="equipo"></div>
      </div>
    </div>`;

  const $ = (sel) => contenedor.querySelector(sel);
  let modo = "uno";

  const chipJornada = (j, corto = false) => {
    const [texto, clase] = ETIQUETA_JORNADA[j.estado] ?? [j.estado, ""];
    const resto = !corto && j.estado === "en_jornada" && j.minutosRestantes != null ? ` <span class="muted">· quedan ${formatearMinutos(j.minutosRestantes)}</span>` : "";
    return `<span class="etiqueta-estado ${clase}">${texto}</span>${resto}`;
  };

  const chipsPausa = (p) => [
    p.activa ? ` <span class="etiqueta-estado ${p.excedida ? "alerta" : "espera"}">☕ Pausa activa ${formatearMinutos(p.minutosEnCurso)}</span>` : "",
    p.ayudas.length ? ` <span class="etiqueta-estado espera" title="${esc(p.ayudas.map((x) => x.codigo).join(", "))}">🆘 Esperando ayuda</span>` : "",
  ].join("");

  // --- Equipo ---
  const maxMin = Math.max(objetivo, ...[...carga.values()].map((c) => c.minutosPendientes));
  $("#equipo").innerHTML = ctx.auditores.length === 0
    ? '<p class="muted">No hay auditores activos. Créalos en "Colaboradores".</p>'
    : `<table><thead><tr><th>Auditor</th><th>Pend.</th><th>Carga</th><th>Hoy</th></tr></thead><tbody>
      ${ctx.auditores.map((a) => {
        const s = situacion.get(a.uid);
        const c = s.carga;
        const pct = Math.min(100, Math.round((c.minutosPendientes / maxMin) * 100));
        return `<tr data-uid="${esc(a.uid)}">
          <td>${htmlPresencia(a.uid)} ${esc(a.nombre)}<div>${chipJornada(s.jornada, true)}${chipsPausa(s.pausas)}${s.bloque ? ` <span class="muted">· ${esc(BLOQUE_CORTO[s.bloque])}</span>` : ""}</div>
            ${s.pausas.falla ? `<div class="muted" style="font-size:11px">${esc(s.pausas.falla.motivo ?? "")}</div>` : ""}
            ${ctx.esCoordinador ? (s.pausas.falla
              ? '<button class="btn btn-sm" data-falla="terminar" style="margin-top:4px">▶ Reanudar</button>'
              : '<button class="btn btn-sm" data-falla="iniciar" style="margin-top:4px" title="Pausar su actividad por una falla técnica o de red">⏸ Pausa por falla</button>') : ""}</td>
          <td>${c.pendientes}${c.revisiones ? ` <span class="chip" title="Revisiones de auditoría">+${c.revisiones} rev.</span>` : ""}
            ${c.atrasadas ? `<div class="etiqueta-estado alerta">${c.atrasadas} atrasada(s)</div>` : ""}</td>
          <td><div class="carga"><div class="barra"><span class="${c.minutosPendientes > objetivo ? "excede" : ""}" style="width:${pct}%"></span></div><span class="muted">${formatearMinutos(c.minutosPendientes)}</span></div></td>
          <td title="Validadas hoy">${c.cerradas}</td>
        </tr>`;
      }).join("")}</tbody></table>`;

  const opcionesUno = () => ctx.auditores
    .slice()
    .sort((a, b) => disponible(b.uid) - disponible(a.uid) || a.nombre.localeCompare(b.nombre))
    .map((a) => {
      const s = situacion.get(a.uid);
      const estado = ETIQUETA_JORNADA[s.jornada.estado]?.[0] ?? "";
      const otro = s.bloque && s.bloque !== bloqueActual ? ` · en ${BLOQUE_CORTO[s.bloque]}` : "";
      const conectado = conexionDe(a.uid).conectado ? "🟢 " : "";
      return `<option value="${esc(a.uid)}">${conectado}${esc(a.nombre)} — ${s.carga.pendientes} pend. · ${estado}${otro}</option>`;
    }).join("");

  // --- Bandeja ---
  const visibles = () => {
    const plantillas = new Set(plantillasElegidas);
    const texto = $("#fTexto").value.trim().toLowerCase();
    const soloRe = $("#fRe").checked;
    return libres
      .filter((f) => enBloque(f, bloqueActual))
      .filter((f) => plantillas.size === 0 || plantillas.has(f.plantilla))
      .filter((f) => !soloRe || (f.tarea && re.has(f.tarea)))
      .filter((f) => !texto || [f.codigo, f.tarea, f.proyecto].some((v) => (v || "").toLowerCase().includes(texto)));
  };

  const pintarBloques = () => {
    $("#bloques").innerHTML = BLOQUES.map((b) =>
      `<button data-bloque="${b}" class="${b === bloqueActual ? "activo" : ""}">${esc(ETIQUETA_BLOQUE[b])} (${libres.filter((f) => enBloque(f, b)).length})</button>`).join("");
    $("#btnOriginal").classList.toggle("oculto", bloqueActual !== "Correcciones");
    // Las correcciones no dependen del RE: el filtro no aplica.
    $("#fRe").closest("label").classList.toggle("oculto", bloqueActual === "Correcciones");
    if (bloqueActual === "Correcciones") $("#fRe").checked = false;
    $("#bloques").querySelectorAll("button").forEach((btn) => btn.addEventListener("click", () => {
      bloqueActual = btn.dataset.bloque;
      seleccion.clear();
      marcarDisponibles();
      pintarTodo();
    }));
    // Filtro de plantillas (varias a la vez) del bloque actual.
    const opciones = opcionesPlantillas(ctx.plantillas, { soloPrincipales: true, bloque: bloqueActual });
    plantillasElegidas = plantillasElegidas.filter((v) => opciones.some((o) => o.valor === v));
    const selector = crearSelectorMultiple({
      etiqueta: "Plantilla", textoTodos: "Todas", opciones, seleccion: plantillasElegidas,
      alCambiar: (v) => { plantillasElegidas = v; pintarFilas(); },
    });
    selector.dataset.filtro = "plantilla";
    contenedor.querySelector('#fPlantilla, [data-filtro="plantilla"]').replaceWith(selector);
    $("#auditorUno").innerHTML = opcionesUno();
    $("#audDisponibles").textContent = `Disponibles para ${ETIQUETA_BLOQUE[bloqueActual].toLowerCase()}`;
  };

  const pintarFilas = () => {
    const todos = visibles();
    // Se muestran los primeros N (en orden de asignación); «Tomar los N» y «Sugerir» siguen usando todo el filtro.
    const lista = mostrar ? todos.slice(0, mostrar) : todos;
    const nPrio = todos.filter(prioritario).length;
    $("#conteoVisible").textContent = `${lista.length < todos.length ? `Mostrando ${lista.length} de ${todos.length}` : todos.length} sin asignar en este filtro${nPrio ? ` · ${nPrio} prioritarios` : ""}`;
    $("#filas").innerHTML = lista.map((f) => {
      const sel = seleccion.has(f.codigo);
      const dias = Math.floor(minutosEntre(f.enviadoEl, ahora) / 1440);
      const reTarea = f.tarea && !esCorreccion(f) ? re.get(f.tarea) : null;
      const o = origen.get(f.codigo);
      return `<tr class="${sel ? "fila-sel" : ""}" data-codigo="${esc(f.codigo)}">
        <td><input type="checkbox" ${sel ? "checked" : ""}></td>
        <td><span class="codigo">${esc(f.codigo)}</span>${prioritario(f) ? ' <span class="chip chip-prioridad" title="Proyecto prioritario: se asigna primero">★ Prioridad</span>' : ""}<div class="muted codigo">${esc(f.tarea ?? "sin tarea")}</div>${o ? `<div class="muted">Corrige ${o.principal ? `<span class="codigo">${esc(o.principal.codigo)}</span> (${esc(o.principal.estadoSytex)})` : "— sin principal en el tablero"} · auditó: <strong>${o.auditorId ? esc(ctx.nombre(o.auditorId)) : "sin dato"}</strong></div>` : ""}</td>
        <td>${esc(plantillaCorta(f.plantilla))}</td>
        <td class="muted">${esc(f.proyecto ?? "")}</td>
        <td data-orden="${f.enviadoEl ?? ""}" class="nowrap">${formatearFechaHora(f.enviadoEl)}</td>
        <td data-orden="${dias}">${dias >= 1 ? `<span class="etiqueta-estado ${dias >= 2 ? "alerta" : "espera"}">${dias} d</span>` : '<span class="muted">hoy</span>'}</td>
        <td data-orden="${ctx.sla(f.plantilla) ?? ""}">${ctx.sla(f.plantilla) ? `${ctx.sla(f.plantilla)} min` : "—"}</td>
        <td>${reTarea ? `<span class="chip" title="${esc(reTarea.codigo)}">RE pendiente</span>` : ""}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="8" class="muted">No hay formularios sin asignar en este filtro.</td></tr>`;
    $("#selTodos").checked = lista.length > 0 && lista.every((f) => seleccion.has(f.codigo));
    pintarResumen();
  };

  // En orden de antigüedad, con el tiempo de su plantilla.
  const formulariosSeleccionados = () => libres
    .filter((f) => seleccion.has(f.codigo))
    .map((f) => ({ codigo: f.codigo, minutos: ctx.sla(f.plantilla) ?? 0 }));

  // Orden de la tabla de auditores: disponibles primero, luego por nombre.
  const auditoresOrdenados = () => ctx.auditores.slice()
    .sort((a, b) => disponible(b.uid) - disponible(a.uid) || a.nombre.localeCompare(b.nombre));

  const calcularReparto = () => repartir(
    formulariosSeleccionados(),
    auditoresOrdenados().filter((a) => selAud.has(a.uid)).map((a) => ({
      id: a.uid, cargaMin: situacion.get(a.uid).carga.minutosPendientes, fijo: fijos.get(a.uid),
    })),
    criterio,
  );

  const pintarPanelVarios = () => {
    const forms = formulariosSeleccionados();
    const { reparto, sinAsignar } = calcularReparto();
    const porId = new Map(reparto.map((r) => [r.auditorId, r]));
    $("#ayudaCriterio").textContent = {
      nivelar: "Le da más al que tiene menos pendiente, para que todos queden con minutos parecidos.",
      tiempo: "Cada uno recibe los mismos minutos de revisión en este reparto.",
      cantidad: "Cada uno recibe el mismo número de formularios.",
    }[criterio];
    $("#filasAud").innerHTML = auditoresOrdenados().map((a) => {
      const s = situacion.get(a.uid);
      const marcado = selAud.has(a.uid);
      const r = porId.get(a.uid);
      const fijo = fijos.has(a.uid);
      const otroBloque = s.bloque && s.bloque !== bloqueActual;
      const excede = r && s.jornada.estado === "en_jornada" && r.totalMin > s.jornada.minutosRestantes;
      return `<tr data-uid="${esc(a.uid)}" class="${marcado ? "fila-sel" : ""}">
        <td><input type="checkbox" data-marcar ${marcado ? "checked" : ""}></td>
        <td>${esc(a.nombre)}<div class="muted">${esc(a.pais ?? "")}</div></td>
        <td>${chipJornada(s.jornada)}</td>
        <td>${s.bloque ? `<span class="${otroBloque ? "etiqueta-estado espera" : ""}">${esc(BLOQUE_CORTO[s.bloque])}</span>` : '<span class="muted">Libre</span>'}</td>
        <td>${s.carga.pendientes} · ${formatearMinutos(s.carga.minutosPendientes)}</td>
        <td class="nowrap">${marcado ? `<input type="number" min="0" data-recibe value="${r?.codigos.length ?? 0}" style="width:60px${fijo ? ";border-color:var(--accent)" : ""}"
              title="Cambia el número para fijarlo; el resto se reparte entre los demás">
              ${fijo ? '<button class="btn btn-sm" data-soltar title="Volver a repartir automáticamente">↺</button>' : ""}` : '<span class="muted">—</span>'}</td>
        <td class="nowrap">${r ? `${formatearMinutos(r.totalMin)}${excede ? ' <span class="etiqueta-estado espera">pasa su jornada</span>' : ""}` : ""}</td>
      </tr>`;
    }).join("") || '<tr><td colspan="7" class="muted">No hay auditores activos.</td></tr>';
    const partes = [];
    if (selAud.size === 0) partes.push("Marca al menos un auditor.");
    else if (forms.length === 0) partes.push("Selecciona formularios de la bandeja (o usa ✨ Sugerir reparto).");
    else partes.push(`${forms.length - sinAsignar.length} de ${forms.length} formulario(s) entre ${reparto.filter((r) => r.codigos.length).length} auditor(es).`);
    if (sinAsignar.length) partes.push(`${sinAsignar.length} quedan sin asignar: ajusta las cantidades fijas.`);
    $("#previaVarios").textContent = partes.join(" ");
  };

  const pintarResumen = () => {
    const forms = formulariosSeleccionados();
    const minutos = forms.reduce((s, f) => s + f.minutos, 0);
    $("#nSel").textContent = forms.length;
    $("#minSel").textContent = forms.length ? `(~${formatearMinutos(minutos)} de revisión)` : "";
    if (modo === "varios") pintarPanelVarios();
  };

  const pintarTodo = () => {
    pintarBloques();
    pintarFilas();
  };

  const ponerModo = (m) => {
    modo = m;
    $("#modo").querySelectorAll("button").forEach((x) => x.classList.toggle("activo", x.dataset.modo === m));
    $("#auditorUno").classList.toggle("oculto", m !== "uno");
    $("#criterio").classList.toggle("oculto", m !== "varios");
    $("#panelVarios").classList.toggle("oculto", m !== "varios");
    contenedor.querySelector(".barra-accion").classList.toggle("abierta", m === "varios");
    pintarResumen();
  };

  // --- Pausa por falla (coordinación) ---
  $("#equipo").addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-falla]");
    if (!b) return;
    const uid = b.closest("tr[data-uid]").dataset.uid;
    const s = situacion.get(uid);
    try {
      if (b.dataset.falla === "iniciar") {
        const r = await pedirDatos({
          titulo: `Pausa por falla — ${ctx.nombre(uid)}`,
          descripcion: "Sus tiempos dejan de correr y no recibe asignaciones hasta que la reanudes.",
          campos: [{ nombre: "motivo", etiqueta: "Motivo de la falla", requerido: true, placeholder: "Ej.: caída de Sytex, sin internet, falla de VPN" }],
          textoAceptar: "Pausar",
        });
        if (!r) return;
        await iniciarPausaFalla({ colaboradorId: uid, motivo: r.motivo });
        avisar(`${ctx.nombre(uid)} quedó en pausa por falla.`, "ok");
      } else {
        if (!(await confirmar(`¿Reanudar a ${ctx.nombre(uid)}?`, s.pausas.falla?.motivo ?? "", { textoAceptar: "Reanudar" }))) return;
        await finalizarPausa({ pausaId: s.pausas.falla.id });
        avisar(`${ctx.nombre(uid)} reanudó su actividad.`, "ok");
      }
      await render(contenedor, ctx);
    } catch (err) {
      avisar(textoError(err));
    }
  });

  // --- Eventos: bandeja ---
  $("#filas").addEventListener("change", (ev) => {
    const tr = ev.target.closest("tr[data-codigo]");
    if (!tr) return;
    if (ev.target.checked) seleccion.add(tr.dataset.codigo); else seleccion.delete(tr.dataset.codigo);
    tr.classList.toggle("fila-sel", ev.target.checked);
    $("#selTodos").checked = [...$("#filas").querySelectorAll("tr[data-codigo] input")].every((c) => c.checked);
    pintarResumen();
  });
  // El check del encabezado marca las filas que se ven en la tabla.
  $("#selTodos").addEventListener("change", (ev) => {
    $("#filas").querySelectorAll("tr[data-codigo]").forEach((tr) =>
      (ev.target.checked ? seleccion.add(tr.dataset.codigo) : seleccion.delete(tr.dataset.codigo)));
    pintarFilas();
  });
  $("#mostrar").addEventListener("change", (ev) => {
    mostrar = Number(ev.target.value);
    guardarNumero("ingdesk.asignar.mostrar", mostrar);
    pintarFilas();
  });
  $("#btnLote").addEventListener("click", () => {
    const n = Math.max(1, Number($("#lote").value) || 1);
    seleccion.clear();
    visibles().slice(0, n).forEach((f) => seleccion.add(f.codigo));
    pintarFilas();
  });
  $("#btnLimpiar").addEventListener("click", () => {
    seleccion.clear();
    pintarFilas();
  });
  ["#fTexto", "#fRe"].forEach((s) => $(s).addEventListener(s === "#fTexto" ? "input" : "change", pintarFilas));
  $("#modo").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => ponerModo(b.dataset.modo)));
  $("#criterio").addEventListener("change", (ev) => {
    criterio = ev.target.value;
    fijos.clear();
    pintarResumen();
  });

  // --- Eventos: panel de reparto ---
  $("#audDisponibles").addEventListener("click", () => { marcarDisponibles(); pintarResumen(); });
  $("#audTodos").addEventListener("click", () => { ctx.auditores.forEach((a) => selAud.add(a.uid)); pintarResumen(); });
  $("#audNinguno").addEventListener("click", () => { selAud.clear(); fijos.clear(); pintarResumen(); });
  $("#filasAud").addEventListener("change", (ev) => {
    const uid = ev.target.closest("tr[data-uid]")?.dataset.uid;
    if (!uid) return;
    if (ev.target.matches("[data-marcar]")) {
      if (ev.target.checked) selAud.add(uid); else { selAud.delete(uid); fijos.delete(uid); }
    } else if (ev.target.matches("[data-recibe]")) {
      const n = Math.max(0, Math.floor(Number(ev.target.value) || 0));
      fijos.set(uid, n);
    }
    pintarResumen();
  });
  $("#filasAud").addEventListener("click", (ev) => {
    if (!ev.target.matches("[data-soltar]")) return;
    fijos.delete(ev.target.closest("tr[data-uid]").dataset.uid);
    pintarResumen();
  });

  // --- Sugerir reparto ---
  $("#btnSugerir").addEventListener("click", () => {
    const enHorario = auditoresOrdenados().filter((a) => disponible(a.uid));
    // Solo a quien tiene el tablero abierto: lo que se le asigne a alguien desconectado se queda esperando.
    const disponibles = enHorario.filter((a) => conexionDe(a.uid).conectado);
    const sinConexion = enHorario.filter((a) => !conexionDe(a.uid).conectado);
    if (disponibles.length === 0 && sinConexion.length) {
      return avisar(`Los auditores disponibles (${sinConexion.map((a) => a.nombre).join(", ")}) no están conectados al tablero. Si igual quieres asignarles, márcalos en "Repartir entre varios".`);
    }
    if (disponibles.length === 0) {
      return avisar(`No hay auditores disponibles para ${ETIQUETA_BLOQUE[bloqueActual].toLowerCase()}: todos están fuera de horario, en almuerzo o trabajando en el otro bloque. Puedes marcarlos a mano en "Repartir entre varios".`);
    }
    const bandeja = visibles().map((f) => ({ codigo: f.codigo, minutos: ctx.sla(f.plantilla) ?? 0 }));
    if (bandeja.length === 0) return avisar("No hay formularios sin asignar en este filtro.");
    const sug = sugerirReparto(bandeja, disponibles.map((a) => {
      const s = situacion.get(a.uid);
      return {
        id: a.uid, cargaMin: s.carga.minutosPendientes,
        capacidadMin: s.jornada.estado === "en_jornada" ? s.jornada.minutosRestantes : undefined,
      };
    }), objetivo);
    if (sug.codigos.length === 0) {
      return avisar(`Los auditores disponibles ya tienen su cola en ${objetivo} min o más (o se les acaba la jornada). No hace falta asignar por ahora.`, "ok");
    }
    seleccion.clear();
    sug.codigos.forEach((c) => seleccion.add(c));
    selAud.clear();
    fijos.clear();
    sug.reparto.filter((r) => r.codigos.length).forEach((r) => {
      selAud.add(r.auditorId);
      fijos.set(r.auditorId, r.codigos.length);
    });
    criterio = "nivelar";
    $("#criterio").value = criterio;
    ponerModo("varios");
    pintarFilas();
    avisar(`Sugerencia: ${sug.codigos.length} formulario(s) para ${selAud.size} auditor(es) conectado(s), hasta ${objetivo} min de cola cada uno. Revisa y pulsa «Asignar».`
      + (sinConexion.length ? ` Sin conexión, no incluidos: ${sinConexion.map((a) => a.nombre).join(", ")}.` : ""), "ok");
  });

  // --- Asignar ---
  $("#btnAsignar").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    const msg = $("#msg");
    ocultarMensaje(msg);
    const forms = formulariosSeleccionados();
    if (forms.length === 0) return mostrarMensaje(msg, "Selecciona al menos un formulario.", "error");
    let reparto;
    if (modo === "uno") {
      const id = $("#auditorUno").value;
      if (!id) return mostrarMensaje(msg, "Elige un auditor.", "error");
      reparto = [{ auditorId: id, codigos: forms.map((f) => f.codigo) }];
    } else {
      if (selAud.size === 0) return mostrarMensaje(msg, "Marca al menos un auditor para repartir.", "error");
      const r = calcularReparto();
      if (r.sinAsignar.length) return mostrarMensaje(msg, `${r.sinAsignar.length} formulario(s) quedarían sin asignar: ajusta las cantidades fijas.`, "error");
      reparto = r.reparto.filter((x) => x.codigos.length).map((x) => ({ auditorId: x.auditorId, codigos: x.codigos }));
    }
    btn.disabled = true;
    try {
      const r = await asignarFormularios({ reparto, nota: $("#nota").value.trim() || null });
      avisar(`Listo: ${r.formularios} formulario(s) en ${r.paquetes.length} paquete(s) — ${reparto.map((x) => `${ctx.nombre(x.auditorId)} (${x.codigos.length})`).join(", ")}.`, "ok");
      await render(contenedor, ctx);
    } catch (err) {
      mostrarMensaje(msg, textoError(err), "error");
      btn.disabled = false;
    }
  });

  // Correcciones: cada una a quien auditó su principal.
  $("#btnOriginal").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    const lista = seleccion.size ? visibles().filter((f) => seleccion.has(f.codigo)) : visibles();
    const porAuditor = new Map();
    const sinOrigen = [];
    for (const f of lista) {
      const uid = origen.get(f.codigo)?.auditorId;
      if (uid && ctx.auditores.some((a) => a.uid === uid)) (porAuditor.get(uid) ?? porAuditor.set(uid, []).get(uid)).push(f.codigo);
      else sinOrigen.push(f.codigo);
    }
    if (!porAuditor.size) return avisar("Ninguna de estas correcciones tiene un auditor original activo: asígnalas con «A un auditor» o «Repartir entre varios».");
    const reparto = [...porAuditor].map(([auditorId, codigos]) => ({ auditorId, codigos }));
    const ok = await confirmar(
      `Asignar ${lista.length - sinOrigen.length} corrección(es) a su auditor original`,
      `${reparto.map((x) => `${ctx.nombre(x.auditorId)}: ${x.codigos.length}`).join(" · ")}${sinOrigen.length ? `. ${sinOrigen.length} sin auditor original quedan en la bandeja.` : "."}`,
      { textoAceptar: "Asignar" });
    if (!ok) return;
    btn.disabled = true;
    try {
      const r = await asignarFormularios({ reparto, nota: "Corrección: al auditor del formulario principal" });
      avisar(`Listo: ${r.formularios} corrección(es) asignadas — ${reparto.map((x) => `${ctx.nombre(x.auditorId)} (${x.codigos.length})`).join(", ")}.`, "ok");
      await render(contenedor, ctx);
    } catch (err) {
      avisar(textoError(err));
      btn.disabled = false;
    }
  });

  pintarTodo();
  mejorarTabla($("#filas").closest("table"), { id: "asignar" });
}
