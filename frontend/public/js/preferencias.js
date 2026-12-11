// Preferencias de pantalla de cada persona (en este navegador): tema claro u
// oscuro, tamaño de letra, contraste y ancho de la página. Se guardan en
// localStorage; preferencias-inicio.js las aplica antes de pintar.

const CLAVE = "ingdesk.preferencias";
const POR_DEFECTO = { tema: "oscuro", escala: 1, grosor: "normal", ancho: "completo", contraste: false };
const ESCALA_MIN = 0.8;
const ESCALA_MAX = 1.5;
const PASO = 0.05;

export function leerPreferencias() {
  try {
    return { ...POR_DEFECTO, ...JSON.parse(localStorage.getItem(CLAVE) || "{}") };
  } catch {
    return { ...POR_DEFECTO };
  }
}

function guardar(p) {
  try {
    localStorage.setItem(CLAVE, JSON.stringify(p));
  } catch {
    /* sin almacenamiento: vale para esta visita */
  }
}

const temaEfectivo = (tema) => (tema === "sistema"
  ? (window.matchMedia("(prefers-color-scheme: light)").matches ? "claro" : "oscuro")
  : tema);

export function aplicarPreferencias(p = leerPreferencias()) {
  const h = document.documentElement;
  h.dataset.tema = temaEfectivo(p.tema);
  h.dataset.ancho = p.ancho;
  h.dataset.grosor = p.grosor;
  h.dataset.contraste = p.contraste ? "alto" : "normal";
  h.style.setProperty("--escala", String(p.escala));
}

// Si sigue al sistema y la persona cambia el modo del equipo, se actualiza solo.
window.matchMedia("(prefers-color-scheme: light)").addEventListener?.("change", () => {
  if (leerPreferencias().tema === "sistema") aplicarPreferencias();
});

const redondear = (x) => Math.round(x * 100) / 100;

/** Pone el botón «Aa Vista» con su menú dentro de `donde`. */
export function montarMenuPreferencias(donde) {
  const envoltura = document.createElement("div");
  envoltura.className = "menu-pref";
  envoltura.innerHTML = `
    <button class="btn btn-sm" id="btnPreferencias" aria-haspopup="true" aria-expanded="false" title="Tema, tamaño de letra y ancho">Aa Vista</button>
    <div class="menu-flotante oculto" role="dialog" aria-label="Preferencias de vista">
      <div class="menu-seccion">
        <div class="menu-titulo">Tema</div>
        <div class="segmentado" data-grupo="tema">
          <button data-valor="oscuro">🌙 Oscuro</button><button data-valor="claro">☀️ Claro</button><button data-valor="sistema">Sistema</button>
        </div>
      </div>
      <div class="menu-seccion">
        <div class="menu-titulo">Tamaño de letra</div>
        <div class="acciones-fila" style="align-items:center">
          <button class="btn btn-sm" data-escala="-1" title="Más pequeña">A−</button>
          <strong data-porcentaje style="min-width:48px;text-align:center"></strong>
          <button class="btn btn-sm" data-escala="1" title="Más grande">A+</button>
          <button class="btn btn-sm" data-escala="0">Restablecer</button>
        </div>
      </div>
      <div class="menu-seccion">
        <div class="menu-titulo">Grosor de letra</div>
        <div class="segmentado" data-grupo="grosor">
          <button data-valor="normal" style="font-weight:400">Normal</button><button data-valor="media" style="font-weight:600">Media</button><button data-valor="gruesa" style="font-weight:700">Gruesa</button>
        </div>
      </div>
      <div class="menu-seccion">
        <div class="menu-titulo">Ancho de la página</div>
        <div class="segmentado" data-grupo="ancho">
          <button data-valor="completo">Toda la pantalla</button><button data-valor="centrado">Centrado</button>
        </div>
      </div>
      <div class="menu-seccion">
        <label class="acciones-fila" style="align-items:center;cursor:pointer"><input type="checkbox" data-contraste> Contraste alto (textos y bordes más marcados)</label>
      </div>
      <p class="muted">Se guarda en este navegador.</p>
    </div>`;
  donde.prepend(envoltura);

  const boton = envoltura.querySelector("#btnPreferencias");
  const menu = envoltura.querySelector(".menu-flotante");

  const pintar = () => {
    const p = leerPreferencias();
    menu.querySelectorAll("[data-grupo]").forEach((g) => g.querySelectorAll("button").forEach((b) =>
      b.classList.toggle("activo", b.dataset.valor === p[g.dataset.grupo])));
    menu.querySelector("[data-porcentaje]").textContent = `${Math.round(p.escala * 100)} %`;
    menu.querySelector("[data-contraste]").checked = !!p.contraste;
  };
  const cambiar = (cambio) => {
    const p = { ...leerPreferencias(), ...cambio };
    guardar(p);
    aplicarPreferencias(p);
    pintar();
  };
  const abrir = (si) => {
    menu.classList.toggle("oculto", !si);
    boton.setAttribute("aria-expanded", String(si));
    if (si) pintar();
  };

  boton.addEventListener("click", () => abrir(menu.classList.contains("oculto")));
  document.addEventListener("click", (ev) => { if (!envoltura.contains(ev.target)) abrir(false); });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") abrir(false); });
  menu.querySelectorAll("[data-grupo] button").forEach((b) => b.addEventListener("click", () =>
    cambiar({ [b.closest("[data-grupo]").dataset.grupo]: b.dataset.valor })));
  menu.querySelectorAll("[data-escala]").forEach((b) => b.addEventListener("click", () => {
    const paso = Number(b.dataset.escala);
    const actual = leerPreferencias().escala;
    const nueva = paso === 0 ? 1 : redondear(Math.min(ESCALA_MAX, Math.max(ESCALA_MIN, actual + paso * PASO)));
    cambiar({ escala: nueva });
  }));
  menu.querySelector("[data-contraste]").addEventListener("change", (ev) => cambiar({ contraste: ev.target.checked }));

  // Atajos: Ctrl + Alt + «+» / «−» cambian la letra sin abrir el menú.
  document.addEventListener("keydown", (ev) => {
    if (!(ev.ctrlKey && ev.altKey)) return;
    if (ev.key === "+" || ev.key === "=") menu.querySelector('[data-escala="1"]').click();
    if (ev.key === "-") menu.querySelector('[data-escala="-1"]').click();
  });
}
