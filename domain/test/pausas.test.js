import { test } from "node:test";
import assert from "node:assert/strict";
import { minutosEnPausa, atrasoNeto, estadoPausas, jornadaEn, pausasPendientesMin, tramosFueraDeHorario, tramosSinReloj, textoMotivos } from "../pausas.js";

const M = 60000;
// Martes 8 de diciembre de 2026, 10:00 en Bogotá (UTC-5).
const T = Date.UTC(2026, 11, 8, 15, 0);
const p = (extra) => ({ id: Math.random().toString(36), tipo: "activa", cuenta: true, inicioMs: T, finMs: T + 15 * M, ...extra });

test("minutosEnPausa: solapes una sola vez; la de ayuda solo para su formulario; las que no cuentan se ignoran", () => {
  const pausas = [
    p({ inicioMs: T, finMs: T + 15 * M }),                                  // activa 15
    p({ tipo: "falla", inicioMs: T + 10 * M, finMs: T + 30 * M }),          // falla, se solapa 5
    p({ tipo: "ayuda", codigo: "FO-1", inicioMs: T + 40 * M, finMs: T + 50 * M }),
    p({ inicioMs: T + 60 * M, finMs: T + 65 * M, cuenta: false }),          // menos de 10 min: no cuenta
  ];
  assert.equal(minutosEnPausa(T - 60 * M, T + 120 * M, pausas), 30);
  assert.equal(minutosEnPausa(T - 60 * M, T + 120 * M, pausas, "FO-1"), 40);
  assert.equal(minutosEnPausa(T + 20 * M, T + 120 * M, pausas, "FO-2"), 10, "recorta al intervalo");
  assert.equal(minutosEnPausa(T, T + 20 * M, [p({ finMs: null })]), 20, "una pausa abierta cuenta hasta ahora");
});

test("atrasoNeto descuenta las pausas del tiempo del formulario", () => {
  const pausas = [p({ inicioMs: T + 5 * M, finMs: T + 20 * M })];
  const r = atrasoNeto(T, 15, T + 25 * M, pausas, "FO-1");
  assert.deepEqual(r, { minutos: 10, bruto: 25, pausados: 15, motivos: { activa: 15 }, sla: 15, atrasada: false, exceso: 0 });
  assert.equal(atrasoNeto(T, 15, T + 25 * M, [], "FO-1").atrasada, true);
});

test("estadoPausas: jornada, pausas del día, en curso, exceso y si puede iniciar", () => {
  assert.equal(jornadaEn(T), "AM");
  assert.equal(jornadaEn(T + 3 * 60 * M), "PM");
  assert.equal(jornadaEn(T, "America/Argentina/Buenos_Aires"), "PM", "en Argentina ya son las 12");
  const tomadaAM = p({ jornada: "AM", inicioMs: T - 60 * M, finMs: T - 45 * M });
  let e = estadoPausas([tomadaAM], T);
  assert.equal(e.jornada, "AM");
  assert.ok(e.am);
  assert.equal(e.puedeIniciar, false);
  e = estadoPausas([tomadaAM], T + 3 * 60 * M);
  assert.equal(e.puedeIniciar, true, "en la tarde puede tomar la PM");
  const corta = p({ jornada: "AM", inicioMs: T - 30 * M, finMs: T - 25 * M, cuenta: false });
  assert.equal(estadoPausas([corta], T).puedeIniciar, true, "la que no contó no gasta la jornada");
  const enCurso = p({ jornada: "AM", inicioMs: T - 20 * M, finMs: null });
  e = estadoPausas([enCurso], T, { sugeridaMin: 15 });
  assert.equal(e.enCurso, enCurso);
  assert.equal(e.minutosEnCurso, 20);
  assert.equal(e.excedida, true);
  const falla = p({ tipo: "falla", inicioMs: T - 5 * M, finMs: null });
  e = estadoPausas([enCurso, falla], T);
  assert.equal(e.enCurso, falla, "la falla manda");
  assert.equal(e.puedeIniciar, false);
});

