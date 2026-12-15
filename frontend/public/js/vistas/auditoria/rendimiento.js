// Auditoría → Rendimiento (coordinación): cómo va cada auditor en el periodo.
// Mismo cálculo que el "Histórico y rendimiento" de cada auditor
// (domain/rendimiento.js), con el reloj que descuenta pausas, horario,
// almuerzo, ausencias y revisiones (js/reloj.js).
import { listarAsignaciones, obtenerFormularios, listarPausas, listarHorarios } from "../../api.js";
import { esc, formatearMinutos, haceDiasISO } from "../../util.js";
import { rendimiento, resumirFilas, porDiaDe, MUESTRA_MINIMA, fechaLocal } from "../../domain/rendimiento.js";
import { prepararReloj, tramosDePersona } from "../../reloj.js";
import { barrasHorizontales, columnas, htmlTip } from "../../graficos.js";
import { mejorarTabla } from "../../tablas.js";
import { htmlPresencia } from "../../presencia.js";
import * as historico from "../historicoAuditor.js";

let dias = 7;
const ZONA = "America/Bogota";
const pct = (n) => (n == null ? "—" : `${n} %`);
const claseRitmo = (r) => (r == null ? "" : r >= 100 ? "ok" : r >= 80 ? "espera" : "alerta");
const diaCorto = (ymd) => {
  const [a, m, d] = ymd.split("-").map(Number);
  return new Date(a, m - 1, d).toLocaleDateString("es-CO", { weekday: "short", day: "numeric" });
};

