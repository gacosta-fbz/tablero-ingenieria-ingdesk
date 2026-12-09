// ENTORNO DE PRUEBA — arranque en el navegador y barra superior.
//
// - Levanta PGlite (guardado en IndexedDB del navegador, así los cambios
//   sobreviven a recargar la página; si el navegador no lo permite, queda
//   en memoria).
// - Reemplaza Realtime por un aviso local después de cada cambio.
// - Muestra una barra con: entrar como cualquier usuario de ejemplo,
//   cargar el export de Sytex de ejemplo y reiniciar los datos.
import { crearServidor, CLAVE_DEMO } from "./servidorDemo.js";
import { USUARIOS_DEMO } from "./datosDemo.js";
import { HUELLA } from "./sql.js";

const EVENTO_CAMBIO = "demo-cambio";
const CLAVE_VERSION = "tablero-demo-version";
let servidor = null;
let nombreBase = null;

function leerVersion() {
  try { return Number(localStorage.getItem(CLAVE_VERSION) || 0); } catch { return 0; }
}

/**
 * Arma un .xlsx con el formato del export de Sytex a partir de lo que hay en
 * la base en este momento: cierra algunas auditorías pendientes con el correo
 * de su auditor (y sus RE), agrega formularios nuevos, una fila de una
 * plantilla que no manejamos y una en estado "Abierto" (ambas se omiten).
 */
async function armarExportDeEjemplo() {
  const XLSX = await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
  const db = servidor.db;
  const pendientes = (await db.query(`
    select a.codigo, f.plantilla, f.proyecto, f.tarea, f.enviado_el,
           lower(coalesce(nullif(c.correo_sytex, ''), c.correo)) as correo
    from asignaciones a join formularios f on f.codigo = a.codigo join colaboradores c on c.id = a.auditor_id
    where a.tipo = 'auditoria' and a.estado = 'pendiente' and f.estado_sytex = 'Enviado'
    order by a.asignado_en limit 4`)).rows;
  const res = pendientes.length ? (await db.query(`
    select r.codigo, r.plantilla, r.proyecto, r.tarea, r.enviado_el from formularios r
    where r.plantilla = 'Ops - Registro - Comprobación eléctrica' and r.estado_sytex = 'Enviado' and r.tarea = any($1)`,
    [pendientes.map((p) => p.tarea)])).rows : [];

  const pared = (ms) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Bogota", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
  };
  const ahora = Date.now();
  const filas = [];
  const fila = (o) => filas.push({
    "Código": o.codigo, "Plantilla": o.plantilla, "Proyecto": o.proyecto ?? "Proyecto - Colombia - Cartagena", "Tarea": o.tarea,
    "Estado": o.estado, "Enviado el": pared(o.enviado), "Aprobado el": o.estado === "Aprobado" ? pared(o.cierre) : "",
    "Cancelado el": o.estado === "Cancelado" ? pared(o.cierre) : "", "Revisado por": o.quien ?? "", "Aprobado por": "",
  });

  pendientes.forEach((p, i) => {
    const cierre = ahora - (40 - i * 9) * 60000;
    const estado = i === 1 ? "Cancelado" : "Aprobado";
    fila({ ...p, enviado: new Date(p.enviado_el).getTime(), estado, cierre, quien: p.correo });
    const re = res.find((r) => r.tarea === p.tarea);
    if (re) fila({ ...re, enviado: new Date(re.enviado_el).getTime(), estado: "Aprobado", cierre: cierre + 120000, quien: p.correo });
  });
  const base = Math.floor(ahora / 1000) % 900000;
  const nuevos = [
    ["Ops - Instalaciones - Instalación de Cliente", true], ["Ops - Instalaciones - Instalación de Cliente", false],
    ["Ops - Instalaciones - Traslados", false], ["Ops - Instalaciones - Instalación de Cliente", false],
    ["Ops - Mantenimientos - Mantenimiento Correctivo", true], ["Ops - Mantenimientos - Mantenimiento preventivo", false],
  ];
  nuevos.forEach(([plantilla, conRe], i) => {
    const tarea = `TA-26-${2100000 + base + i}`;
    const enviado = ahora - (50 - i * 6) * 60000;
    fila({ codigo: `FO-26-${3900000 + base * 10 + i}`, plantilla, tarea, estado: "Enviado", enviado });
    if (conRe) fila({ codigo: `FO-26-${3950000 + base * 10 + i}`, plantilla: "Ops - Registro - Comprobación eléctrica", tarea, estado: "Enviado", enviado });
  });
  fila({ codigo: `FO-26-${3990000 + base}`, plantilla: "Ops - Inventario - Levantamiento de sitio", tarea: "TA-26-2199999", estado: "Enviado", enviado: ahora - 3600000 });
  fila({ codigo: `FO-26-${3991000 + base}`, plantilla: "Ops - Instalaciones - Correcion instalaciones", tarea: "TA-26-2199998", estado: "Abierto", enviado: ahora - 3600000 });

  const hoja = XLSX.utils.json_to_sheet(filas);
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, "FormExport");
  const bytes = XLSX.write(libro, { type: "array", bookType: "xlsx" });
  const archivo = new File([bytes], "FormExport_ejemplo.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  archivo.filasResumen = `${pendientes.length} cierres de auditorías asignadas, ${nuevos.length} formularios nuevos y 2 filas que se omiten`;
  return archivo;
}

