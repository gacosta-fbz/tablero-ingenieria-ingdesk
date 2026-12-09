import {
  listarColaboradores, crearColaborador, establecerActivoColaborador, actualizarColaborador,
  reenviarInvitacion, listarHorarios,
} from "../api.js";
import { mostrarMensaje, ocultarMensaje, textoError, esc, pedirDatos, confirmar, avisar } from "../util.js";

const ETIQUETAS_PERMISOS = [
  ["coordinadorAuditoria", "Coordinador de Auditoría"],
  ["apoyoAuditoria", "Apoyo de asignaciones"],
  ["auditor", "Auditor"],
  ["coordinadorInterventoria", "Coordinador de Interventoría"],
  ["interventoria", "Analista/revisor de Interventoría"],
];

export async function render(contenedor, yo) {
  contenedor.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:12px">Nuevo colaborador</h3>
      <div id="colabMensaje" class="mensaje oculto"></div>
      <div class="form-fila">
        <div class="campo"><label>Nombre</label><input id="nvNombre" type="text" placeholder="Nombre completo"></div>
        <div class="campo"><label>Correo</label><input id="nvCorreo" type="email" placeholder="correo@empresa.com"></div>
        <div class="campo"><label>País</label><input id="nvPais" type="text" list="paisesConHorario" placeholder="Colombia / Argentina"></div>
        <div class="campo"><label>Ciudad / provincia</label><input id="nvCiudad" type="text"></div>
        <div class="campo"><label>Correo en Sytex (si es distinto)</label><input id="nvCorreoSytex" type="email" placeholder="opcional"></div>
      </div>
      <div class="form-fila">
        <div class="campo"><label>Familia de auditoría</label>
          <select id="nvFamilia">
            <option value="">— no audita —</option>
            <option value="Instalaciones">Instalaciones</option>
            <option value="Mantenimientos">Mantenimientos</option>
          </select>
        </div>
        ${ETIQUETAS_PERMISOS.map(([clave, texto]) => `
          <div class="campo"><label><input type="checkbox" data-permiso="${clave}"> ${texto}</label></div>`).join("")}
      </div>
      <datalist id="paisesConHorario"></datalist>
      <p class="muted" style="margin-bottom:10px">El país define el horario de la persona (Configuración → Horarios por país) y qué coordinador lo ajusta.</p>
      <button class="btn btn-primario" id="btnCrearColaborador">Crear y enviar invitación</button>
    </div>

    <div class="card">
      <h3 style="margin-bottom:12px">Equipo</h3>
      <div class="tabla-scroll"><table>
        <thead><tr><th>Nombre</th><th>Correo</th><th>País / Ciudad</th><th>Familia</th><th>Permisos</th><th>Estado</th><th></th></tr></thead>
        <tbody id="tablaColaboradores"></tbody>
      </table></div>
    </div>
  `;

  const mensaje = contenedor.querySelector("#colabMensaje");
  const leerPermisos = (raiz) =>
    Object.fromEntries(ETIQUETAS_PERMISOS.map(([clave]) => [clave, raiz.querySelector(`[data-permiso="${clave}"]`).checked]));

  contenedor.querySelector("#btnCrearColaborador").addEventListener("click", async (ev) => {
    ocultarMensaje(mensaje);
    const nombre = contenedor.querySelector("#nvNombre").value.trim();
    const correo = contenedor.querySelector("#nvCorreo").value.trim();
    const pais = contenedor.querySelector("#nvPais").value.trim();
    const ciudadProvincia = contenedor.querySelector("#nvCiudad").value.trim();
    const familiaAuditoria = contenedor.querySelector("#nvFamilia").value || null;
    const correoSytex = contenedor.querySelector("#nvCorreoSytex").value.trim() || null;
    const permisos = leerPermisos(contenedor);

    if (!nombre || !correo || !pais || !ciudadProvincia) {
      return mostrarMensaje(mensaje, "Completa nombre, correo, país y ciudad.", "error");
    }
    if (permisos.auditor && !familiaAuditoria) {
      return mostrarMensaje(mensaje, "Un auditor necesita una familia (Instalaciones o Mantenimientos).", "error");
    }

    ev.target.disabled = true;
    try {
      await crearColaborador({ nombre, correo, pais, ciudadProvincia, familiaAuditoria, correoSytex, permisos });
      mostrarMensaje(mensaje, `${nombre} fue creado. Le llegará un correo de invitación para que defina su contraseña.`, "ok");
      ["#nvNombre", "#nvCorreo", "#nvPais", "#nvCiudad", "#nvCorreoSytex"].forEach((sel) => (contenedor.querySelector(sel).value = ""));
      contenedor.querySelectorAll("[data-permiso]").forEach((c) => (c.checked = false));
      await cargarTabla(contenedor, yo);
    } catch (err) {
      mostrarMensaje(mensaje, textoError(err), "error");
    } finally {
      ev.target.disabled = false;
    }
  });

  listarHorarios().then((hs) => {
    contenedor.querySelector("#paisesConHorario").innerHTML = hs.map((h) => `<option value="${esc(h.pais)}">`).join("");
  }).catch(() => {});
  await cargarTabla(contenedor, yo);
}

async function cargarTabla(contenedor, yo) {
  const colaboradores = await listarColaboradores();
  const tbody = contenedor.querySelector("#tablaColaboradores");
  tbody.innerHTML = colaboradores
    .sort((a, b) => a.nombre.localeCompare(b.nombre))
    .map((c) => {
      const permisos = ETIQUETAS_PERMISOS.filter(([clave]) => c.permisos?.[clave])
        .map(([, texto]) => `<span class="chip">${texto}</span>`).join("") || "—";
      return `
        <tr data-uid="${esc(c.uid)}">
          <td>${esc(c.nombre)}${c.uid === yo?.uid ? ' <span class="muted">(tú)</span>' : ""}</td>
          <td>${esc(c.correo)}${c.correoSytex ? `<div class="muted">Sytex: ${esc(c.correoSytex)}</div>` : ""}</td>
          <td>${esc(c.pais)} · ${esc(c.ciudadProvincia)}</td>
          <td>${esc(c.familiaAuditoria ?? "—")}</td>
          <td>${permisos}</td>
          <td>${c.activo ? "Activo" : '<span class="aviso">Inactivo</span>'}</td>
          <td class="acciones-fila">
            <button class="btn btn-sm" data-accion="editar">Editar</button>
            <button class="btn btn-sm" data-accion="invitar" title="Reenviar el correo de acceso">Reenviar acceso</button>
            ${c.uid === yo?.uid ? "" : `<button class="btn btn-sm ${c.activo ? "btn-peligro" : ""}" data-accion="activo">${c.activo ? "Desactivar" : "Activar"}</button>`}
          </td>
        </tr>`;
    }).join("");

  tbody.querySelectorAll("button[data-accion]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      const uid = ev.target.closest("tr").dataset.uid;
      const c = colaboradores.find((x) => x.uid === uid);
      const accion = ev.target.dataset.accion;
      try {
        if (accion === "activo") {
          if (c.activo && !(await confirmar(`¿Desactivar a ${c.nombre}?`, "No podrá entrar ni recibir nuevas asignaciones. Su historial se conserva.", { peligro: true, textoAceptar: "Desactivar" }))) return;
          await establecerActivoColaborador({ uid, activo: !c.activo });
        } else if (accion === "invitar") {
          await reenviarInvitacion({ uid });
          avisar(`Se le envió a ${c.correo} un correo para entrar al tablero.`, "ok");
          return;
        } else if (accion === "editar") {
          const r = await pedirDatos({
            titulo: `Editar a ${c.nombre}`,
            descripcion: `Correo: ${c.correo} (el correo no se puede cambiar aquí).`,
            campos: [
              { nombre: "nombre", etiqueta: "Nombre", valor: c.nombre, requerido: true },
              { nombre: "pais", etiqueta: "País", valor: c.pais, requerido: true },
              { nombre: "ciudad", etiqueta: "Ciudad / provincia", valor: c.ciudadProvincia, requerido: true },
              { nombre: "correoSytex", etiqueta: "Correo con el que cierra en Sytex (vacío = el de su cuenta)", valor: c.correoSytex ?? "", placeholder: c.correo },
              {
                nombre: "familia", etiqueta: "Familia de auditoría", tipo: "select", valor: c.familiaAuditoria ?? "",
                opciones: [{ valor: "Instalaciones", texto: "Instalaciones" }, { valor: "Mantenimientos", texto: "Mantenimientos" }],
              },
              {
                nombre: "permisos", etiqueta: "Permisos", tipo: "multiselect",
                valor: ETIQUETAS_PERMISOS.filter(([k]) => c.permisos?.[k]).map(([k]) => k),
                opciones: ETIQUETAS_PERMISOS.map(([k, t]) => ({ valor: k, texto: t })),
                ayuda: "Ctrl/Cmd + clic para marcar varios.",
              },
            ],
            textoAceptar: "Guardar",
          });
          if (!r) return;
          const elegidos = new Set(r.permisos);
          await actualizarColaborador({
            uid, nombre: r.nombre, pais: r.pais, ciudadProvincia: r.ciudad, familiaAuditoria: r.familia || null,
            correoSytex: r.correoSytex || null,
            permisos: Object.fromEntries(ETIQUETAS_PERMISOS.map(([k]) => [k, elegidos.has(k)])),
          });
        }
        await cargarTabla(contenedor, yo);
      } catch (err) {
        avisar(textoError(err));
      }
    });
  });
}