export async function render(contenedor, ctx) {
  // Clic en un auditor (tabla o barras) → su histórico, igual al que él ve.
  const abrirAuditor = async (uid) => {
    const aud = ctx.auditores.find((a) => a.uid === uid);
    if (!aud) return;
    const horarios = await listarHorarios().catch(() => []);
    const zona = horarios.find((h) => h.pais.trim().toLowerCase() === (aud.pais ?? "").trim().toLowerCase())?.zonaHoraria ?? ZONA;
    contenedor.innerHTML = "";
    await historico.render(contenedor, aud, { zona, alVolver: () => render(contenedor, ctx) });
    window.scrollTo({ top: 0 });
  };
  contenedor.innerHTML = `
    <div class="card">
      <div class="cabecera-card">
        <div>
          <h3>Rendimiento del equipo</h3>
          <p class="muted">Lo que cada auditor validó en el periodo. <strong>Ritmo</strong> = tiempo estándar ÷ tiempo efectivo
          (100 % = justo al estándar). El tiempo efectivo no cuenta pausas, esperas de ayuda, almuerzo, fuera de horario,
          ausencias ni revisiones. Con menos de ${MUESTRA_MINIMA} validadas el ritmo se muestra tenue: es poca muestra.</p>
        </div>
        <div class="acciones-fila">
          <select id="rPeriodo">
            <option value="0">Hoy</option>
            <option value="7">Últimos 7 días</option>
            <option value="30">Últimos 30 días</option>
            <option value="90">Últimos 90 días</option>
          </select>
        </div>
      </div>
    </div>
    <div id="rCuerpo"><p class="muted">Cargando…</p></div>`;
  const $ = (s) => contenedor.querySelector(s);
  $("#rPeriodo").value = String(dias);
  $("#rPeriodo").addEventListener("change", (ev) => { dias = Number(ev.target.value); cargar(); });

  const cargar = async () => {
    const cuerpo = $("#rCuerpo");
    cuerpo.innerHTML = '<p class="muted">Cargando…</p>';
    const desdeISO = `${haceDiasISO(dias)}T00:00:00`;
    const desdeMs = new Date(desdeISO).getTime();
    const previo = desdeMs - 7 * 24 * 3600e3; // lo asignado antes del periodo y cerrado dentro también cuenta
    const [asignaciones, pausas, reloj] = await Promise.all([
      listarAsignaciones({ cerradasDesdeISO: new Date(previo).toISOString() }),
      listarPausas({ desdeISO: new Date(previo).toISOString() }).catch(() => []),
      prepararReloj({ desdeMs: previo }),
    ]);
    const forms = new Map((await obtenerFormularios(asignaciones.map((a) => a.codigo))).map((f) => [f.codigo, f]));
    const ahora = Date.now();

    const porAuditor = ctx.auditores.map((aud) => {
      const suyas = asignaciones.filter((a) => a.auditorId === aud.uid).map((a) => {
        const f = forms.get(a.codigo);
        return { ...a, f, slaMin: a.tipo === "auditoria" ? ctx.sla(f?.plantilla) ?? null : null };
      });
      const susPausas = pausas.filter((p) => p.colaboradorId === aud.uid).concat(tramosDePersona(reloj, aud, previo, ahora));
      const r = rendimiento(suyas, { pausas: susPausas, zona: ZONA });
      const filas = r.filas.filter((x) => x.cerradoEnMs >= desdeMs);
      return { aud, filas, resumen: resumirFilas(filas) };
    });
    const todas = porAuditor.flatMap((x) => x.filas);
    const equipo = resumirFilas(todas);
    const diasEquipo = porDiaDe(todas).reverse();

    // Todos los días del periodo, aunque no haya cierres (para no esconder huecos).
    const serie = [];
    for (let t = desdeMs; t <= ahora; t += 24 * 3600e3) {
      const ymd = fechaLocal(t, ZONA);
      if (serie.some((s) => s.fecha === ymd)) continue;
      serie.push(diasEquipo.find((d) => d.fecha === ymd) ?? { fecha: ymd, validadas: 0, pctATiempo: null, ritmo: null });
    }

    const ordenados = porAuditor.slice().sort((a, b) => b.resumen.validadas - a.resumen.validadas || a.aud.nombre.localeCompare(b.aud.nombre));
    const tipAud = (x) => htmlTip(x.aud.nombre, [
      ["Validadas", String(x.resumen.validadas)],
      ["A tiempo", pct(x.resumen.pctATiempo)],
      ["Ritmo", pct(x.resumen.ritmo)],
      ["Promedio por formulario", x.resumen.promedioMin == null ? "—" : formatearMinutos(x.resumen.promedioMin)],
      ["Estándar / trabajado", `${formatearMinutos(x.resumen.estandarMin)} / ${formatearMinutos(x.resumen.trabajadoMin)}`],
      x.resumen.revisiones ? ["Revisiones atendidas", String(x.resumen.revisiones)] : null,
    ]);

    cuerpo.innerHTML = `
      <div class="grid-metricas">
        <div class="metrica"><div class="etiqueta">Validadas (equipo)</div><div class="valor">${equipo.validadas}</div>
          <div class="muted">${porAuditor.filter((x) => x.resumen.validadas).length} de ${porAuditor.length} auditores</div></div>
        <div class="metrica"><div class="etiqueta">A tiempo</div><div class="valor">${pct(equipo.pctATiempo)}</div><div class="muted">${equipo.aTiempo} de ${equipo.validadas}</div></div>
        <div class="metrica"><div class="etiqueta">Ritmo del equipo</div><div class="valor"><span class="etiqueta-estado ${claseRitmo(equipo.ritmo)}" style="font-size:inherit">${pct(equipo.ritmo)}</span></div>
          <div class="muted">${formatearMinutos(equipo.estandarMin)} estándar en ${formatearMinutos(equipo.trabajadoMin)}</div></div>
        <div class="metrica"><div class="etiqueta">Promedio por formulario</div><div class="valor">${equipo.promedioMin == null ? "—" : formatearMinutos(equipo.promedioMin)}</div></div>
        <div class="metrica"><div class="etiqueta">Cerradas por otro · no auditables</div><div class="valor">${equipo.cerradasPorOtro} · ${equipo.noAuditables}</div></div>
      </div>
      <div class="grid-2">
        <div class="card"><h3 style="margin-bottom:4px">Validadas por auditor</h3>
          <p class="muted" style="margin-bottom:12px">Pasa el mouse por una barra para ver el detalle; haz clic para abrir su histórico.</p><div id="gValidadas"></div></div>
        <div class="card"><h3 style="margin-bottom:4px">Ritmo por auditor</h3>
          <p class="muted" style="margin-bottom:12px">La línea punteada es el estándar (100 %). A la derecha, más rápido que el estándar.</p><div id="gRitmo"></div></div>
      </div>
      <div class="card"><h3 style="margin-bottom:12px">Validadas por día (equipo)</h3><div id="gDias"></div></div>
      <div class="card">
        <div class="cabecera-card"><h3>Detalle por auditor</h3><div class="acciones-fila"></div></div>
        <div class="tabla-scroll"><table id="tRend">
          <thead><tr><th>Auditor</th><th>Validadas</th><th>A tiempo</th><th>Ritmo</th><th>Promedio</th><th data-oculta>Estándar</th><th data-oculta>Trabajado</th>
            <th>Revisiones</th><th>No auditables</th><th>Cerradas por otro</th><th data-oculta>Reasignadas</th></tr></thead>
          <tbody>${ordenados.map((x) => { const s = x.resumen; return `<tr>
            <td>${htmlPresencia(x.aud.uid)} <a href="#" class="enlace" data-auditor="${esc(x.aud.uid)}" title="Ver su histórico">${esc(x.aud.nombre)}</a>${s.validadas && s.validadas < MUESTRA_MINIMA ? ' <span class="muted">(poca muestra)</span>' : ""}</td>
            <td data-orden="${s.validadas}">${s.validadas}</td>
            <td data-orden="${s.pctATiempo ?? -1}">${pct(s.pctATiempo)}</td>
            <td data-orden="${s.ritmo ?? -1}"><span class="etiqueta-estado ${claseRitmo(s.ritmo)}">${pct(s.ritmo)}</span></td>
            <td data-orden="${s.promedioMin ?? ""}">${s.promedioMin == null ? "—" : formatearMinutos(s.promedioMin)}</td>
            <td data-orden="${s.estandarMin}">${formatearMinutos(s.estandarMin)}</td>
            <td data-orden="${s.trabajadoMin}">${formatearMinutos(s.trabajadoMin)}</td>
            <td>${s.revisiones}</td><td>${s.noAuditables}</td><td>${s.cerradasPorOtro}</td><td>${s.reasignadas}</td>
          </tr>`; }).join("") || '<tr><td colspan="11" class="muted">No hay auditores activos.</td></tr>'}</tbody>
        </table></div>
      </div>`;

    barrasHorizontales($("#gValidadas"), {
      filas: ordenados.map((x) => ({ id: x.aud.uid, etiqueta: x.aud.nombre, valor: x.resumen.validadas, texto: String(x.resumen.validadas), tip: tipAud(x) })),
      vacio: "Nadie validó formularios en este periodo.",
    });
    const conRitmo = ordenados.filter((x) => x.resumen.ritmo != null).sort((a, b) => b.resumen.ritmo - a.resumen.ritmo);
    barrasHorizontales($("#gRitmo"), {
      filas: conRitmo.map((x) => ({
        id: x.aud.uid, etiqueta: x.aud.nombre, valor: x.resumen.ritmo, texto: pct(x.resumen.ritmo), tip: tipAud(x),
        tenue: x.resumen.validadas < MUESTRA_MINIMA, nota: x.resumen.validadas < MUESTRA_MINIMA ? `${x.resumen.validadas} validada(s)` : "",
      })),
      referencia: { valor: 100, etiqueta: "Estándar 100 %" },
      max: 150,
      vacio: "Aún no hay formularios validados con tiempo estándar en este periodo.",
    });
    columnas($("#gDias"), {
      columnas: serie.map((d) => ({
        etiqueta: diaCorto(d.fecha), valor: d.validadas,
        tip: htmlTip(diaCorto(d.fecha), [["Validadas", String(d.validadas)], ["A tiempo", pct(d.pctATiempo)], ["Ritmo", pct(d.ritmo)]]),
      })),
      vacio: "Sin validaciones en este periodo.",
    });
    mejorarTabla($("#tRend"), { id: "rendimiento-equipo" });
    cuerpo.querySelectorAll("[data-auditor]").forEach((el) => el.addEventListener("click", (ev) => { ev.preventDefault(); abrirAuditor(el.dataset.auditor); }));
    cuerpo.querySelectorAll("#gValidadas .g-fila, #gRitmo .g-fila").forEach((el, i, todas) => {
      const uid = el.dataset.uid;
      if (!uid) return;
      el.style.cursor = "pointer";
      el.addEventListener("click", () => abrirAuditor(uid));
      el.addEventListener("keydown", (ev) => { if (ev.key === "Enter") abrirAuditor(uid); });
    });
  };

  await cargar();
}