/** Descarga un archivo guardado como texto base64 (ruta relativa a index.html) y lo devuelve como Blob. */
async function blobDesdeBase64(ruta, tipo = "application/octet-stream") {
  const resp = await fetch(ruta);
  if (!resp.ok) throw new Error(`No se pudo descargar ${ruta} (${resp.status})`);
  const binario = atob((await resp.text()).trim());
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
  return new Blob([bytes], { type: tipo });
}

/** Borra de IndexedDB las bases de prueba anteriores (otra versión o reiniciadas). */
async function borrarBasesViejas(actual) {
  try {
    const bases = (await indexedDB.databases?.()) ?? [];
    for (const b of bases) {
      if (b.name?.startsWith("/pglite/tablero-demo-") && b.name !== `/pglite/${actual}`) indexedDB.deleteDatabase(b.name);
    }
  } catch { /* navegador sin indexedDB.databases(): no pasa nada */ }
}

function pantallaCarga() {
  const capa = document.createElement("div");
  capa.id = "demoCarga";
  capa.className = "login-pantalla";
  capa.style.zIndex = "400";
  capa.innerHTML = `<div class="login-caja"><h2>Entorno de prueba</h2>
    <p>Preparando una base de datos Postgres dentro de tu navegador con las migraciones reales del proyecto.</p>
    <p class="muted" id="demoCargaTexto">Descargando el motor (≈17 MB, solo la primera vez)…</p></div>`;
  document.body.appendChild(capa);
  return {
    texto: (t) => (capa.querySelector("#demoCargaTexto").textContent = t),
    quitar: () => capa.remove(),
  };
}

/** Arranca el servidor simulado y devuelve el `fetch` que usará el SDK de Supabase. */
export async function iniciar() {
  const carga = pantallaCarga();
  try {
    const [{ PGlite }, fsBundle] = await Promise.all([
      import("./vendor/pglite/index.js"),
      blobDesdeBase64("js/demo/vendor/pglite/pglite.data.b64.txt"),
    ]);
    nombreBase = `tablero-demo-${HUELLA}-${leerVersion()}`;
    await borrarBasesViejas(nombreBase);
    const alCambiar = () => setTimeout(() => window.dispatchEvent(new CustomEvent(EVENTO_CAMBIO)), 0);
    try {
      const borrarBase = () => new Promise((listo) => {
        const pedido = indexedDB.deleteDatabase(`/pglite/${nombreBase}`);
        pedido.onsuccess = pedido.onerror = pedido.onblocked = () => listo();
      });
      servidor = await crearServidor({ PGlite, fsBundle, dataDir: `idb://${nombreBase}`, alProgreso: carga.texto, alCambiar, borrarBase });
    } catch (err) {
      console.warn("IndexedDB no disponible; el entorno de prueba queda en memoria.", err);
      nombreBase = null;
      servidor = await crearServidor({ PGlite, fsBundle, alProgreso: carga.texto, alCambiar });
    }
    carga.quitar();
    return servidor.fetch;
  } catch (err) {
    carga.texto(`No se pudo iniciar el entorno de prueba: ${err.message}`);
    throw err;
  }
}

/** Ajustes sobre el cliente ya creado: Realtime local y la barra superior. */
export function conectar(supabase) {
  // Realtime: en vez de un WebSocket a Supabase, cada canal escucha el
  // aviso que emite el servidor simulado después de cada cambio.
  supabase.channel = () => {
    const canal = {
      _avisos: [],
      _oyente: null,
      on(_tipo, _filtro, callback) { this._avisos.push(callback); return this; },
      subscribe() {
        this._oyente = () => this._avisos.forEach((cb) => cb({}));
        window.addEventListener(EVENTO_CAMBIO, this._oyente);
        return this;
      },
      unsubscribe() { window.removeEventListener(EVENTO_CAMBIO, this._oyente); return Promise.resolve("ok"); },
    };
    return canal;
  };
  supabase.removeChannel = (canal) => canal?.unsubscribe?.();

  montarBarra(supabase);
  montarAyudaLogin(supabase);
}

