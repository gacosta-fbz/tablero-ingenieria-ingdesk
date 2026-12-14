// Configuración (coordinación de Auditoría): tiempos por plantilla, horarios
// por país, pausas y Telegram. Ver 0005_configuracion.sql.
import {
  actualizarSlaPlantilla, listarFormulariosCerradosDesde, obtenerAjustes, guardarAjustes, guardarPrioridadReparto,
  listarHorarios, guardarHorario, listarTelegramChats, guardarTelegramChat,
  listarCategoriasNovedad, guardarCategoriaNovedad,
} from "../api.js";
import { esc, textoError, avisar, haceDiasISO, formatearFechaHora, aMs, pedirDatos } from "../util.js";
import { tiemposRealesPorPlantilla } from "../domain/auditoria.js";
import {
  DIAS_SEMANA, validarHorario, convertirHora, horarioEnZona, resumenHorario, diferenciaHoras, fechaEnZona,
} from "../domain/horarios.js";
import { cargarContexto, plantillaCorta, ETIQUETA_BLOQUE } from "./auditoria/contexto.js";

const DIAS_MEDICION = 30;
const TEMAS_TELEGRAM = [
  "Instalaciones y Traslados", "Mantenimientos", "Planta Externa", "Escalar SST", "Novedades de Simazo", "General",
];
const HORARIO_BASE = {
  dias: {
    1: { inicio: "07:00", fin: "16:30" }, 2: { inicio: "07:00", fin: "16:30" }, 3: { inicio: "07:00", fin: "16:30" },
    4: { inicio: "07:00", fin: "16:30" }, 5: { inicio: "07:00", fin: "16:00" }, 6: null, 7: null,
  },
  almuerzoInicio: "12:00", almuerzoFin: "13:00",
};
const ZONA_NAVEGADOR = Intl.DateTimeFormat().resolvedOptions().timeZone;
const norm = (s) => String(s ?? "").trim().toLowerCase();

let seccionActual = "plantillas";
let zonaVista = ZONA_NAVEGADOR;

export async function render(contenedor, yo) {
  const ctx = await cargarContexto(yo);
  const secciones = [
    { id: "plantillas", texto: "Tiempos por plantilla", pintar: pintarPlantillas },
    { id: "horarios", texto: "Horarios por país", pintar: pintarHorarios },
    { id: "reparto", texto: "Reparto", pintar: pintarReparto },
    { id: "pausas", texto: "Pausas", pintar: pintarPausas },
    { id: "novedades", texto: "Tipos de novedad", pintar: pintarTiposNovedad },
    { id: "telegram", texto: "Telegram", pintar: pintarTelegram },
  ];
  contenedor.innerHTML = `
    <nav class="subtabs">${secciones.map((s) => `
      <div class="subtab ${s.id === seccionActual ? "activa" : ""}" data-id="${s.id}">${esc(s.texto)}</div>`).join("")}
    </nav>
    <div id="subpanel"></div>`;
  const subpanel = contenedor.querySelector("#subpanel");
  const abrir = async (id) => {
    seccionActual = id;
    contenedor.querySelectorAll(".subtab").forEach((t) => t.classList.toggle("activa", t.dataset.id === id));
    const panel = document.createElement("div");
    panel.innerHTML = '<p class="muted">Cargando…</p>';
    subpanel.replaceChildren(panel);
    try {
      await secciones.find((s) => s.id === id).pintar(panel, ctx);
    } catch (err) {
      panel.innerHTML = `<div class="mensaje mensaje-error">${esc(textoError(err))}</div>`;
    }
  };
  contenedor.querySelectorAll(".subtab").forEach((t) => t.addEventListener("click", () => abrir(t.dataset.id)));
  await abrir(seccionActual);
}

