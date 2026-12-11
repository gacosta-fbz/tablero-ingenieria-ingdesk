// Filtro de selección múltiple: un botón que abre una lista; al hacer clic en
// una opción se marca con ✔ (o se desmarca). «Limpiar selección» quita todo.
// Sin nada marcado = se muestra todo.

const escapar = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * @param {object} o
 * @param {string} o.etiqueta  p. ej. "Estado"
 * @param {Array<{valor: string, texto: string, grupo?: string}>} o.opciones
 * @param {Iterable<string>} [o.seleccion]  valores marcados al inicio
 * @param {(valores: string[]) => void} o.alCambiar
 * @param {string} [o.textoTodos]  lo que dice el botón sin selección
 * @returns {HTMLElement & { valores: () => string[], limpiar: () => void }}
 */
export function crearSelectorMultiple({ etiqueta, opciones, seleccion = [], alCambiar, textoTodos = "Todos" }) {
  const elegidos = new Set([...seleccion].filter((v) => opciones.some((o) => o.valor === v)));
  const raiz = document.createElement("details");
  raiz.className = "multi";
  const conBuscador = opciones.length > 8;
  raiz.innerHTML = `
    <summary class="btn btn-sm multi-boton" aria-haspopup="listbox"></summary>
    <div class="menu-flotante multi-menu" role="listbox" aria-multiselectable="true" aria-label="${escapar(etiqueta)}">
      ${conBuscador ? `<input type="search" class="multi-buscar" placeholder="Buscar ${escapar(etiqueta.toLowerCase())}…">` : ""}
      <div class="multi-lista"></div>
      <div class="multi-pie">
        <span class="muted" data-conteo></span>
        <button class="btn btn-sm" data-limpiar>Limpiar selección</button>
      </div>
    </div>`;
  const boton = raiz.querySelector("summary");
  const lista = raiz.querySelector(".multi-lista");
  const buscar = raiz.querySelector(".multi-buscar");

  const pintarBoton = () => {
    const textos = opciones.filter((o) => elegidos.has(o.valor)).map((o) => o.texto);
    const resumen = textos.length === 0 ? textoTodos : textos.length <= 2 ? textos.join(", ") : `${textos.length} seleccionados`;
    boton.innerHTML = `${escapar(etiqueta)}: <strong>${escapar(resumen)}</strong> ▾`;
    boton.classList.toggle("multi-activo", textos.length > 0);
    boton.title = textos.length ? textos.join("\n") : `${etiqueta}: ${textoTodos}`;
    raiz.querySelector("[data-conteo]").textContent = textos.length ? `${textos.length} de ${opciones.length}` : "Sin selección: se ve todo";
  };

  const pintarLista = () => {
    const filtro = (buscar?.value ?? "").trim().toLowerCase();
    let grupoActual = null;
    lista.innerHTML = opciones
      .filter((o) => !filtro || o.texto.toLowerCase().includes(filtro))
      .map((o) => {
        const cabecera = o.grupo && o.grupo !== grupoActual ? `<div class="multi-grupo">${escapar(o.grupo)}</div>` : "";
        grupoActual = o.grupo ?? grupoActual;
        const si = elegidos.has(o.valor);
        return `${cabecera}<button type="button" class="multi-opcion ${si ? "marcada" : ""}" role="option" aria-selected="${si}" data-valor="${escapar(o.valor)}">
          <span class="multi-check">${si ? "✔" : ""}</span><span>${escapar(o.texto)}</span></button>`;
      }).join("") || '<p class="muted" style="padding:6px">Sin coincidencias.</p>';
  };

  const cambio = () => {
    pintarBoton();
    pintarLista();
    alCambiar([...elegidos]);
  };

  lista.addEventListener("click", (ev) => {
    const b = ev.target.closest(".multi-opcion");
    if (!b) return;
    ev.preventDefault();
    const v = b.dataset.valor;
    if (elegidos.has(v)) elegidos.delete(v); else elegidos.add(v);
    cambio();
  });
  raiz.querySelector("[data-limpiar]").addEventListener("click", (ev) => {
    ev.preventDefault();
    if (elegidos.size === 0) return;
    elegidos.clear();
    cambio();
  });
  buscar?.addEventListener("input", pintarLista);
  raiz.addEventListener("toggle", () => { if (raiz.open) { pintarLista(); buscar?.focus(); } });
  // composedPath: la opción pulsada ya se repintó (no está en el DOM), pero el clic sí pasó por el selector.
  document.addEventListener("click", (ev) => { if (raiz.open && !ev.composedPath().includes(raiz)) raiz.open = false; });
  raiz.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { raiz.open = false; boton.focus(); } });

  raiz.valores = () => [...elegidos];
  raiz.limpiar = () => { elegidos.clear(); pintarBoton(); pintarLista(); };
  pintarBoton();
  pintarLista();
  return raiz;
}
