import { listarProyectos, listarColaboradores, listarEventosEtapas, suscribirseAEtapas } from "../api.js";
import { esc, textoError, badgeEstado, formatearHoras } from "../util.js";
import { duracionEtapa } from "../domain/interventoria.js";
import {
  progresoHtml, entregableHtml, accionesDisponibles, botonesAccionesHtml, ejecutarAccion, responsablesHtml,
} from "./etapasComun.js";

let desuscribir = null;

/**
 * "Mis etapas": lo que le toca hacer a un analista/revisor de
 * Interventoría — etapas donde es responsable y que no están cerradas,
 * separadas entre "para trabajar ahora" y "más adelante" (aún bloqueadas
 * por la secuencia).
 */
export async function render(contenedor, yo) {
  if (desuscribir) desuscribir();
  desuscribir = suscribirseAEtapas(() => {
    if (!contenedor.isConnected) {
      desuscribir?.();
      desuscribir = null;
      return;
    }
    render(contenedor, yo).catch((err) => console.error(err));
  });

  const [proyectos, colaboradores, eventos] = await Promise.all([
    listarProyectos(), listarColaboradores(), listarEventosEtapas(),
  ]);
  const nombreDe = (uid) => colaboradores.find((c) => c.uid === uid)?.nombre ?? "(desconocido)";
  const esCoordinador = !!yo.permisos?.coordinadorInterventoria;
  const ahora = Date.now();

  const mias = proyectos
    .filter((p) => p.estadoGeneral !== "finalizado")
    .flatMap((p) => p.etapas
      .filter((e) => e.responsables.includes(yo.uid) && e.estado !== "finalizada" && e.estado !== "descartada")
      .map((e) => ({ etapa: e, proyecto: p })));
  const accionables = mias.filter(({ etapa, proyecto }) =>
    accionesDisponibles(etapa, proyecto, { esCoordinador: false, uid: yo.uid }).length > 0);
  const enEspera = mias.filter((m) => !accionables.includes(m));

  const tarjeta = ({ etapa, proyecto }, conAcciones) => {
    const d = duracionEtapa(eventos[`${proyecto.id}:${etapa.indice}`] ?? [], ahora);
    const acciones = conAcciones ? accionesDisponibles(etapa, proyecto, { esCoordinador: false, uid: yo.uid }) : [];
    const anterior = proyecto.etapas.find((e) => e.indice === etapa.indice - 1);
    return `
      <div class="card" data-proyecto="${esc(proyecto.id)}" data-indice="${etapa.indice}" style="background:var(--bg3)">
        <div class="cabecera-card" style="margin-bottom:4px">
          <div><strong>${esc(proyecto.nombre)}</strong> — ${etapa.indice}. ${esc(etapa.nombre)}
            <span class="muted">(fase ${esc(etapa.fase)}, ${etapa.rol === "auditor" ? "revisión" : "análisis"})</span></div>
          ${badgeEstado(etapa.estado, etapa.estado === "descartada" ? "no aplica" : undefined)}
        </div>
        ${progresoHtml(proyecto.etapas)}
        <div class="muted" style="margin:6px 0">
          Con: ${responsablesHtml(etapa, nombreDe)} ·
          Tiempo trabajado: ${d.inicioMs ? formatearHoras(d.activoMs / 3_600_000) : "—"} ·
          Entregable: ${entregableHtml(etapa.ubicacionEntregable)}
        </div>
        ${etapa.rol === "auditor" ? `<div class="muted">Revisas: ${etapa.revisaIndices.map((i) => {
          const r = proyecto.etapas.find((e) => e.indice === i);
          return `${i}. ${esc(r.nombre)} (${entregableHtml(r.ubicacionEntregable)})`;
        }).join(" · ")}</div>` : ""}
        ${etapa.motivoPausaActual ? `<div class="aviso">En pausa: ${esc(etapa.motivoPausaActual)}</div>` : ""}
        ${proyecto.estadoGeneral === "pausado" ? `<div class="aviso">Proyecto pausado: ${esc(proyecto.motivoPausa)}</div>` : ""}
        ${!conAcciones && etapa.estado === "pendiente" && anterior ? `<div class="muted">Esperando que termine la etapa ${anterior.indice} (${esc(anterior.nombre)}) — ${esc(anterior.estado.replace("_", " "))}.</div>` : ""}
        ${acciones.length ? `<div class="acciones-fila" style="margin-top:8px">${botonesAccionesHtml(acciones)}</div>` : ""}
      </div>`;
  };

  contenedor.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:6px">Mis etapas de Interventoría</h3>
      <p class="muted" style="margin-bottom:12px">Las etapas avanzan en orden: cada una se puede iniciar cuando la anterior está finalizada. Al finalizar una etapa de análisis, indica dónde quedó el entregable.</p>
      <div id="misEtapasMensaje" class="mensaje oculto"></div>
      ${accionables.length ? accionables.map((m) => tarjeta(m, true)).join("") : '<p class="muted">No tienes etapas para trabajar ahora.</p>'}
      ${enEspera.length ? `<details><summary>Más adelante (${enEspera.length})</summary>${enEspera.map((m) => tarjeta(m, false)).join("")}</details>` : ""}
    </div>
  `;

  contenedor.querySelectorAll("[data-indice] button[data-accion]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      const card = ev.target.closest("[data-indice]");
      const proyecto = proyectos.find((p) => p.id === card.dataset.proyecto);
      const etapa = proyecto.etapas.find((e) => e.indice === Number(card.dataset.indice));
      try {
        if (await ejecutarAccion(ev.target.dataset.accion, etapa, proyecto, { colaboradores })) {
          await render(contenedor, yo);
        }
      } catch (err) {
        const mensaje = contenedor.querySelector("#misEtapasMensaje");
        mensaje.textContent = textoError(err);
        mensaje.className = "mensaje mensaje-error";
      }
    });
  });
}
