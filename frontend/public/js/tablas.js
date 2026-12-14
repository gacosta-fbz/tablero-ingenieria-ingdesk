// Tablas configurables: ordenar con clic en el encabezado y elegir qué
// columnas se ven. Se monta una vez sobre una <table> ya dibujada; cuando la
// vista vuelve a pintar el <tbody>, el orden se reaplica solo.
//
// Convenciones en el HTML de cada vista:
//   * La columna de selección (un <th> con un checkbox) y la primera columna
//     con título no se pueden ocultar.
//   * <th data-oculta> = columna oculta por defecto (la persona la puede mostrar).
//   * <th data-sin-orden> = no se ordena por esa columna.
//   * <td data-orden="123"> = valor para ordenar (fechas en ms, minutos…);
//     si no está, se ordena por el texto de la celda.
// Lo elegido se guarda en este navegador, por tabla.

const PREFIJO = "ingdesk.tabla.";
let contadorTablas = 0;

function leer(id) {
  try {
    return JSON.parse(localStorage.getItem(PREFIJO + id) || "null");
  } catch {
    return null;
  }
}
function guardar(id, estado) {
  try {
    localStorage.setItem(PREFIJO + id, JSON.stringify(estado));
  } catch {
    /* sin almacenamiento: vale para esta visita */
  }
}

const comparador = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

function valorCelda(td) {
  if (!td) return "";
  const v = td.dataset.orden;
  if (v !== undefined && v !== "" && !Number.isNaN(Number(v))) return Number(v);
  return (v ?? td.textContent).trim();
}

function comparar(a, b) {
  const vacioA = a === "" || a === "—", vacioB = b === "" || b === "—";
  if (vacioA || vacioB) return vacioA === vacioB ? 0 : vacioA ? 1 : -1; // vacíos al final
  if (typeof a === "number" && typeof b === "number") return a - b;
  return comparador.compare(String(a), String(b));
}

/**
 * @param {HTMLTableElement} tabla
 * @param {{ id: string, herramientasEn?: HTMLElement }} opciones
 *   id: nombre estable para recordar la configuración;
 *   herramientasEn: dónde poner el botón «Columnas» (por defecto, al final de la cabecera
 *   de su tarjeta, arriba a la derecha junto a los demás filtros; si no hay cabecera, encima de la tabla).
 */
