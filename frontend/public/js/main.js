import { supabase } from "./supabaseClient.js";
import { obtenerColaborador } from "./api.js";
import { mostrarMensaje, ocultarMensaje, textoError, esc, avisar } from "./util.js";
import { montarMenuPreferencias } from "./preferencias.js";
import { iniciarPresencia, detenerPresencia } from "./presencia.js";
import { activarFotos } from "./fotos.js";
import { limpiarFotosVencidas } from "./api.js";
import { activarAltoPantalla } from "./altoPantalla.js";
import * as vistaColaboradores from "./vistas/colaboradores.js";
import * as vistaAuditoriaCoordinador from "./vistas/auditoriaCoordinador.js";
import * as vistaAuditoriaAuditor from "./vistas/auditoriaAuditor.js";
import * as vistaInterventoriaCoordinador from "./vistas/interventoriaCoordinador.js";
import * as vistaInterventoriaMisEtapas from "./vistas/interventoriaMisEtapas.js";
import * as vistaConfiguracion from "./vistas/configuracion.js";

const loginPantalla = document.getElementById("loginPantalla");
const definirContrasenaPantalla = document.getElementById("definirContrasenaPantalla");
const appPantalla = document.getElementById("appPantalla");
const tabsNav = document.getElementById("tabsNav");
const panelesContenedor = document.getElementById("panelesContenedor");
const mensajeGlobal = document.getElementById("mensajeGlobal");

// El enlace del correo de invitación/recuperación trae `type=invite` o
// `type=recovery` en el hash de la URL (p. ej. `#access_token=...&type=invite`).
// Se lee ANTES de que el SDK de Supabase procese la URL (lo hace solo, al
// cargar la página, gracias a `detectSessionInUrl` que viene activado por
// defecto) para decidir si hay que mostrar "define tu contraseña" en vez
// del tablero normal. No conviene decidir esto solo mirando qué evento
// dispara `onAuthStateChange`, porque el orden no está garantizado igual
// en todos los navegadores — ver la nota en docs/DEPLOYMENT.md.
const parametrosEnlace = new URLSearchParams(window.location.hash.replace(/^#/, ""));
const requiereDefinirContrasena = ["invite", "recovery"].includes(parametrosEnlace.get("type"));

document.getElementById("btnLogin").addEventListener("click", async () => {
  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const mensajeLogin = document.getElementById("loginMensaje");
  ocultarMensaje(mensajeLogin);
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) mostrarMensaje(mensajeLogin, "Correo o contraseña incorrectos.", "error");
});

document.getElementById("loginPassword").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") document.getElementById("btnLogin").click();
});

document.getElementById("btnDefinirContrasena").addEventListener("click", async () => {
  const mensaje = document.getElementById("definirContrasenaMensaje");
  ocultarMensaje(mensaje);
  const nuevaContrasena = document.getElementById("nuevaContrasena").value;
  if (nuevaContrasena.length < 8) {
    return mostrarMensaje(mensaje, "La contraseña debe tener al menos 8 caracteres.", "error");
  }
  try {
    const { error } = await supabase.auth.updateUser({ password: nuevaContrasena });
    if (error) throw error;
    // Quita type=invite/recovery de la URL para no volver a mostrar esta
    // pantalla si la persona recarga la página.
    history.replaceState(null, "", window.location.pathname);
    window.location.reload();
  } catch (err) {
    mostrarMensaje(mensaje, textoError(err), "error");
  }
});

document.getElementById("btnLogout").addEventListener("click", () => supabase.auth.signOut());
montarMenuPreferencias(document.getElementById("topbarDerecha"));
activarAltoPantalla();
activarFotos(document.getElementById("appPantalla"));

let pestanas = [];
let uidPintado = null; // para no redibujar todo en cada renovación de token

