// "Histórico y rendimiento" del auditor: lo que cerró en un periodo, con su
// ritmo frente al tiempo estándar de cada plantilla. Ver domain/rendimiento.js.
import { listarAsignaciones, obtenerFormularios, listarPlantillas, listarPausas } from "../api.js";
import { prepararReloj, tramosDePersona } from "../reloj.js";
import { esc, formatearFechaHora, formatearMinutos, haceDiasISO } from "../util.js";
import { rendimiento, MAX_EFECTIVO_MIN, resumirFilas, fechaLocal } from "../domain/rendimiento.js";
import { plantillaCorta, etiquetaEstado } from "./auditoria/contexto.js";
import { mejorarTabla } from "../tablas.js";
import { barrasHorizontales, columnas, htmlTip } from "../graficos.js";

let dias = 7;

const pct = (n) => (n == null ? "—" : `${n} %`);
const claseRitmo = (r) => (r == null ? "" : r >= 100 ? "ok" : r >= 80 ? "espera" : "alerta");
const fechaCorta = (iso) => {
  const [a, m, d] = iso.split("-").map(Number);
  return new Date(a, m - 1, d).toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short" });
};

// `alVolver`: cuando la coordinación lo abre para un auditor, muestra su nombre y un botón para volver.
export async function render(contenedor, yo, { zona = "America/Bogota", alVolver = null } = {}) {
  const ajeno = !!alVolver;
  contenedor.innerHTML = `
    <div class="card">
      <div class="cabecera-card">
        <div class="acciones-fila">
          ${ajeno ? '<button class="btn btn-sm" id="hVolver">← Volver al equipo</button>' : ""}
          <h3>${ajeno ? `Histórico de ${esc(yo.nombre)}` : "Histórico y rendimiento"}</h3>
        </div>
        <select id="hPeriodo">
          <option value="7">Últimos 7 días</option>
          <option value="30">Últimos 30 días</option>
          <option value="90">Últimos 90 días</option>
        </select>
      </div>
      <p class="muted">Cuenta lo que ${ajeno ? "cerró" : "cerraste"} en el periodo. <strong>Ritmo</strong> = tiempo estándar de las plantillas ÷ ${ajeno ? "su" : "tu"} tiempo efectivo:
      100 % es ir justo al estándar; más de 100 %, más rápido. El tiempo efectivo de cada formulario va desde tu cierre anterior
      (o su asignación, si llegó después) hasta su cierre, sin pausas, esperas de ayuda, almuerzo, tiempo fuera del horario, ausencias ni revisiones, y con un tope de ${MAX_EFECTIVO_MIN} min.</p>
    </div>
    <div id="hCuerpo"><p class="muted">Cargando…</p></div>`;
  const $ = (s) => contenedor.querySelector(s);
  if (ajeno) $("#hVolver").addEventListener("click", alVolver);
  $("#hPeriodo").value = String(dias);
  $("#hPeriodo").addEventListener("change", (ev) => {
    dias = Number(ev.target.value);
    cargar();
  });

  const cargar = async () => {
    const cuerpo = $("#hCuerpo");
    cuerpo.innerHTML = '<p class="muted">Cargando…</p>';
    const desde = `${haceDiasISO(dias)}T00:00:00`;
    const desdeMs = Date.parse(desde) - 7 * 24 * 3600e3; // lo asignado antes del periodo también cuenta
    const [asignaciones, plantillas, pausasRegistradas, datosReloj] = await Promise.all([
      listarAsignaciones({ auditorId: yo.uid, cerradasDesdeISO: desde }),
      listarPlantillas(),
      listarPausas({ colaboradorId: yo.uid, desdeISO: new Date(desdeMs).toISOString() }).catch(() => []),
      prepararReloj({ desdeMs, auditorId: yo.uid }),
    ]);
    // Fuera de horario, almuerzo, ausencias y revisiones tampoco cuentan como tiempo trabajado.
    const pausas = pausasRegistradas.concat(tramosDePersona(datosReloj, yo, desdeMs, Date.now()));
    const sla = new Map(plantillas.map((p) => [p.plantilla, p.slaMinutos]));
    const forms = new Map((await obtenerFormularios(asignaciones.map((a) => a.codigo))).map((f) => [f.codigo, f]));
    const r = rendimiento(asignaciones.map((a) => {
      const f = forms.get(a.codigo);
      return { ...a, f, slaMin: a.tipo === "auditoria" ? sla.get(f?.plantilla) ?? null : null };
    }), { pausas, zona });
    const s = r.resumen;
    const maxDia = Math.max(1, ...r.dias.map((d) => d.validadas));

    cuerpo.innerHTML = `
      <div class="grid-metricas">
        <div class="metrica"><div class="etiqueta">Validadas</div><div class="valor">${s.validadas}</div></div>
        <div class="metrica"><div class="etiqueta">A tiempo</div><div class="valor">${pct(s.pctATiempo)}</div><div class="muted">${s.aTiempo} de ${s.validadas}</div></div>
        <div class="metrica"><div class="etiqueta">Ritmo</div><div class="valor"><span class="etiqueta-estado ${claseRitmo(s.ritmo)}" style="font-size:inherit">${pct(s.ritmo)}</span></div>
          <div class="muted">${formatearMinutos(s.estandarMin)} estándar en ${formatearMinutos(s.trabajadoMin)}</div></div>
        <div class="metrica"><div class="etiqueta">Promedio por formulario</div><div class="valor">${s.promedioMin == null ? "—" : formatearMinutos(s.promedioMin)}</div></div>
        <div class="metrica"><div class="etiqueta">Revisiones de auditoría</div><div class="valor">${s.revisiones}</div></div>
        <div class="metrica"><div class="etiqueta">No auditables</div><div class="valor">${s.noAuditables}</div>
          ${s.cerradasPorOtro || s.reasignadas ? `<div class="muted">${s.cerradasPorOtro} cerrada(s) por otro · ${s.reasignadas} reasignada(s)</div>` : ""}</div>
      </div>
      <div class="grid-2">
        <div class="card"><h3 style="margin-bottom:12px">Validadas por día</h3><div id="gMisDias"></div></div>
        <div class="card"><h3 style="margin-bottom:4px">Ritmo por plantilla</h3>
          <p class="muted" style="margin-bottom:12px">La línea punteada es el estándar (100 %). A la derecha, más rápido.</p><div id="gMisPlantillas"></div></div>
      </div>
      <div class="grid-2">
        <div class="card">
          <div class="cabecera-card"><h3>Formularios cerrados</h3><div class="acciones-fila"></div></div>
          <div class="tabla-alta"><table>
            <thead><tr><th>Código / tarea</th><th>Plantilla</th><th data-oculta>Proyecto</th><th>Tipo</th><th data-oculta>Asignado</th>
              <th>Cerrado</th><th>Tiempo efectivo</th><th>Estándar</th><th>Resultado</th></tr></thead>
            <tbody>${r.filas.slice().reverse().map((x) => `<tr>
              <td><span class="codigo">${esc(x.codigo)}</span><div class="muted codigo">${esc(x.f?.tarea ?? "")}</div></td>
              <td>${esc(plantillaCorta(x.f?.plantilla))}</td>
              <td class="muted">${esc(x.f?.proyecto ?? "")}</td>
              <td>${x.tipo === "revision" ? '<span class="chip">Revisión</span>' : "Auditoría"}</td>
              <td data-orden="${x.asignadoEnMs}" class="nowrap">${formatearFechaHora(x.asignadoEnMs)}</td>
              <td data-orden="${x.cerradoEnMs}" class="nowrap">${formatearFechaHora(x.cerradoEnMs)}</td>
              <td data-orden="${x.efectivoMin ?? ""}">${x.efectivoMin == null ? "—" : `<span class="${x.aTiempo === false ? "etiqueta-estado alerta" : ""}">${formatearMinutos(x.efectivoMin)}</span>`}</td>
              <td data-orden="${x.slaMin ?? ""}">${x.slaMin ? `${x.slaMin} min` : "—"}</td>
              <td>${etiquetaEstado(x.estado)}</td>
            </tr>`).join("") || `<tr><td colspan="9" class="muted">${ajeno ? "No cerró" : "No cerraste"} formularios en este periodo.</td></tr>`}</tbody>
          </table></div>
        </div>
        <div class="card">
          <h3 style="margin-bottom:10px">Por día</h3>
          <table>
            <thead><tr><th>Día</th><th>Validadas</th><th>A tiempo</th><th>Ritmo</th></tr></thead>
            <tbody>${r.dias.map((d) => `<tr>
              <td class="nowrap">${esc(fechaCorta(d.fecha))}</td>
              <td><div class="carga"><div class="barra"><span style="width:${Math.round((d.validadas / maxDia) * 100)}%"></span></div><span>${d.validadas}</span></div></td>
              <td>${pct(d.pctATiempo)}</td>
              <td title="${formatearMinutos(d.estandarMin)} estándar en ${formatearMinutos(d.trabajadoMin)}"><span class="etiqueta-estado ${claseRitmo(d.ritmo)}">${pct(d.ritmo)}</span></td>
            </tr>`).join("") || '<tr><td colspan="4" class="muted">Sin cierres.</td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
    mejorarTabla(cuerpo.querySelector(".tabla-alta table"), { id: "historico" });

    // Gráficos: todos los días del periodo (también los que no hubo cierres) y el ritmo por plantilla.
    const serie = [];
    for (let t = Date.parse(desde); t <= Date.now(); t += 24 * 3600e3) {
      const ymd = fechaLocal(t, zona);
      if (!serie.some((d) => d.fecha === ymd)) serie.push(r.dias.find((d) => d.fecha === ymd) ?? { fecha: ymd, validadas: 0, pctATiempo: null, ritmo: null });
    }
    columnas(cuerpo.querySelector("#gMisDias"), {
      columnas: serie.map((d) => ({ etiqueta: fechaCorta(d.fecha), valor: d.validadas,
        tip: htmlTip(fechaCorta(d.fecha), [["Validadas", String(d.validadas)], ["A tiempo", pct(d.pctATiempo)], ["Ritmo", pct(d.ritmo)]]) })),
      vacio: ajeno ? "No validó formularios en este periodo." : "No validaste formularios en este periodo.",
    });
    const porPlantilla = new Map();
    for (const x of r.filas.filter((f) => f.cuenta)) {
      const k = plantillaCorta(x.f?.plantilla) || "(sin plantilla)";
      (porPlantilla.get(k) ?? porPlantilla.set(k, []).get(k)).push(x);
    }
    const ritmoPlantillas = [...porPlantilla.entries()].map(([k, lista]) => ({ k, s: resumirFilas(lista) }))
      .filter((p) => p.s.ritmo != null).sort((a, b) => b.s.validadas - a.s.validadas);
    barrasHorizontales(cuerpo.querySelector("#gMisPlantillas"), {
      filas: ritmoPlantillas.map((p) => ({
        etiqueta: p.k, valor: p.s.ritmo, texto: pct(p.s.ritmo), nota: `${p.s.validadas} validada(s)`,
        tenue: p.s.validadas < 3,
        tip: htmlTip(p.k, [["Validadas", String(p.s.validadas)], ["A tiempo", pct(p.s.pctATiempo)], ["Promedio", p.s.promedioMin == null ? "—" : formatearMinutos(p.s.promedioMin)],
          ["Estándar / trabajado", `${formatearMinutos(p.s.estandarMin)} / ${formatearMinutos(p.s.trabajadoMin)}`]]),
      })),
      referencia: { valor: 100, etiqueta: "Estándar 100 %" }, max: 150,
      vacio: "Aún no hay formularios validados con tiempo estándar.",
    });
  };

  await cargar();
}