// ---------------------------------------------------------------------------
// Tiempos por plantilla
// ---------------------------------------------------------------------------
function pintarPlantillas(contenedor, ctx) {
  contenedor.innerHTML = `
    <div class="card">
      <div class="cabecera-card" style="margin-bottom:4px">
        <h3>Tiempo de revisión por plantilla</h3>
        <button class="btn btn-sm" id="btnMedir">Calcular tiempo real (últimos ${DIAS_MEDICION} días)</button>
      </div>
      <p class="muted" style="margin-bottom:10px">
        Define cuándo una auditoría se ve atrasada y la carga de cada auditor. El tiempo real es la mediana entre cierres
        consecutivos de una misma persona en el día (sin contar huecos de más de 90 min); úsalo como referencia para ajustar.
      </p>
      <div class="tabla-scroll"><table>
        <thead><tr><th>Plantilla</th><th>Bloque</th><th>Corrección</th><th>RE</th><th>Tiempo (min)</th><th>Real medido</th></tr></thead>
        <tbody>${ctx.plantillas.filter((p) => p.tipo === "principal" || p.tipo === "correccion")
          .sort((x, y) => (x.tipo === "correccion") - (y.tipo === "correccion")).map((p) => `
          <tr data-plantilla="${esc(p.plantilla)}">
            <td>${esc(plantillaCorta(p.plantilla))}${p.tipo === "correccion" ? ' <span class="chip">corrección</span>' : ""}<div class="muted" style="font-size:11px">${esc(p.plantilla)}</div></td>
            <td>${esc(ETIQUETA_BLOQUE[p.bloque] ?? "—")}</td>
            <td class="muted">${p.tipo === "correccion"
              ? `Corrige: ${esc(ctx.plantillas.filter((x) => x.plantillaCorreccion === p.plantilla).map((x) => plantillaCorta(x.plantilla)).join(", ") || "—")}`
              : p.plantillaCorreccion ? esc(plantillaCorta(p.plantillaCorreccion)) : "No lleva"}</td>
            <td>${p.admiteRe ? "Sí" : "No"}</td>
            <td><input type="number" min="1" max="600" value="${p.slaMinutos ?? ""}" style="width:70px"> <button class="btn btn-sm" data-guardar>Guardar</button></td>
            <td class="muted" data-real>—</td>
          </tr>`).join("")}
        </tbody>
      </table></div>
      <details style="margin-top:10px"><summary>Otras plantillas que se importan</summary>
        <ul style="margin:6px 0 0 18px">${ctx.plantillas.filter((p) => p.tipo === "re").map((p) =>
          `<li>${esc(p.plantilla)} — <span class="muted">comprobación eléctrica (RE)</span></li>`).join("")}</ul>
      </details>
    </div>`;

  contenedor.querySelectorAll("button[data-guardar]").forEach((b) => b.addEventListener("click", async () => {
    const tr = b.closest("tr");
    const valor = Number(tr.querySelector("input").value);
    if (!Number.isInteger(valor) || valor < 1 || valor > 600) return avisar("El tiempo debe ser un número entero de minutos entre 1 y 600.");
    try {
      await actualizarSlaPlantilla({ plantilla: tr.dataset.plantilla, slaMinutos: valor });
      const p = ctx.porPlantilla.get(tr.dataset.plantilla);
      if (p) p.slaMinutos = valor;
      avisar(`Tiempo de "${plantillaCorta(tr.dataset.plantilla)}" actualizado a ${valor} min.`, "ok");
    } catch (err) {
      avisar(textoError(err));
    }
  }));

  contenedor.querySelector("#btnMedir").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    btn.textContent = "Calculando…";
    try {
      const forms = await listarFormulariosCerradosDesde(`${haceDiasISO(DIAS_MEDICION)}T00:00:00`);
      const reales = tiemposRealesPorPlantilla(forms);
      contenedor.querySelectorAll("tr[data-plantilla]").forEach((tr) => {
        const r = reales[tr.dataset.plantilla];
        tr.querySelector("[data-real]").innerHTML = r
          ? `<strong>${r.mediana} min</strong> <span class="muted">(${r.muestras} cierres)</span> <button class="btn btn-sm" data-usar="${r.mediana}">Usar</button>`
          : '<span class="muted">Pocos datos</span>';
      });
      contenedor.querySelectorAll("button[data-usar]").forEach((b) => b.addEventListener("click", () => {
        b.closest("tr").querySelector("input").value = b.dataset.usar;
      }));
      btn.textContent = `Recalcular (${forms.length} formularios cerrados)`;
    } catch (err) {
      avisar(textoError(err));
      btn.textContent = `Calcular tiempo real (últimos ${DIAS_MEDICION} días)`;
    } finally {
      btn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------------------
// Horarios por país
// ---------------------------------------------------------------------------
function zonasDisponibles() {
  try { return Intl.supportedValuesOf("timeZone"); } catch { return ["America/Bogota", "America/Argentina/Buenos_Aires"]; }
}

function textoDiferencia(horas) {
  if (horas === 0) return "misma hora que la vista";
  const abs = Math.abs(horas);
  return `${horas > 0 ? "+" : "−"}${Number.isInteger(abs) ? abs : abs.toFixed(1)} h respecto a la vista`;
}

function textoLocal(r) {
  if (!r) return "";
  return `${r.hhmm}${r.dias ? ` <span class="muted">(${r.dias > 0 ? "día siguiente" : "día anterior"})</span>` : ""}`;
}

async function pintarHorarios(contenedor, ctx) {
  const horarios = await listarHorarios();
  const miPais = ctx.yo.pais ?? "";
  const tengoHorario = horarios.some((h) => norm(h.pais) === norm(miPais));
  const lista = tengoHorario || !miPais
    ? horarios
    : [...horarios, { pais: miPais.trim(), zonaHoraria: ZONA_NAVEGADOR, ...structuredClone(HORARIO_BASE), nuevo: true }];
  // Mi país primero.
  lista.sort((a, b) => (norm(b.pais) === norm(miPais)) - (norm(a.pais) === norm(miPais)) || a.pais.localeCompare(b.pais));
  const zonasVista = [...new Set([ZONA_NAVEGADOR, ...horarios.map((h) => h.zonaHoraria)])];
  if (!zonasVista.includes(zonaVista)) zonaVista = ZONA_NAVEGADOR;
  const miembros = (pais) => ctx.colaboradores.filter((c) => c.activo && norm(c.pais) === norm(pais));

  contenedor.innerHTML = `
    <div class="card">
      <div class="cabecera-card" style="margin-bottom:6px">
        <div>
          <h3>Horarios por país</h3>
          <p class="muted">Cada coordinador ajusta el horario de su país (${esc(miPais || "sin país en tu perfil")}); los demás se ven aquí para coordinar.
          Las horas se guardan en la zona del país; la columna de la derecha las muestra en la zona que elijas.</p>
        </div>
        <label class="campo" style="min-width:240px"><span>Ver las horas en</span>
          <select id="zonaVista">${zonasVista.map((z) => `<option value="${esc(z)}" ${z === zonaVista ? "selected" : ""}>${esc(z)}${z === ZONA_NAVEGADOR ? " (tu equipo)" : ""}</option>`).join("")}</select>
        </label>
      </div>
    </div>
    <datalist id="zonasHorarias">${zonasDisponibles().map((z) => `<option value="${esc(z)}">`).join("")}</datalist>
    ${lista.map((h, i) => {
      const mio = norm(h.pais) === norm(miPais);
      const gente = miembros(h.pais);
      return `
      <div class="card" data-i="${i}">
        <div class="cabecera-card">
          <div>
            <h3>${esc(h.pais)} ${mio ? '<span class="chip">tu país</span>' : ""} ${h.nuevo ? '<span class="chip">sin guardar</span>' : ""}</h3>
            <p class="muted" data-resumen></p>
          </div>
          <div class="muted" style="text-align:right">
            ${gente.length} persona(s) activa(s)${gente.length ? `: ${esc(gente.slice(0, 6).map((c) => c.nombre.split(" ")[0]).join(", "))}${gente.length > 6 ? "…" : ""}` : ""}
            ${h.actualizadoEn ? `<div>Actualizado ${esc(formatearFechaHora(aMs(h.actualizadoEn)))}${h.actualizadoPor ? ` por ${esc(ctx.nombre(h.actualizadoPor))}` : ""}</div>` : ""}
          </div>
        </div>
        <div class="form-fila">
          <label class="campo"><span>Zona horaria</span>
            <input data-zona list="zonasHorarias" value="${esc(h.zonaHoraria)}" ${mio ? "" : "disabled"} style="min-width:260px"></label>
          <label class="campo"><span>Almuerzo desde</span><input type="time" data-alm-ini value="${esc(h.almuerzoInicio)}" ${mio ? "" : "disabled"}></label>
          <label class="campo"><span>hasta</span><input type="time" data-alm-fin value="${esc(h.almuerzoFin)}" ${mio ? "" : "disabled"}></label>
        </div>
        <div class="tabla-scroll"><table>
          <thead><tr><th>Día</th><th>Trabaja</th><th>Inicio</th><th>Fin</th><th>En la zona de la vista</th></tr></thead>
          <tbody>${DIAS_SEMANA.map(({ n, nombre }) => {
            const t = h.dias?.[n];
            return `<tr data-dia="${n}">
              <td>${nombre}</td>
              <td><input type="checkbox" data-trabaja ${t ? "checked" : ""} ${mio ? "" : "disabled"}></td>
              <td><input type="time" data-ini value="${esc(t?.inicio ?? "07:00")}" ${mio && t ? "" : "disabled"}></td>
              <td><input type="time" data-fin value="${esc(t?.fin ?? "16:30")}" ${mio && t ? "" : "disabled"}></td>
              <td data-local></td>
            </tr>`;
          }).join("")}</tbody>
        </table></div>
        ${mio ? `<div class="acciones-fila" style="margin-top:10px">
          <button class="btn btn-primario" data-guardar-horario>Guardar horario de ${esc(h.pais)}</button>
          <span class="muted" data-errores></span></div>` : ""}
      </div>`;
    }).join("")}`;

  const leer = (card, h) => {
    const dias = {};
    card.querySelectorAll("tr[data-dia]").forEach((tr) => {
      dias[tr.dataset.dia] = tr.querySelector("[data-trabaja]").checked
        ? { inicio: tr.querySelector("[data-ini]").value, fin: tr.querySelector("[data-fin]").value }
        : null;
    });
    return {
      pais: h.pais,
      zonaHoraria: card.querySelector("[data-zona]").value.trim(),
      dias,
      almuerzoInicio: card.querySelector("[data-alm-ini]").value,
      almuerzoFin: card.querySelector("[data-alm-fin]").value,
    };
  };

  const refrescar = (card, h) => {
    const actual = leer(card, h);
    const zonaOk = zonasDisponibles().includes(actual.zonaHoraria) || actual.zonaHoraria === h.zonaHoraria;
    let resumen = `${resumenHorario(actual.dias)}${actual.almuerzoInicio ? ` · almuerzo ${actual.almuerzoInicio}–${actual.almuerzoFin}` : ""} · ${actual.zonaHoraria}`;
    if (zonaOk) {
      try {
        resumen += ` (${textoDiferencia(diferenciaHoras(zonaVista, actual.zonaHoraria))})`;
        const filas = horarioEnZona(actual, zonaVista);
        card.querySelectorAll("tr[data-dia]").forEach((tr) => {
          const f = filas.find((x) => String(x.n) === tr.dataset.dia);
          tr.querySelector("[data-local]").innerHTML = f?.inicio ? `${textoLocal(f.inicioLocal)} – ${textoLocal(f.finLocal)}` : '<span class="muted">—</span>';
        });
      } catch { /* zona a medio escribir */ }
    }
    if (actual.almuerzoInicio && zonaOk) {
      try {
        const hoy = fechaEnZona(Date.now(), actual.zonaHoraria);
        const a = convertirHora(actual.almuerzoInicio, actual.zonaHoraria, zonaVista, hoy);
        const b = convertirHora(actual.almuerzoFin, actual.zonaHoraria, zonaVista, hoy);
        if (a && b && actual.zonaHoraria !== zonaVista) resumen += ` · almuerzo en la vista ${a.hhmm}–${b.hhmm}`;
      } catch { /* nada */ }
    }
    card.querySelector("[data-resumen]").textContent = resumen;
    const errores = card.querySelector("[data-errores]");
    if (errores) {
      const lista = validarHorario(actual);
      if (!zonaOk) lista.unshift("Zona horaria desconocida.");
      errores.textContent = lista.join(" ");
      errores.classList.toggle("aviso", lista.length > 0);
    }
  };

  contenedor.querySelectorAll(".card[data-i]").forEach((card) => {
    const h = lista[Number(card.dataset.i)];
    refrescar(card, h);
    card.querySelectorAll("input").forEach((inp) => inp.addEventListener("input", () => {
      if (inp.matches("[data-trabaja]")) {
        const tr = inp.closest("tr");
        tr.querySelectorAll("input[type=time]").forEach((t) => (t.disabled = !inp.checked));
      }
      refrescar(card, h);
    }));
    card.querySelector("[data-guardar-horario]")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      const actual = leer(card, h);
      const errores = validarHorario(actual);
      if (errores.length) return avisar(errores.join(" "));
      btn.disabled = true;
      try {
        await guardarHorario(actual);
        avisar(`Horario de ${h.pais} guardado.`, "ok");
        await pintarHorarios(contenedor, ctx);
      } catch (err) {
        avisar(textoError(err));
        btn.disabled = false;
      }
    });
  });

  contenedor.querySelector("#zonaVista").addEventListener("change", (ev) => {
    zonaVista = ev.target.value;
    contenedor.querySelectorAll(".card[data-i]").forEach((card) => refrescar(card, lista[Number(card.dataset.i)]));
  });
}

