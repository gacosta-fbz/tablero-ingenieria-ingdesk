// Fotos de ayudas y novedades: elegirlas o pegarlas (Ctrl+V con una captura),
// achicarlas antes de subir y mostrarlas en la conversación.
// Se guardan como mucho un mes y se borran al cerrar la solicitud (ver api.js).
import { subirFotoNovedad, descargarFoto } from "./api.js";
import { esc } from "./util.js";

export const MAX_FOTOS = 6;
const MAX_BYTES = 380 * 1024; // el servidor acepta hasta 400 KB
const LADO_MAX = 1600;

/** Deja la foto por debajo del límite: si ya lo cumple no la toca; si no, la reduce a JPEG. */
export async function achicarFoto(archivo) {
  if (archivo.size <= MAX_BYTES && /^image\/(jpeg|png|webp)$/.test(archivo.type)) return archivo;
  const img = await createImageBitmap(archivo);
  let lado = Math.min(LADO_MAX, Math.max(img.width, img.height));
  for (let calidad = 0.82; ; ) {
    const escala = lado / Math.max(img.width, img.height);
    const lienzo = document.createElement("canvas");
    lienzo.width = Math.round(img.width * Math.min(1, escala));
    lienzo.height = Math.round(img.height * Math.min(1, escala));
    lienzo.getContext("2d").drawImage(img, 0, 0, lienzo.width, lienzo.height);
    const blob = await new Promise((r) => lienzo.toBlob(r, "image/jpeg", calidad));
    if (blob.size <= MAX_BYTES || lado < 500) return blob;
    if (calidad > 0.6) calidad -= 0.1; else lado = Math.round(lado * 0.8);
  }
}

/**
 * Campo para elegir o pegar fotos dentro de un diálogo de pedirDatos.
 * Devuelve { html, conectar(dialogo), archivos() }.
 */
export function campoFotos({ ayuda = "" } = {}) {
  const elegidas = [];
  const html = `
    <div class="campo" style="margin-bottom:10px">
      <label>Fotos (opcional, hasta ${MAX_FOTOS})</label>
      <div class="zona-fotos" tabindex="0">
        <div class="miniaturas" data-miniaturas></div>
        <label class="btn btn-sm">📎 Elegir fotos<input type="file" accept="image/*" multiple hidden data-fotos></label>
        <span class="muted">o pega una captura con Ctrl+V</span>
      </div>
      <span class="muted">${esc(ayuda || "Se guardan hasta que se cierre la solicitud (máximo un mes); el registro queda.")}</span>
    </div>`;
  const conectar = (dialogo) => {
    const lista = dialogo.querySelector("[data-miniaturas]");
    const pintar = () => {
      lista.innerHTML = elegidas.map((f, i) => `
        <span class="miniatura"><img src="${f.url}" alt="Foto ${i + 1}"><button type="button" data-quitar="${i}" title="Quitar">×</button></span>`).join("");
      lista.querySelectorAll("[data-quitar]").forEach((b) => b.addEventListener("click", () => {
        const [f] = elegidas.splice(Number(b.dataset.quitar), 1);
        URL.revokeObjectURL(f.url);
        pintar();
      }));
    };
    const agregar = (archivos) => {
      for (const a of archivos) {
        if (!a.type.startsWith("image/") || elegidas.length >= MAX_FOTOS) continue;
        elegidas.push({ archivo: a, url: URL.createObjectURL(a) });
      }
      pintar();
    };
    dialogo.querySelector("[data-fotos]").addEventListener("change", (ev) => { agregar(ev.target.files); ev.target.value = ""; });
    dialogo.addEventListener("paste", (ev) => {
      const imagenes = [...(ev.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (imagenes.length) { ev.preventDefault(); agregar(imagenes); }
    });
    const zona = dialogo.querySelector(".zona-fotos");
    zona.addEventListener("dragover", (ev) => { ev.preventDefault(); zona.classList.add("encima"); });
    zona.addEventListener("dragleave", () => zona.classList.remove("encima"));
    zona.addEventListener("drop", (ev) => { ev.preventDefault(); zona.classList.remove("encima"); agregar(ev.dataTransfer.files); });
  };
  return { html, conectar, archivos: () => elegidas.map((f) => f.archivo) };
}

/** Sube las fotos de una solicitud recién creada. Devuelve cuántas fallaron. */
export async function subirFotos(novedadId, archivos) {
  let fallas = 0;
  for (const [i, a] of archivos.entries()) {
    try {
      await subirFotoNovedad(novedadId, await achicarFoto(a), i);
    } catch (e) {
      console.warn("Foto no subida:", e.message);
      fallas++;
    }
  }
  return fallas;
}

/** Marca dentro de htmlConversacion: se llena sola con las miniaturas. */
export function htmlFotos(n) {
  if (!n.fotos?.length) {
    return n.fotosBorradas ? `<div class="muted" style="font-size:11px">${n.fotosBorradas} foto(s), ya borrada(s) al cerrar o al cumplir un mes.</div>` : "";
  }
  return `<div class="fotos-novedad" data-fotos='${esc(JSON.stringify(n.fotos))}'>${n.fotos.map(() => '<span class="miniatura cargando"></span>').join("")}</div>`;
}

const urls = new Map(); // ruta → object URL (se reutiliza entre repintados)
async function urlDe(ruta) {
  if (!urls.has(ruta)) urls.set(ruta, descargarFoto(ruta).then((b) => URL.createObjectURL(b)));
  return urls.get(ruta);
}

async function llenar(el) {
  el.dataset.listo = "1";
  const rutas = JSON.parse(el.dataset.fotos || "[]");
  const huecos = [...el.children];
  await Promise.all(rutas.map(async (ruta, i) => {
    try {
      const url = await urlDe(ruta);
      const h = huecos[i];
      h.classList.remove("cargando");
      h.innerHTML = `<img src="${url}" alt="Foto ${i + 1}" tabindex="0">`;
      h.querySelector("img").addEventListener("click", () => ampliar(url));
      h.querySelector("img").addEventListener("keydown", (ev) => { if (ev.key === "Enter") ampliar(url); });
    } catch {
      urls.delete(ruta);
      huecos[i].classList.remove("cargando");
      huecos[i].innerHTML = '<span class="muted" title="No se pudo cargar">⚠</span>';
    }
  }));
}

function ampliar(url) {
  const d = document.createElement("dialog");
  d.className = "dialogo foto-ampliada";
  d.innerHTML = `<img src="${url}" alt="Foto"><div class="acciones-fila" style="justify-content:flex-end;margin-top:8px">
    <a class="btn btn-sm" href="${url}" download="foto.jpg">Descargar</a><button class="btn btn-sm" data-cerrar>Cerrar</button></div>`;
  document.body.appendChild(d);
  const cerrar = () => { d.close(); d.remove(); };
  d.querySelector("[data-cerrar]").addEventListener("click", cerrar);
  d.addEventListener("click", (ev) => { if (ev.target === d) cerrar(); });
  d.addEventListener("close", () => d.remove());
  d.showModal();
}

/** Llena las miniaturas que aparezcan en pantalla (una vez, al iniciar la app). */
export function activarFotos(raiz = document.body) {
  const revisar = () => raiz.querySelectorAll(".fotos-novedad:not([data-listo])").forEach(llenar);
  new MutationObserver(revisar).observe(raiz, { childList: true, subtree: true });
  revisar();
}
