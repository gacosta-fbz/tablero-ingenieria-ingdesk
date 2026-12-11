// Se carga en <head>, antes de pintar nada, para que el tema y el tamaño de
// letra elegidos se apliquen desde el primer momento (sin parpadeo).
// La lógica completa y el menú están en preferencias.js.
(function () {
  try {
    var p = JSON.parse(localStorage.getItem("ingdesk.preferencias") || "{}");
    var h = document.documentElement;
    var tema = p.tema || "oscuro";
    if (tema === "sistema") tema = window.matchMedia("(prefers-color-scheme: light)").matches ? "claro" : "oscuro";
    h.dataset.tema = tema;
    h.dataset.ancho = p.ancho || "completo";
    h.dataset.grosor = p.grosor || "normal";
    h.dataset.contraste = p.contraste ? "alto" : "normal";
    h.style.setProperty("--escala", String(p.escala || 1));
  } catch (e) {
    /* almacenamiento bloqueado: se queda con lo de siempre */
  }
})();