// ---------------------------------------------------------------------------
// Reparto
// ---------------------------------------------------------------------------
async function pintarReparto(contenedor) {
  const ajustes = await obtenerAjustes();
  contenedor.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:6px">Sugerencia de reparto</h3>
      <p class="muted" style="margin-bottom:12px">
        En Asignar, «✨ Sugerir reparto» toma de la bandeja del bloque lo prioritario y lo más antiguo y llena la cola de cada auditor disponible
        hasta esta cantidad de minutos de trabajo (o lo que le quede de jornada, si es menos), nivelando la carga. Disponible =
        activo, dentro de su horario y no en almuerzo, y libre o trabajando en ese mismo bloque. El coordinador revisa la
        sugerencia y confirma con «Asignar»: nada se asigna solo.
      </p>
      <div class="form-fila">
        <label class="campo"><span>Cola objetivo por auditor (min)</span>
          <input type="number" id="colaObjetivo" min="10" max="480" value="${ajustes.colaObjetivoMin}" style="width:90px"></label>
        <button class="btn btn-primario" id="btnGuardarCola">Guardar</button>
      </div>
      <p class="muted">Con 60 min, un auditor recibe unas 4 instalaciones (15 min) o 6 TV-Box (10 min). Una cola corta limita lo que
      habría que reasignar si alguien se desconecta; una larga obliga a asignar menos seguido.</p>
    </div>
    <div class="card">
      <h3 style="margin-bottom:6px">Prioridad al asignar</h3>
      <p class="muted" style="margin-bottom:12px">
        Los formularios cuyo <strong>Proyecto</strong> contenga alguno de estos textos salen primero en la bandeja de Asignar,
        en «Tomar los N primeros» y en «✨ Sugerir reparto»; después va lo más antiguo. Separa varios con comas.
        Déjalo vacío para asignar solo por antigüedad.
      </p>
      <div class="form-fila">
        <label class="campo" style="flex:1;min-width:240px"><span>Proyectos prioritarios</span>
          <input type="text" id="prioridad" value="${esc(ajustes.prioridadProyectos ?? "")}" placeholder="Ej.: Sitoc"></label>
        <button class="btn btn-primario" id="btnGuardarPrioridad">Guardar</button>
      </div>
    </div>`;
  contenedor.querySelector("#btnGuardarPrioridad").addEventListener("click", async () => {
    const texto = contenedor.querySelector("#prioridad").value;
    try {
      await guardarPrioridadReparto(texto);
      avisar(texto.trim() ? `Se asignará primero: ${texto.trim()}.` : "Sin prioridad por proyecto: se asigna por antigüedad.", "ok");
    } catch (err) {
      avisar(textoError(err));
    }
  });
  contenedor.querySelector("#btnGuardarCola").addEventListener("click", async () => {
    const valor = Number(contenedor.querySelector("#colaObjetivo").value);
    if (!Number.isInteger(valor) || valor < 10 || valor > 480) return avisar("La cola objetivo debe estar entre 10 y 480 minutos.");
    try {
      const actuales = await obtenerAjustes();
      await guardarAjustes({ ...actuales, colaObjetivoMin: valor });
      avisar(`Cola objetivo: ${valor} min.`, "ok");
    } catch (err) {
      avisar(textoError(err));
    }
  });
}

// ---------------------------------------------------------------------------
// Pausas
// ---------------------------------------------------------------------------
async function pintarPausas(contenedor, ctx) {
  const ajustes = await obtenerAjustes();
  contenedor.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:6px">Pausa activa</h3>
      <p class="muted" style="margin-bottom:12px">
        Es una sugerencia visual, sin límite duro. El tiempo de la pausa se corrige solo con el último cierre del auditor menos el
        tiempo de su plantilla; si la diferencia no supera 10 minutos, no se cuenta como pausa, y se termina sola si aparece un
        cierre antes de que la detenga. <strong>Se pone en marcha en la parte 2</strong>; aquí ya queda guardada la duración.
      </p>
      <div class="form-fila">
        <label class="campo"><span>Duración sugerida (min)</span>
          <input type="number" id="pausaMin" min="5" max="60" value="${ajustes.pausaActivaMin}" style="width:90px"></label>
        <button class="btn btn-primario" id="btnGuardarPausa">Guardar</button>
      </div>
      ${ajustes.actualizadoEn ? `<p class="muted">Última modificación de la configuración: ${esc(formatearFechaHora(aMs(ajustes.actualizadoEn)))}${ajustes.actualizadoPor ? ` por ${esc(ctx.nombre(ajustes.actualizadoPor))}` : ""}.</p>` : ""}
    </div>
    <div class="card">
      <h3 style="margin-bottom:6px">Novedades y desconexión</h3>
      <p class="muted">Reglas acordadas para la parte 2 (todavía no se aplican): avisar antes de una ausencia prolongada; reportar un
      bloqueo de inmediato y actualizarlo cada 30 minutos mientras siga; si hay desconexión total, avisar al coordinador y, si
      pasa de 30 minutos, proponer reasignar lo pendiente; al volver, reportar la novedad con el intervalo sin conexión.</p>
    </div>`;
  contenedor.querySelector("#btnGuardarPausa").addEventListener("click", async () => {
    const valor = Number(contenedor.querySelector("#pausaMin").value);
    if (!Number.isInteger(valor) || valor < 5 || valor > 60) return avisar("La pausa debe estar entre 5 y 60 minutos.");
    try {
      const actuales = await obtenerAjustes();
      await guardarAjustes({ ...actuales, pausaActivaMin: valor });
      avisar(`Pausa activa sugerida: ${valor} min.`, "ok");
    } catch (err) {
      avisar(textoError(err));
    }
  });
}