// Importante: el callback de onAuthStateChange NO debe hacer `await` a
// otras llamadas de Supabase directamente — el SDK lo ejecuta mientras
// tiene tomado un candado interno de la sesión, y esperar ahí otra
// consulta puede dejar la app colgada (está advertido en la documentación
// de supabase-js). Por eso solo se agenda `mostrarSesion` para el
// siguiente ciclo con setTimeout.
supabase.auth.onAuthStateChange((evento, session) => {
  const uid = session?.user?.id ?? null;
  // TOKEN_REFRESHED llega más o menos cada hora: misma persona, no hay que
  // redibujar (perdería lo que esté escribiendo o filtrando).
  if (uid && uid === uidPintado && evento !== "USER_UPDATED") return;
  setTimeout(() => mostrarSesion(session?.user ?? null).catch((err) => {
    appPantalla.classList.remove("oculto");
    loginPantalla.classList.add("oculto");
    mostrarMensaje(mensajeGlobal, textoError(err), "error");
  }), 0);
});

async function mostrarSesion(usuario) {
  if (!usuario) {
    uidPintado = null;
    clearInterval(temporizador);
    detenerPresencia();
    loginPantalla.classList.remove("oculto");
    definirContrasenaPantalla.classList.add("oculto");
    appPantalla.classList.add("oculto");
    tabsNav.innerHTML = "";
    panelesContenedor.innerHTML = "";
    return;
  }

  if (requiereDefinirContrasena) {
    loginPantalla.classList.add("oculto");
    appPantalla.classList.add("oculto");
    definirContrasenaPantalla.classList.remove("oculto");
    return;
  }

  uidPintado = usuario.id;
  ocultarMensaje(mensajeGlobal);
  const colaborador = await obtenerColaborador(usuario.id);
  if (!colaborador || !colaborador.activo) {
    mostrarMensaje(mensajeGlobal, "Tu usuario no tiene un perfil activo en el sistema. Pide a un coordinador que lo revise.", "error");
    appPantalla.classList.remove("oculto");
    loginPantalla.classList.add("oculto");
    definirContrasenaPantalla.classList.add("oculto");
    tabsNav.innerHTML = "";
    panelesContenedor.innerHTML = "";
    return;
  }

  loginPantalla.classList.add("oculto");
  definirContrasenaPantalla.classList.add("oculto");
  appPantalla.classList.remove("oculto");
  document.getElementById("nombreUsuario").textContent = `${colaborador.nombre} (${usuario.email})`;

  pestanas = construirPestanas(colaborador);
  pintarNav(colaborador);
  firmaPerfil = firmar(colaborador);
  iniciarVigilancia();
  iniciarPresencia({ ...colaborador, uid: colaborador.uid ?? usuario.id });
  // Fotos de solicitudes cerradas o de más de un mes: se borran (el registro queda).
  if (colaborador.permisos?.coordinadorAuditoria) limpiarFotosVencidas().catch((e) => console.warn("Limpieza de fotos:", e.message));
}

// --- Revisión de la sesión en segundo plano -------------------------------
// Además de que cada consulta pasa por las reglas de acceso (RLS) de
// Supabase con el token de la persona, el tablero revisa cada pocos minutos
// y al volver a la pestaña que:
//   * el token siga siendo válido para el servidor (getUser lo comprueba
//     con Supabase, no solo lo lee del navegador);
//   * el colaborador siga activo (si lo desactivan, se cierra la sesión);
//   * sus permisos no hayan cambiado (si cambian, se rehace el menú).
// Un corte de internet no cierra la sesión: solo se actúa ante una
// respuesta clara del servidor.
const MINUTOS_REVISION = 5;
let firmaPerfil = null;
let temporizador = null;
let revisando = false;
const firmar = (c) => JSON.stringify({ activo: c.activo, permisos: c.permisos ?? {} });

function iniciarVigilancia() {
  clearInterval(temporizador);
  temporizador = setInterval(() => revisarSesion(), MINUTOS_REVISION * 60e3);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") revisarSesion();
});

async function cerrarPorSeguridad(texto) {
  clearInterval(temporizador);
  detenerPresencia();
  await supabase.auth.signOut().catch(() => {});
  const mensajeLogin = document.getElementById("loginMensaje");
  mostrarMensaje(mensajeLogin, texto, "error");
}

