/** Convierte una fecha de Postgres (ISO 8601, o ya-número, o null) a ms epoch. */
export function aMs(valor) {
  if (valor == null) return null;
  if (typeof valor === "number") return valor;
  const ms = Date.parse(valor);
  return Number.isNaN(ms) ? null : ms;
}

export function formatearFechaHora(ms) {
  if (ms == null) return "—";
  return new Date(ms).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" });
}

export function formatearHoras(horas) {
  if (horas == null) return "—";
  return `${horas.toFixed(1)} h`;
}

export function mostrarMensaje(elemento, texto, tipo = "error") {
  elemento.textContent = texto;
  elemento.className = `mensaje mensaje-${tipo === "error" ? "error" : "ok"}`;
  elemento.classList.remove("oculto");
}

export function ocultarMensaje(elemento) {
  elemento.classList.add("oculto");
}

/** Texto legible de cualquier error lanzado por api.js o por el SDK de Supabase. */
export function textoError(err) {
  return err?.message || "Ocurrió un error inesperado.";
}

const CLASES_BADGE = {
  activa: "badge-activa",
  en_curso: "badge-activa",
  pendiente: "badge-pendiente",
  pausado: "badge-pausada",
  finalizado: "badge-finalizada",
  pausada: "badge-pausada",
  finalizada: "badge-finalizada",
  descartada: "badge-descartada",
};

/** @param {string} estado  @param {string} [etiqueta] texto a mostrar si no es el propio estado */
export function badgeEstado(estado, etiqueta) {
  const clase = CLASES_BADGE[estado] || "badge-finalizada";
  if (etiqueta) return `<span class="badge ${clase}">${esc(etiqueta)}</span>`;
  return `<span class="badge ${clase}">${esc(String(estado).replace("_", " "))}</span>`;
}

/**
 * Escapa texto antes de meterlo en `innerHTML`. Todo lo que viene de la
 * base de datos o del export de Sytex (nombres de proyecto, motivos,
 * nombres de personas) pasa por aquí: sin esto, un texto con "<" rompe la
 * tabla, y uno malicioso podría ejecutar código en el navegador de quien
 * lo vea.
 */