// ---------------------------------------------------------------------------
// Telegram
// ---------------------------------------------------------------------------
async function pintarTelegram(contenedor, ctx) {
  const [ajustes, chats] = await Promise.all([obtenerAjustes(), listarTelegramChats()]);
  const personas = ctx.colaboradores.filter((c) => c.activo).sort((a, b) => a.nombre.localeCompare(b.nombre));
  const rol = (c) => c.permisos?.coordinadorAuditoria ? "Coordinación" : c.permisos?.apoyoAuditoria ? "Apoyo"
    : c.permisos?.auditor ? "Auditor" : "Interventoría";

  contenedor.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:6px">Grupo "Auditoría" y sus temas</h3>
      <p class="muted" style="margin-bottom:12px">
        Las solicitudes de ayuda y las novedades se enviarán al tema que corresponda. El <strong>token del bot no va aquí</strong>:
        todo lo de esta pantalla lo puede leer el navegador, así que el token se guarda como secreto en Supabase cuando montemos el
        bot (parte 3). Estos IDs no son secretos.
      </p>
      <div class="form-fila">
        <label class="campo"><span>ID del grupo</span><input id="tgGrupo" placeholder="-1001234567890" value="${esc(ajustes.telegramGrupoId)}" style="width:200px"></label>
      </div>
      <div class="form-fila">
        ${TEMAS_TELEGRAM.map((t) => `
          <label class="campo"><span>${esc(t)}</span>
            <input data-tema="${esc(t)}" placeholder="${t === "General" ? "vacío = General" : "ID del tema"}" value="${esc(ajustes.telegramTemas?.[t] ?? "")}" style="width:150px"></label>`).join("")}
      </div>
      <button class="btn btn-primario" id="btnGuardarGrupo">Guardar grupo y temas</button>
      <details style="margin-top:10px"><summary>¿Cómo saco estos IDs?</summary>
        <p class="muted" style="margin-top:6px">En Telegram Web, abre el grupo: el número de la dirección (con "-100" adelante) es el ID
        del grupo. Al abrir un tema, el número que aparece después del ID del grupo es el ID del tema. Cuando el bot esté listo,
        podrá completarlos solo.</p>
      </details>
    </div>
    <div class="card">
      <h3 style="margin-bottom:6px">Chats personales</h3>
      <p class="muted" style="margin-bottom:10px">Para avisar a cada persona cuando se le asigna un paquete, y al coordinador cuando se termina.
      Con el bot, bastará con que cada quien le escriba <code>/start</code>; mientras tanto se pueden poner a mano.</p>
      <div class="tabla-scroll"><table>
        <thead><tr><th>Persona</th><th>Rol</th><th>País</th><th>Chat ID</th></tr></thead>
        <tbody>${personas.map((c) => `
          <tr data-uid="${esc(c.uid)}">
            <td>${esc(c.nombre)}</td><td class="muted">${rol(c)}</td><td class="muted">${esc(c.pais ?? "")}</td>
            <td><input data-chat value="${esc(chats.get(c.uid) ?? "")}" data-original="${esc(chats.get(c.uid) ?? "")}" placeholder="—" style="width:150px"></td>
          </tr>`).join("")}</tbody>
      </table></div>
      <div class="acciones-fila" style="margin-top:10px">
        <button class="btn btn-primario" id="btnGuardarChats">Guardar chats</button>
        <span class="muted" id="chatsCambiados"></span>
      </div>
    </div>`;

  const $ = (s) => contenedor.querySelector(s);
  $("#btnGuardarGrupo").addEventListener("click", async () => {
    const temas = {};
    contenedor.querySelectorAll("[data-tema]").forEach((i) => { if (i.value.trim()) temas[i.dataset.tema] = i.value.trim(); });
    try {
      const actuales = await obtenerAjustes();
      await guardarAjustes({ ...actuales, telegramGrupoId: $("#tgGrupo").value.trim(), telegramTemas: temas });
      avisar("Grupo y temas de Telegram guardados.", "ok");
    } catch (err) {
      avisar(textoError(err));
    }
  });

  const cambiados = () => [...contenedor.querySelectorAll("[data-chat]")].filter((i) => i.value.trim() !== i.dataset.original);
  contenedor.querySelectorAll("[data-chat]").forEach((i) => i.addEventListener("input", () => {
    const n = cambiados().length;
    $("#chatsCambiados").textContent = n ? `${n} cambio(s) sin guardar` : "";
  }));
  $("#btnGuardarChats").addEventListener("click", async (ev) => {
    const lista = cambiados();
    const btn = ev.currentTarget;
    if (!lista.length) return avisar("No hay cambios.", "ok");
    btn.disabled = true;
    let ok = 0;
    for (const i of lista) {
      const tr = i.closest("tr");
      try {
        await guardarTelegramChat({ colaboradorId: tr.dataset.uid, chatId: i.value.trim() });
        i.dataset.original = i.value.trim();
        ok++;
      } catch (err) {
        avisar(`${ctx.nombre(tr.dataset.uid)}: ${textoError(err)}`);
        break;
      }
    }
    btn.disabled = false;
    const n = cambiados().length;
    $("#chatsCambiados").textContent = n ? `${n} cambio(s) sin guardar` : "";
    if (ok) avisar(`${ok} chat(s) guardado(s).`, "ok");
  });
}

// --- Tipos de novedad: lista editable (0014_catalogo_novedades.sql) ---
async function pintarTiposNovedad(contenedor) {
  const lista = await listarCategoriasNovedad({ incluirInactivas: true });
  const categorias = [...new Set(lista.map((c) => c.categoriaTexto))];
  contenedor.innerHTML = `
    <div class="card">
      <div class="cabecera-card">
        <div>
          <h3 style="margin-bottom:6px">Tipos de novedad</h3>
          <p class="muted">Lo que el auditor elige al reportar una novedad. Puedes agregar tipos o categorías nuevas y escribir una
          descripción que le ayude a elegir bien. Un tipo que ya no aplica se <strong>desactiva</strong> (no se borra, para no perder el histórico).</p>
        </div>
        <div class="acciones-fila"><button class="btn btn-primario" id="btnNuevoTipo">+ Nuevo tipo</button></div>
      </div>
      ${categorias.map((cat) => `
        <h4 style="margin:14px 0 6px">${esc(cat)}</h4>
        <div class="tabla-scroll"><table style="table-layout:fixed">
          <colgroup><col style="width:30%"><col><col style="width:110px"><col style="width:210px"></colgroup>
          <thead><tr><th>Tipo</th><th>Descripción</th><th>Estado</th><th data-sin-orden></th></tr></thead>
          <tbody>${lista.filter((c) => c.categoriaTexto === cat).map((c) => `
            <tr class="${c.activo ? "" : "muted"}">
              <td>${esc(c.subcategoria)}</td>
              <td class="muted">${esc(c.descripcion ?? "—")}</td>
              <td>${c.activo ? '<span class="badge badge-activa">Activo</span>' : '<span class="badge badge-finalizada">Inactivo</span>'}</td>
              <td><div class="acciones-fila">
                <button class="btn btn-sm" data-editar="${esc(c.id)}">Editar</button>
                <button class="btn btn-sm" data-alternar="${esc(c.id)}">${c.activo ? "Desactivar" : "Activar"}</button>
              </div></td>
            </tr>`).join("")}</tbody>
        </table></div>`).join("") || '<p class="muted">Aún no hay tipos de novedad.</p>'}
    </div>`;

  const editar = async (actual) => {
    const r = await pedirDatos({
      titulo: actual ? "Editar tipo de novedad" : "Nuevo tipo de novedad",
      descripcion: "Para crear una categoría nueva, escribe su nombre; si ya existe, el tipo se agrega a ella.",
      textoAceptar: "Guardar",
      campos: [
        { nombre: "categoria", etiqueta: "Categoría", requerido: true, valor: actual?.categoriaTexto ?? categorias[0] ?? "", sugerencias: categorias },
        { nombre: "subcategoria", etiqueta: "Tipo de novedad", requerido: true, valor: actual?.subcategoria ?? "" },
        { nombre: "descripcion", etiqueta: "Descripción (qué cubre, ejemplos)", tipo: "textarea", valor: actual?.descripcion ?? "" },
      ],
    });
    if (!r) return;
    try {
      await guardarCategoriaNovedad({ id: actual?.id ?? null, categoria: r.categoria, subcategoria: r.subcategoria,
        descripcion: r.descripcion || null, activo: actual?.activo ?? true, orden: actual?.orden ?? null });
      avisar("Tipo de novedad guardado.", "ok");
      pintarTiposNovedad(contenedor);
    } catch (err) {
      avisar(textoError(err));
    }
  };
  contenedor.querySelector("#btnNuevoTipo").addEventListener("click", () => editar(null));
  contenedor.querySelectorAll("[data-editar]").forEach((b) => b.addEventListener("click", () => editar(lista.find((c) => c.id === b.dataset.editar))));
  contenedor.querySelectorAll("[data-alternar]").forEach((b) => b.addEventListener("click", async () => {
    const c = lista.find((x) => x.id === b.dataset.alternar);
    try {
      await guardarCategoriaNovedad({ ...c, categoria: c.categoriaTexto, activo: !c.activo });
      pintarTiposNovedad(contenedor);
    } catch (err) {
      avisar(textoError(err));
    }
  }));
}