export function mejorarTabla(tabla, { id, herramientasEn = null } = {}) {
  if (!tabla?.tHead?.rows[0] || tabla.dataset.mejorada) return null;
  tabla.dataset.mejorada = "1";
  const clase = `tabla-cfg-${++contadorTablas}`;
  tabla.classList.add(clase);

  const ths = [...tabla.tHead.rows[0].cells];
  const columnas = ths.map((th, i) => ({
    i, th,
    titulo: th.textContent.trim(),
    seleccion: !!th.querySelector("input"),
  }));
  const fija = columnas.find((c) => !c.seleccion && c.titulo);
  const configurables = columnas.filter((c) => !c.seleccion && c.titulo && c !== fija);

  const guardado = leer(id);
  const estado = {
    ocultas: guardado?.ocultas ?? configurables.filter((c) => c.th.hasAttribute("data-oculta")).map((c) => c.titulo),
    orden: guardado?.orden ?? null, // { titulo, dir: 1 | -1 }
  };
  const persistir = () => guardar(id, estado);

  // --- Columnas visibles: una regla CSS por columna oculta ---
  const estilo = document.createElement("style");
  tabla.before(estilo);
  const aplicarOcultas = () => {
    const indices = configurables.filter((c) => estado.ocultas.includes(c.titulo)).map((c) => c.i + 1);
    estilo.textContent = indices.map((n) => `table.${clase} > * > tr > :nth-child(${n}){display:none}`).join("\n");
  };

  // --- Orden por columna ---
  const tbody = tabla.tBodies[0];
  let ordenando = false;
  const ordenar = () => {
    const filas = [...tbody.rows];
    // Recuerda el orden en que la vista las pintó, para poder volver a él.
    filas.forEach((tr, n) => { if (tr.dataset.pos === undefined) tr.dataset.pos = String(n); });
    const col = estado.orden ? columnas.find((c) => c.titulo === estado.orden.titulo) : null;
    const datos = filas.filter((tr) => tr.cells.length === ths.length);
    if (datos.length < 2) return;
    const clave = col
      ? (tr) => valorCelda(tr.cells[col.i])
      : (tr) => Number(tr.dataset.pos);
    const dir = col ? estado.orden.dir : 1;
    const ordenadas = datos
      .map((tr) => ({ tr, v: clave(tr), p: Number(tr.dataset.pos) }))
      .sort((a, b) => (comparar(a.v, b.v) * dir) || a.p - b.p);
    ordenando = true;
    const resto = filas.filter((tr) => tr.cells.length !== ths.length);
    for (const { tr } of ordenadas) tbody.appendChild(tr);
    for (const tr of resto) tbody.appendChild(tr);
    observador.takeRecords();
    ordenando = false;
  };
  const observador = new MutationObserver(() => { if (!ordenando) ordenar(); });
  observador.observe(tbody, { childList: true });

  const pintarEncabezados = () => {
    for (const c of columnas) {
      if (c.seleccion || !c.titulo || c.th.hasAttribute("data-sin-orden")) continue;
      c.th.dataset.ordenable = "1";
      const activa = estado.orden?.titulo === c.titulo;
      c.th.classList.toggle("ordenada", activa);
      c.th.setAttribute("aria-sort", activa ? (estado.orden.dir === 1 ? "ascending" : "descending") : "none");
      let flecha = c.th.querySelector(".flecha");
      if (!flecha) {
        flecha = document.createElement("span");
        flecha.className = "flecha";
        c.th.appendChild(flecha);
      }
      flecha.textContent = activa ? (estado.orden.dir === 1 ? "▲" : "▼") : "↕";
    }
  };

  tabla.tHead.addEventListener("click", (ev) => {
    const th = ev.target.closest("th[data-ordenable]");
    if (!th || ev.target.closest("input,button")) return;
    const titulo = columnas.find((c) => c.th === th).titulo;
    // Clic 1: ascendente · clic 2: descendente · clic 3: orden original.
    if (estado.orden?.titulo !== titulo) estado.orden = { titulo, dir: 1 };
    else if (estado.orden.dir === 1) estado.orden = { titulo, dir: -1 };
    else estado.orden = null;
    persistir();
    pintarEncabezados();
    ordenar();
  });

  // --- Menú «Columnas» ---
  if (configurables.length) {
    const menu = document.createElement("details");
    menu.className = "menu-columnas";
    menu.innerHTML = `<summary class="btn btn-sm" title="Elegir qué columnas ver">☰ Columnas</summary>
      <div class="menu-flotante">
        <div class="menu-titulo">Columnas visibles</div>
        ${configurables.map((c) => `<label><input type="checkbox" data-col="${c.i}"> ${c.titulo.replace(/[<>&"]/g, "")}</label>`).join("")}
        <div class="acciones-fila" style="margin-top:8px">
          <button class="btn btn-sm" data-restablecer>Restablecer tabla</button>
        </div>
      </div>`;
    const pintarMenu = () => menu.querySelectorAll("[data-col]").forEach((cb) => {
      cb.checked = !estado.ocultas.includes(columnas[Number(cb.dataset.col)].titulo);
    });
    menu.addEventListener("change", (ev) => {
      const cb = ev.target.closest("[data-col]");
      if (!cb) return;
      const titulo = columnas[Number(cb.dataset.col)].titulo;
      estado.ocultas = cb.checked ? estado.ocultas.filter((t) => t !== titulo) : [...estado.ocultas, titulo];
      persistir();
      aplicarOcultas();
    });
    menu.querySelector("[data-restablecer]").addEventListener("click", (ev) => {
      ev.preventDefault();
      estado.ocultas = configurables.filter((c) => c.th.hasAttribute("data-oculta")).map((c) => c.titulo);
      estado.orden = null;
      persistir();
      aplicarOcultas();
      pintarMenu();
      pintarEncabezados();
      ordenar();
    });
    menu.addEventListener("toggle", pintarMenu);
    document.addEventListener("click", (ev) => { if (menu.open && !menu.contains(ev.target)) menu.open = false; });
    pintarMenu();

    const cabecera = tabla.closest(".card")?.querySelector(":scope > .cabecera-card");
    const destino = herramientasEn
      ?? (cabecera ? [...cabecera.children].filter((c) => c.classList.contains("acciones-fila")).at(-1) ?? cabecera : null);
    if (destino) {
      destino.appendChild(menu);
    } else {
      const barra = document.createElement("div");
      barra.className = "herramientas-tabla";
      barra.appendChild(menu);
      (tabla.closest(".tabla-alta, .tabla-scroll") ?? tabla).before(barra);
    }
  }

  aplicarOcultas();
  pintarEncabezados();
  ordenar();
  return { reordenar: ordenar };
}