async function revisarSesion() {
  if (!uidPintado || requiereDefinirContrasena || revisando) return;
  revisando = true;
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error) {
      const invalida = error.status === 401 || error.status === 403 || error.name === "AuthSessionMissingError";
      if (invalida) await cerrarPorSeguridad("Tu sesión terminó o ya no es válida. Vuelve a ingresar.");
      return;
    }
    const colaborador = await obtenerColaborador(data.user.id);
    if (!colaborador || !colaborador.activo) {
      await cerrarPorSeguridad("Tu usuario fue desactivado. Si crees que es un error, habla con un coordinador.");
      return;
    }
    const firma = firmar(colaborador);
    if (firma !== firmaPerfil) {
      firmaPerfil = firma;
      pestanas = construirPestanas(colaborador);
      pintarNav(colaborador);
      avisar("Tus permisos cambiaron: se actualizó el menú.", "ok");
    }
  } catch {
    // Sin conexión o error pasajero: se vuelve a intentar en la próxima revisión.
  } finally {
    revisando = false;
  }
}

function construirPestanas(colaborador) {
  const lista = [];
  const p = colaborador.permisos ?? {};
  if (p.coordinadorAuditoria || p.apoyoAuditoria) {
    lista.push({
      id: "auditoria-coord",
      etiqueta: p.coordinadorAuditoria ? "Auditoría (coordinación)" : "Auditoría (asignaciones)",
      render: (c) => vistaAuditoriaCoordinador.render(c, colaborador),
    });
  }
  if (p.auditor) {
    lista.push({ id: "mi-cola", etiqueta: "Mi cola de auditoría", render: (c) => vistaAuditoriaAuditor.render(c, colaborador) });
  }
  if (p.coordinadorInterventoria) {
    lista.push({ id: "interventoria-coord", etiqueta: "Interventoría (coordinación)", render: (c) => vistaInterventoriaCoordinador.render(c, colaborador) });
  }
  if (p.interventoria) {
    lista.push({ id: "mis-etapas", etiqueta: "Mis etapas", render: (c) => vistaInterventoriaMisEtapas.render(c, colaborador) });
  }
  if (p.coordinadorAuditoria || p.coordinadorInterventoria) {
    lista.push({ id: "colaboradores", etiqueta: "Colaboradores", render: (c) => vistaColaboradores.render(c, colaborador) });
  }
  if (p.coordinadorAuditoria) {
    lista.push({ id: "configuracion", etiqueta: "⚙ Configuración", render: (c) => vistaConfiguracion.render(c, colaborador) });
  }
  return lista;
}

function pintarNav(colaborador) {
  if (pestanas.length === 0) {
    tabsNav.innerHTML = "";
    panelesContenedor.innerHTML = `<p class="muted">Tu usuario no tiene permisos asignados todavía.</p>`;
    return;
  }
  tabsNav.innerHTML = pestanas.map((p, i) => `<div class="tab ${i === 0 ? "activa" : ""}" data-id="${p.id}">${p.etiqueta}</div>`).join("");
  // Si la pestaña que estaba abierta sigue existiendo, se respeta.
  const recordada = sessionStorageSeguro("get", "pestana");
  tabsNav.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => activarPestana(tab.dataset.id));
  });
  activarPestana(pestanas.some((p) => p.id === recordada) ? recordada : pestanas[0].id);
}

function sessionStorageSeguro(op, clave, valor) {
  try {
    return op === "get" ? sessionStorage.getItem(clave) : sessionStorage.setItem(clave, valor);
  } catch {
    return null;
  }
}

async function activarPestana(id) {
  tabsNav.querySelectorAll(".tab").forEach((t) => t.classList.toggle("activa", t.dataset.id === id));
  const pestana = pestanas.find((p) => p.id === id);
  sessionStorageSeguro("set", "pestana", id);
  panelesContenedor.innerHTML = `<div class="panel activo"><p class="muted">Cargando…</p></div>`;
  const panel = panelesContenedor.querySelector(".panel");
  try {
    await pestana.render(panel);
  } catch (err) {
    panel.innerHTML = `<div class="mensaje mensaje-error">${esc(textoError(err))}</div>`;
  }
}