test("pausasPendientesMin: lo que queda por tomar hoy", () => {
  assert.equal(pausasPendientesMin(estadoPausas([], T), 15), 30);
  assert.equal(pausasPendientesMin(estadoPausas([p({ jornada: "AM", inicioMs: T - 60 * M, finMs: T - 45 * M })], T), 15), 15);
  assert.equal(pausasPendientesMin(estadoPausas([], T + 3 * 60 * M), 15), 15);
});

const HORARIO = {
  zonaHoraria: "America/Bogota", almuerzoInicio: "12:00", almuerzoFin: "13:00",
  dias: { 1: { inicio: "07:00", fin: "16:30" }, 2: { inicio: "07:00", fin: "16:30" }, 3: { inicio: "07:00", fin: "16:30" },
    4: { inicio: "07:00", fin: "16:30" }, 5: { inicio: "07:00", fin: "16:00" }, 6: null, 7: null },
};
const co = (s) => Date.parse(`${s}-05:00`);

test("reloj: de viernes 15:30 a lunes 8:00 solo corren 90 min (noches y fin de semana no cuentan)", () => {
  const d = co("2026-12-11T15:30:00"), h = co("2026-12-14T08:00:00");
  const t = atrasoNeto(d, 60, h, tramosFueraDeHorario(d, h, HORARIO));
  assert.equal(t.minutos, 90);
  assert.deepEqual(Object.keys(t.motivos), ["fuera_horario"]);
});

test("reloj: el almuerzo de 12 a 1 no cuenta; una revisión detiene los demás formularios pero no a sí misma", () => {
  const d = co("2026-12-14T11:30:00"), h = co("2026-12-14T13:30:00");
  const tramos = tramosSinReloj({ desdeMs: d, hastaMs: h, horario: HORARIO,
    revisiones: [{ codigo: "FO-R", iniciadoEnMs: co("2026-12-14T13:00:00"), respondidoEnMs: h }] });
  const otro = atrasoNeto(d, 60, h, tramos, "FO-1");
  assert.equal(otro.minutos, 30);
  assert.deepEqual(otro.motivos, { almuerzo: 60, revision: 30 });
  assert.equal(atrasoNeto(d, null, h, tramos, "FO-R").minutos, 60, "la revisión misma solo descuenta el almuerzo");
  assert.match(textoMotivos(otro), /Reloj detenido 1 h 30 min: Almuerzo 1 h · Atendiendo una revisión 30 min/);
});

test("reloj: una ausencia avisada detiene el reloj hasta que se cierra, o hasta la hora de regreso que dio", () => {
  const d = co("2026-12-14T08:00:00"), h = co("2026-12-14T11:00:00");
  const cerrada = tramosSinReloj({ desdeMs: d, hastaMs: h, ausencias: [{ creadaEnMs: co("2026-12-14T09:00:00"), cerradaEnMs: co("2026-12-14T10:00:00") }] });
  assert.equal(atrasoNeto(d, 60, h, cerrada).minutos, 120);
  const conRegreso = tramosSinReloj({ desdeMs: d, hastaMs: h, ausencias: [{ creadaEnMs: co("2026-12-14T09:00:00"), regresoEstimadoMs: co("2026-12-14T09:30:00") }] });
  assert.equal(atrasoNeto(d, 60, h, conRegreso).minutos, 150);
  const abierta = tramosSinReloj({ desdeMs: d, hastaMs: h, ausencias: [{ creadaEnMs: co("2026-12-14T10:00:00") }] });
  assert.equal(atrasoNeto(d, 60, h, abierta).minutos, 120);
});

test("reloj: sin horario configurado no se descuenta nada por horario", () => {
  assert.deepEqual(tramosFueraDeHorario(co("2026-12-14T08:00:00"), co("2026-12-14T20:00:00"), null), []);
  const noche = tramosFueraDeHorario(co("2026-12-14T15:00:00"), co("2026-12-14T20:00:00"), HORARIO);
  assert.deepEqual(noche.map((t) => t.tipo), ["fuera_horario"]);
  assert.equal(Math.round((noche[0].finMs - noche[0].inicioMs) / 60000), 210);
});