export function esc(valor) {
  return String(valor ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Fecha de hoy en formato AAAA-MM-DD, en la zona horaria del navegador. */
export function hoyISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Diálogo modal sencillo (reemplaza `prompt()`): pide uno o varios campos
 * y resuelve con un objeto {nombreCampo: valor}, o null si se cancela.
 *
 * @param {{titulo:string, descripcion?:string, textoAceptar?:string, peligro?:boolean,
 *          campos?: Array<{nombre:string, etiqueta:string, tipo?:"texto"|"textarea"|"select"|"multiselect",
 *                         opciones?:Array<{valor:string, texto:string}>, requerido?:boolean, valor?:any,
 *                         placeholder?:string, ayuda?:string, sugerencias?:string[],
 *                         normalizar?:(valor:string)=>string, validar?:(valor:string)=>string|null}>}} opciones
 * @returns {Promise<Record<string, any>|null>}
 */
export function pedirDatos({ titulo, descripcion = "", textoAceptar = "Aceptar", peligro = false, campos = [] }) {
  return new Promise((resolve) => {
    const dialogo = document.createElement("dialog");
    dialogo.className = "dialogo";
    const htmlCampo = (c) => {
      // Campo hecho por otro módulo (p. ej. fotos): trae su propio HTML y su conexión.
      if (c.tipo === "personalizado") return c.html;
      const id = `dlg_${c.nombre}`;
      let control;
      if (c.tipo === "textarea") {
        control = `<textarea id="${id}" rows="3" placeholder="${esc(c.placeholder)}">${esc(c.valor)}</textarea>`;
      } else if (c.tipo === "select" || c.tipo === "multiselect") {
        const seleccionados = new Set([].concat(c.valor ?? []));
        control = `<select id="${id}" ${c.tipo === "multiselect" ? `multiple size="${Math.min(8, Math.max(3, c.opciones.length))}"` : ""}>
          ${c.tipo === "select" && !c.requerido ? '<option value="">—</option>' : ""}
          ${(() => {
            // Opciones con `grupo` se agrupan (optgroup); `titulo` se ve al pasar el mouse.
            const opcion = (o) => `<option value="${esc(o.valor)}" ${seleccionados.has(o.valor) ? "selected" : ""} ${o.titulo ? `title="${esc(o.titulo)}"` : ""}>${esc(o.texto)}</option>`;
            if (!c.opciones.some((o) => o.grupo)) return c.opciones.map(opcion).join("");
            const grupos = [...new Set(c.opciones.map((o) => o.grupo ?? ""))];
            return grupos.map((g) => `<optgroup label="${esc(g)}">${c.opciones.filter((o) => (o.grupo ?? "") === g).map(opcion).join("")}</optgroup>`).join("");
          })()}
        </select>`;
      } else {
        // `sugerencias`: lista para elegir, pero se puede escribir o pegar otro valor.
        const lista = c.sugerencias?.length
          ? `<datalist id="${id}_lista">${c.sugerencias.map((v) => `<option value="${esc(v)}">`).join("")}</datalist>` : "";
        control = `<input id="${id}" type="text" value="${esc(c.valor)}" placeholder="${esc(c.placeholder)}"
          ${lista ? `list="${id}_lista"` : ""} ${c.tipo === "url" ? 'inputmode="url" autocomplete="off"' : ""}>${lista}`;
      }
      return `<div class="campo" style="margin-bottom:10px"><label for="${id}">${esc(c.etiqueta)}${c.requerido ? " *" : ""}</label>${control}${c.ayuda ? `<span class="muted">${esc(c.ayuda)}</span>` : ""}</div>`;
    };
    dialogo.innerHTML = `
      <form method="dialog">
        <h3 style="margin-bottom:8px">${esc(titulo)}</h3>
        ${descripcion ? `<p class="muted" style="margin-bottom:12px">${esc(descripcion)}</p>` : ""}
        ${campos.map(htmlCampo).join("")}
        <div class="mensaje mensaje-error oculto" data-error></div>
        <div class="acciones-fila" style="justify-content:flex-end;margin-top:6px">
          <button type="button" class="btn" data-cancelar>Cancelar</button>
          <button type="submit" class="btn ${peligro ? "btn-peligro" : "btn-primario"}">${esc(textoAceptar)}</button>
        </div>
      </form>`;
    document.body.appendChild(dialogo);
    for (const c of campos) if (c.tipo === "personalizado") c.conectar?.(dialogo);

    const cerrar = (valor) => {
      dialogo.close();
      dialogo.remove();
      resolve(valor);
    };
    dialogo.querySelector("[data-cancelar]").addEventListener("click", () => cerrar(null));
    dialogo.addEventListener("cancel", (ev) => { ev.preventDefault(); cerrar(null); });
    dialogo.querySelector("form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const resultado = {};
      for (const c of campos) {
        if (c.tipo === "personalizado") continue;
        const el = dialogo.querySelector(`#dlg_${c.nombre}`);
        let valor = c.tipo === "multiselect"
          ? Array.from(el.selectedOptions).map((o) => o.value)
          : el.value.trim();
        if (c.normalizar && typeof valor === "string") valor = c.normalizar(valor);
        const err = dialogo.querySelector("[data-error]");
        if (c.requerido && (valor === "" || (Array.isArray(valor) && valor.length === 0))) {
          err.textContent = `Completa el campo "${c.etiqueta}".`;
          err.classList.remove("oculto");
          return;
        }
        const problema = valor !== "" && c.validar ? c.validar(valor) : null;
        if (problema) {
          err.textContent = problema;
          err.classList.remove("oculto");
          el.focus();
          return;
        }
        resultado[c.nombre] = valor;
      }
      cerrar(resultado);
    });
    dialogo.showModal();
    dialogo.querySelector("input,textarea,select")?.focus();
  });
}

/** Confirmación con el mismo estilo que `pedirDatos` (reemplaza `confirm()`). */
export async function confirmar(titulo, descripcion = "", { textoAceptar = "Confirmar", peligro = false } = {}) {
  return (await pedirDatos({ titulo, descripcion, textoAceptar, peligro })) !== null;
}

/**
 * Aviso flotante que se cierra solo (reemplaza `alert()`, que además está
 * bloqueado en algunos navegadores embebidos).
 */
export function avisar(texto, tipo = "error") {
  let caja = document.getElementById("avisosFlotantes");
  if (!caja) {
    caja = document.createElement("div");
    caja.id = "avisosFlotantes";
    caja.className = "avisos-flotantes";
    document.body.appendChild(caja);
  }
  const el = document.createElement("div");
  el.className = `mensaje mensaje-${tipo === "error" ? "error" : "ok"}`;
  el.setAttribute("role", tipo === "error" ? "alert" : "status");
  el.textContent = texto;
  el.addEventListener("click", () => el.remove());
  caja.appendChild(el);
  setTimeout(() => el.remove(), tipo === "error" ? 8000 : 4000);
}

/** 75 → "1 h 15 min"; 12 → "12 min". */
export function formatearMinutos(min) {
  if (min == null || Number.isNaN(min)) return "—";
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${String(r).padStart(2, "0")} min` : `${h} h`;
}

/** Fecha ISO (AAAA-MM-DD) de hace `dias` días, en hora local. */
export function haceDiasISO(dias) {
  const d = new Date(Date.now() - dias * 86_400_000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Copia texto al portapapeles (con alternativa para navegadores que lo bloquean). */
export async function copiarTexto(texto) {
  try {
    await navigator.clipboard.writeText(texto);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = texto;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}
