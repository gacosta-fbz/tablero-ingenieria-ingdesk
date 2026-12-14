import { test } from "node:test";
import assert from "node:assert/strict";
import { rendimiento, fechaLocal, MAX_EFECTIVO_MIN } from "../rendimiento.js";

const M = 60000;
// Lunes 7 dic 2026, 08:00 en Bogotá (13:00 UTC).
const t0 = Date.UTC(2026, 11, 7, 13, 0);
const A = (codigo, asig, cierre, extra = {}) => ({
  codigo, tipo: "auditoria", estado: "completada", asignadoEnMs: t0 + asig * M, cerradoEnMs: cierre == null ? null : t0 + cierre * M, slaMin: 15, ...extra,
});

test("tiempo efectivo: desde lo último entre la asignación y el cierre anterior, sin pausas", () => {
  // Paquete de 3 asignado a las 8:00; cierra a las 8:12, 8:40 y 9:00.
  // Pausa activa de 8:15 a 8:30 → el segundo formulario lleva 28 − 15 = 13 min.
  const pausas = [{ tipo: "activa", inicioMs: t0 + 15 * M, finMs: t0 + 30 * M, cuenta: true }];
  const { filas, resumen } = rendimiento([A("F1", 0, 12), A("F2", 0, 40), A("F3", 0, 60, { slaMin: 10 })], { pausas });
  assert.deepEqual(filas.map((f) => f.efectivoMin), [12, 13, 20]);
  assert.deepEqual(filas.map((f) => f.aTiempo), [true, true, false]);
  assert.equal(resumen.validadas, 3);
  assert.equal(resumen.aTiempo, 2);
  assert.equal(resumen.pctATiempo, 67);
  assert.equal(resumen.estandarMin, 40);
  assert.equal(resumen.trabajadoMin, 45);
  assert.equal(resumen.ritmo, 89);
  assert.equal(resumen.promedioMin, 15);
});

test("excluye pendientes, cuenta revisiones y no auditables aparte, limita los huecos largos", () => {
  const lista = [
    A("F1", 0, 10),
    A("F2", 0, 2000), // al día siguiente: se limita
    A("P", 0, null, { estado: "pendiente" }),
    A("R", 0, 30, { tipo: "revision" }),
    A("N", 0, 40, { estado: "no_auditable" }),
    A("X", 0, 50, { estado: "cerrada_por_otro" }),
    A("D", 0, 55, { estado: "devuelta" }),
  ];
  const { filas, resumen, dias } = rendimiento(lista);
  assert.equal(filas.length, 6);
  assert.equal(filas.find((f) => f.codigo === "F2").efectivoMin, MAX_EFECTIVO_MIN);
  assert.equal(filas.find((f) => f.codigo === "X").efectivoMin, null);
  assert.equal(resumen.validadas, 2);
  assert.equal(resumen.revisiones, 1);
  assert.equal(resumen.noAuditables, 1);
  assert.equal(resumen.cerradasPorOtro, 1);
  assert.equal(resumen.reasignadas, 1);
  assert.deepEqual(dias.map((d) => [d.fecha, d.validadas]), [["2026-12-08", 1], ["2026-12-07", 1]]);
  assert.equal(fechaLocal(Date.UTC(2026, 11, 8, 3, 0)), "2026-12-07", "las 22:00 de Bogotá siguen siendo el 7");
});

test("rendimiento: si cerró fuera de horario estaba trabajando; la noche anterior no cuenta", async () => {
  const { tramosFueraDeHorario } = await import("../pausas.js");
  const h = { zonaHoraria: "America/Bogota", almuerzoInicio: "12:00", almuerzoFin: "13:00",
    dias: { 1: { inicio: "07:00", fin: "16:30" }, 2: { inicio: "07:00", fin: "16:30" } } };
  const co = (x) => Date.parse(`${x}-05:00`);
  const tramos = tramosFueraDeHorario(co("2026-12-14T16:00:00"), co("2026-12-15T09:00:00"), h);
  const r = rendimiento([
    { codigo: "A", tipo: "auditoria", estado: "completada", asignadoEnMs: co("2026-12-14T16:00:00"), cerradoEnMs: co("2026-12-14T17:00:00"), slaMin: 60 },
    { codigo: "B", tipo: "auditoria", estado: "completada", asignadoEnMs: co("2026-12-14T16:00:00"), cerradoEnMs: co("2026-12-15T07:30:00"), slaMin: 60 },
  ], { pausas: tramos });
  assert.equal(r.filas[0].efectivoMin, 60, "cerró a las 5 p. m.: trabajó de 4 a 5");
  assert.equal(r.filas[1].efectivoMin, 30, "la noche no cuenta; de 7:00 a 7:30 sí");
});