const ESTILOS = `
.barra-demo{position:fixed;left:0;right:0;bottom:0;z-index:250;display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;
  padding:8px 16px;background:#3d3321;color:#f7ca80;border-top:1px solid #f7ca80;font-size:13px}
.barra-demo select{font-size:12px;padding:4px 8px;max-width:260px}
.barra-demo label{display:flex;align-items:center;gap:6px}
.barra-demo-nota{color:#e8d3a8;flex:1 1 220px}
body{padding-bottom:64px}
.avisos-flotantes{bottom:76px}
.ayuda-demo{display:flex;flex-direction:column;gap:6px;text-align:left}
.ayuda-demo .btn{text-align:left;width:100%}
.ayuda-demo code{color:var(--amber)}
@media(max-width:700px){body{padding-bottom:120px}.avisos-flotantes{bottom:132px}}
`;

function montarBarra(supabase) {
  const estilo = document.createElement("style");
  estilo.textContent = ESTILOS;
  document.head.appendChild(estilo);
  const barra = document.createElement("div");
  barra.className = "barra-demo";
  barra.innerHTML = `
    <strong>Entorno de prueba</strong>
    <span class="barra-demo-nota">${nombreBase ? "Los datos viven solo en este navegador." : "Los cambios se pierden al recargar."} No hay Supabase real ni se envían correos.</span>
    <label>Entrar como
      <select id="demoUsuario">
        <option value="">— elegir —</option>
        ${USUARIOS_DEMO.map((u) => `<option value="${u.correo}">${u.nombre} — ${u.rol}</option>`).join("")}
      </select>
    </label>
    <button class="btn btn-sm" id="demoSytex" title="Carga en el importador un export de Sytex de ejemplo">Usar export de ejemplo</button>
    <button class="btn btn-sm btn-peligro" id="demoReiniciar">Reiniciar datos</button>`;
  document.body.appendChild(barra);

  barra.querySelector("#demoUsuario").addEventListener("change", async (ev) => {
    const correo = ev.target.value;
    if (!correo) return;
    await supabase.auth.signOut();
    try { sessionStorage.removeItem("pestana"); } catch { /* sin almacenamiento */ }
    const { error } = await supabase.auth.signInWithPassword({ email: correo, password: CLAVE_DEMO });
    if (error) console.error(error);
    ev.target.value = "";
  });

  barra.querySelector("#demoSytex").addEventListener("click", async () => {
    const input = document.getElementById("archivoImportar");
    if (!input) {
      aviso("Entra como Laura (coordinadora) y abre Auditoría → «Importar y plantillas» para usar el importador.");
      return;
    }
    try {
      const archivo = await armarExportDeEjemplo();
      const dt = new DataTransfer();
      dt.items.add(archivo);
      input.files = dt.files;
      input.scrollIntoView({ behavior: "smooth", block: "center" });
      aviso(`Export de ejemplo listo (${archivo.filasResumen}). Pulsa «Importar».`, "ok");
    } catch (err) {
      aviso(`No se pudo armar el export de ejemplo: ${err.message}`);
    }
  });

  barra.querySelector("#demoReiniciar").addEventListener("click", async () => {
    const capa = document.createElement("div");
    capa.className = "login-pantalla";
    capa.style.zIndex = "400";
    capa.innerHTML = `<div class="login-caja"><h2>¿Reiniciar los datos?</h2>
      <p>Se borra todo lo que hayas hecho en el entorno de prueba y se vuelven a cargar los datos de ejemplo.</p>
      <div class="acciones-fila" style="justify-content:center">
        <button class="btn" data-no>Cancelar</button><button class="btn btn-peligro" data-si>Reiniciar</button></div></div>`;
    document.body.appendChild(capa);
    capa.querySelector("[data-no]").addEventListener("click", () => capa.remove());
    capa.querySelector("[data-si]").addEventListener("click", async () => {
      // No se cierra la base en caliente (PGlite podría estar guardando):
      // se apunta a una base nueva y la vieja se borra al arrancar.
      try { localStorage.setItem(CLAVE_VERSION, String(leerVersion() + 1)); } catch { /* sin almacenamiento */ }
      await supabase.auth.signOut().catch(() => {});
      if (!nombreBase) servidor = null; // en memoria: basta con recargar
      location.reload();
    });
  });
}

function montarAyudaLogin(supabase) {
  const caja = document.querySelector("#loginPantalla .login-caja");
  if (!caja) return;
  const ayuda = document.createElement("div");
  ayuda.className = "ayuda-demo";
  ayuda.innerHTML = `<p class="muted" style="margin:14px 0 8px">Entorno de prueba — entra con un clic (contraseña de todos: <code>${CLAVE_DEMO}</code>):</p>
    ${USUARIOS_DEMO.map((u) => `<button class="btn btn-sm" data-correo="${u.correo}"><strong>${u.nombre.split(" ")[0]}</strong> · ${u.rol}</button>`).join("")}`;
  caja.appendChild(ayuda);
  ayuda.querySelectorAll("button[data-correo]").forEach((b) =>
    b.addEventListener("click", () => supabase.auth.signInWithPassword({ email: b.dataset.correo, password: CLAVE_DEMO }))
  );
}

function aviso(texto, tipo = "error") {
  import("../util.js").then(({ avisar }) => avisar(texto, tipo));
}
