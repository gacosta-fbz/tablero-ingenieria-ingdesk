import { test } from "node:test";
import assert from "node:assert/strict";
import { minutosEnPausa, atrasoNeto, estadoPausas, jornadaEn, pausasPendientesMin } from "../pausas.js";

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
  assert.deepEqual(r, { minutos: 10, bruto: 25, pausados: 15, sla: 15, atrasada: false, exceso: 0 });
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
