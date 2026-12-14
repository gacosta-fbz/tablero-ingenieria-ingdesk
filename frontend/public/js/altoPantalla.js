// Aprovecha el alto de la pantalla: la tabla principal de cada vista
// (.tabla-alta) crece hasta el borde inferior de la ventana, y su tarjeta se
// estira hasta ahí aunque tenga pocas filas, para que no quede espacio vacío
// debajo. Se recalcula al cambiar el tamaño de la ventana, al cambiar de
// pestaña, al repintar una vista o al cambiar el tamaño de letra.
//
// Una .tabla-alta con data-alto-fijo conserva su alto (p. ej. los grupos de
// alertas, que son varios en la misma página).

const ALTO_MINIMO = 260; // px: por debajo de esto mejor que la página haga scroll
const MARGEN = 16; // si no hay contenedor con relleno propio

let pendiente = false;

function ajustar() {
  pendiente = false;
  const raiz = document.getElementById("appPantalla");
  if (!raiz || raiz.classList.contains("oculto")) return;
  // Lo que tapan las barras fijas de abajo (en la demo, la barra de prueba).
  const relleno = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
  const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const contenedor = raiz.querySelector(".contenedor");
  const abajo = contenedor ? parseFloat(getComputedStyle(contenedor).paddingBottom) || 0 : MARGEN;
  const limiteBase = window.innerHeight - (relleno + abajo) * zoom;

  const estiradas = new Set();
  for (const caja of raiz.querySelectorAll(".tabla-alta:not([data-alto-fijo])")) {
    if (!caja.offsetParent) continue; // en una pestaña oculta
    const r = caja.getBoundingClientRect();
    // Relación entre píxeles de pantalla y píxeles CSS (cambia con el tamaño de letra).
    const escala = caja.offsetHeight ? r.height / caja.offsetHeight : zoom;
    const card = caja.closest(".card");
    // La tarjeta llega hasta el borde, descontando su propio margen inferior.
    const limite = limiteBase - (card ? parseFloat(getComputedStyle(card).marginBottom) || 0 : 0) * escala;
    // Lo que va debajo de la tabla dentro de su tarjeta (barra de acciones, notas…) y el
    // relleno inferior de la tarjeta. Se suma por partes: la tarjeta puede estar estirada.
    let debajo = 0;
    for (let nodo = caja; nodo && nodo !== card; nodo = nodo.parentElement) {
      for (let el = nodo.nextElementSibling; el; el = el.nextElementSibling) {
        if (!el.offsetParent) continue;
        const st = getComputedStyle(el);
        debajo += el.getBoundingClientRect().height + ((parseFloat(st.marginTop) || 0) + (parseFloat(st.marginBottom) || 0)) * escala;
      }
      if (nodo.parentElement && nodo.parentElement !== card) {
        debajo += (parseFloat(getComputedStyle(nodo.parentElement).paddingBottom) || 0) * escala;
      }
    }
    if (card) debajo += (parseFloat(getComputedStyle(card).paddingBottom) || 0) * escala;
    const disponible = (limite - r.top - debajo) / escala;
    caja.style.maxHeight = `${Math.max(ALTO_MINIMO, Math.floor(disponible))}px`;
    if (card) {
      const c = card.getBoundingClientRect();
      const minimo = (limite - c.top) / escala;
      card.style.minHeight = minimo > ALTO_MINIMO ? `${Math.floor(minimo)}px` : "";
      // Tarjeta en columna: su barra de acciones queda pegada al final de la página aunque haya pocas filas.
      if (!card.classList.contains("card-llena")) card.classList.add("card-llena");
      estiradas.add(card);
    }
  }

  // En toda sección (Configuración, Colaboradores, Interventoría, Alertas…): la
  // última tarjeta visible se estira hasta el final para no dejar espacio vacío.
  const tarjetas = [...raiz.querySelectorAll(".contenedor .card")]
    .filter((c) => c.offsetParent && !c.parentElement.closest(".card"));
  const ultima = tarjetas.at(-1);
  // La que se estiró antes y ya no es la última (llegó contenido debajo) vuelve a su alto.
  if (ultimaEstirada && ultimaEstirada !== ultima && !estiradas.has(ultimaEstirada)) ultimaEstirada.style.minHeight = "";
  ultimaEstirada = ultima ?? null;
  if (ultima && !estiradas.has(ultima)) {
    const c = ultima.getBoundingClientRect();
    const escala = ultima.offsetHeight ? c.height / ultima.offsetHeight : zoom;
    const margen = (parseFloat(getComputedStyle(ultima).marginBottom) || 0) * escala;
    // Se mide sin el mínimo anterior para no arrastrar el alto de un ajuste previo.
    const minimo = (limiteBase - margen - c.top) / escala;
    ultima.style.minHeight = minimo > 120 ? `${Math.floor(minimo)}px` : "";
  }
}

let ultimaEstirada = null;

function programar() {
  if (pendiente) return;
  pendiente = true;
  requestAnimationFrame(ajustar);
}

export function activarAltoPantalla() {
  window.addEventListener("resize", programar);
  const raiz = document.getElementById("appPantalla");
  // Vistas que se repintan o pestañas que se muestran/ocultan (solo «class»: el
  // estilo que pone ajustar() no vuelve a disparar el observador).
  new MutationObserver(programar).observe(raiz, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  // Tema, tamaño de letra o ancho de página.
  new MutationObserver(programar).observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-ancho", "data-grosor"] });
  programar();
}
