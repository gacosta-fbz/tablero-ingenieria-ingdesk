// Gráficos sencillos hechos a mano (sin librerías): barras horizontales y
// columnas por día. Usan las variables de color del tema (claro/oscuro) y
// respetan el tamaño de letra elegido en "Aa Vista". Cada marca tiene su
// tooltip al pasar el mouse; la tabla de al lado es la vista accesible.
import { esc } from "./util.js";

let tip = null;
function tooltip() {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "grafico-tooltip oculto";
    tip.setAttribute("role", "tooltip");
    document.body.appendChild(tip);
  }
  return tip;
}
function mostrarTip(ev, html) {
  const t = tooltip();
  t.innerHTML = html;
  t.classList.remove("oculto");
  const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const x = ev.clientX / zoom, y = ev.clientY / zoom;
  const ancho = t.offsetWidth, alto = t.offsetHeight;
  const maxX = window.innerWidth / zoom - ancho - 8;
  t.style.left = `${Math.max(8, Math.min(maxX, x + 14))}px`;
  t.style.top = `${y - alto - 12 < 8 ? y + 18 : y - alto - 12}px`;
}
const ocultarTip = () => tip?.classList.add("oculto");

let vigilando = false;
function conectarTips(raiz, detalles) {
  ocultarTip();
  if (!vigilando) {
    // Si el gráfico se repinta bajo el mouse, "mouseleave" no llega: se oculta al moverse fuera.
    vigilando = true;
    document.addEventListener("mousemove", (ev) => { if (!ev.target.closest?.("[data-tip]")) ocultarTip(); });
    window.addEventListener("scroll", ocultarTip, true);
  }
  raiz.querySelectorAll("[data-tip]").forEach((el) => {
    const html = detalles[Number(el.dataset.tip)];
    if (!html) return;
    el.addEventListener("mousemove", (ev) => mostrarTip(ev, html));
    el.addEventListener("mouseleave", ocultarTip);
    el.addEventListener("focus", (ev) => { const r = el.getBoundingClientRect(); mostrarTip({ clientX: r.right, clientY: r.top }, html); });
    el.addEventListener("blur", ocultarTip);
  });
}

/** Contenido de un tooltip: título + líneas "Etiqueta: valor". */
export function htmlTip(titulo, lineas) {
  return `<div class="tt-titulo">${esc(titulo)}</div>${lineas.filter(Boolean).map(([e, v]) =>
    `<div class="tt-linea"><span>${esc(e)}</span><strong>${esc(v)}</strong></div>`).join("")}`;
}

/**
 * Barras horizontales, una por fila, ordenadas como vengan.
 * @param {HTMLElement} el
 * @param {{ filas: Array<{ etiqueta, valor:number|null, texto:string, tenue?:boolean, nota?:string, tip?:string }>,
 *           referencia?: { valor:number, etiqueta:string }, max?:number, vacio?:string }} o
 *   tenue: se pinta suave (p. ej. muestra pequeña) y `nota` va bajo el nombre.
 */
export function barrasHorizontales(el, { filas, referencia = null, max = null, vacio = "Sin datos en este periodo." }) {
  const conValor = filas.filter((f) => f.valor != null);
  if (!filas.length) { el.innerHTML = `<p class="muted">${esc(vacio)}</p>`; return; }
  const tope = Math.max(1, max ?? 0, referencia?.valor ?? 0, ...conValor.map((f) => f.valor)) * 1.05;
  const pos = (v) => `${Math.max(0, Math.min(100, (v / tope) * 100))}%`;
  const detalles = filas.map((f) => f.tip ?? null);
  el.innerHTML = `
    <div class="g-barras">
      ${filas.map((f, i) => `
        <div class="g-fila" ${f.id ? `data-uid="${esc(f.id)}"` : ""} ${f.tip ? `data-tip="${i}" tabindex="0"` : ""}>
          <div class="g-etiqueta">${esc(f.etiqueta)}${f.nota ? `<span class="muted">${esc(f.nota)}</span>` : ""}</div>
          <div class="g-pista">
            ${!f.valor ? "" : `<div class="g-barra ${f.tenue ? "tenue" : ""}" style="width:${pos(f.valor)}"></div>`}
            ${referencia ? `<div class="g-referencia" style="left:${pos(referencia.valor)}"></div>` : ""}
          </div>
          <div class="g-valor">${esc(f.texto)}</div>
        </div>`).join("")}
      ${referencia ? `<div class="g-fila g-pie"><div></div><div class="g-pista sin-fondo">
        <span class="g-ref-texto" style="left:${pos(referencia.valor)}">${esc(referencia.etiqueta)}</span></div><div></div></div>` : ""}
    </div>`;
  conectarTips(el, detalles);
}

/**
 * Columnas (p. ej. por día), de izquierda a derecha en el orden dado.
 * @param {{ columnas: Array<{ etiqueta, valor:number, tip?:string }>, alto?:number, vacio?:string }} o
 */
export function columnas(el, { columnas: cols, alto = 180, vacio = "Sin datos en este periodo." }) {
  if (!cols.length || cols.every((c) => !c.valor)) { el.innerHTML = `<p class="muted">${esc(vacio)}</p>`; return; }
  const maxV = Math.max(...cols.map((c) => c.valor));
  const paso = maxV <= 5 ? 1 : maxV <= 10 ? 2 : maxV <= 25 ? 5 : maxV <= 50 ? 10 : Math.ceil(maxV / 5 / 10) * 10;
  const tope = Math.ceil(maxV / paso) * paso || 1;
  const ticks = [];
  for (let v = 0; v <= tope; v += paso) ticks.push(v);
  const detalles = cols.map((c) => c.tip ?? null);
  const idxMax = cols.findIndex((c) => c.valor === maxV);
  el.innerHTML = `
    <div class="g-columnas" style="--alto:${alto}px">
      <div class="g-eje">${ticks.slice().reverse().map((v) => `<span style="bottom:${(v / tope) * 100}%">${v}</span>`).join("")}</div>
      <div class="g-area">
        ${ticks.map((v) => `<div class="g-grilla" style="bottom:${(v / tope) * 100}%"></div>`).join("")}
        <div class="g-cols" style="grid-template-columns:repeat(${cols.length},1fr)">
          ${cols.map((c, i) => `
            <div class="g-col" ${c.tip ? `data-tip="${i}" tabindex="0"` : ""}>
              <div class="g-col-barra" style="height:${(c.valor / tope) * 100}%">${i === idxMax || i === cols.length - 1 ? `<span class="g-col-valor">${c.valor}</span>` : ""}</div>
            </div>`).join("")}
        </div>
      </div>
      <div></div>
      <div class="g-cols g-col-etiquetas" style="grid-template-columns:repeat(${cols.length},1fr)">
        ${cols.map((c, i) => `<span>${cols.length > 16 && i % Math.ceil(cols.length / 10) && i !== cols.length - 1 ? "" : esc(c.etiqueta)}</span>`).join("")}
      </div>
    </div>`;
  conectarTips(el, detalles);
}
