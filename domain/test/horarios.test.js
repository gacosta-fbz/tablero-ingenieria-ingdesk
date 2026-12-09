import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validarHorario, convertirHora, diferenciaHoras, horarioEnZona, resumenHorario, fechaEnZona,
} from "../horarios.js";

const CO = "America/Bogota";
const AR = "America/Argentina/Buenos_Aires";
const DIAS = {
  1: { inicio: "07:00", fin: "16:30" }, 2: { inicio: "07:00", fin: "16:30" }, 3: { inicio: "07:00", fin: "16:30" },
  4: { inicio: "07:00", fin: "16:30" }, 5: { inicio: "07:00", fin: "16:00" }, 6: null, 7: null,
};
const H = { pais: "Argentina", zonaHoraria: AR, dias: DIAS, almuerzoInicio: "12:00", almuerzoFin: "13:00" };

test("validarHorario: acepta el horario base y detecta errores", () => {
  assert.deepEqual(validarHorario(H), []);
  assert.match(validarHorario({ ...H, dias: { ...DIAS, 2: { inicio: "17:00", fin: "08:00" } } }).join(), /Martes: el inicio/);
  assert.match(validarHorario({ ...H, dias: { ...DIAS, 3: { inicio: "7:00", fin: "16:00" } } }).join(), /Miércoles: hora inválida/);
  assert.match(validarHorario({ ...H, dias: {} }).join(), /al menos un día/);
  assert.match(validarHorario({ ...H, almuerzoFin: "" }).join(), /inicio y fin/);
  assert.match(validarHorario({ ...H, zonaHoraria: "" }).join(), /zona/);
});

test("convertirHora: Argentina va 2 horas adelante de Colombia", () => {
  assert.deepEqual(convertirHora("07:00", AR, CO, "2026-12-07"), { hhmm: "05:00", dias: 0 });
  assert.deepEqual(convertirHora("16:30", CO, AR, "2026-12-07"), { hhmm: "18:30", dias: 0 });
  assert.deepEqual(convertirHora("23:00", CO, AR, "2026-12-07"), { hhmm: "01:00", dias: 1 });
  assert.deepEqual(convertirHora("01:00", AR, CO, "2026-12-07"), { hhmm: "23:00", dias: -1 });
  assert.equal(convertirHora("25:00", AR, CO, "2026-12-07"), null);
  assert.equal(diferenciaHoras(CO, AR, Date.UTC(2026, 11, 7, 15)), 2);
  assert.equal(diferenciaHoras(AR, CO, Date.UTC(2026, 11, 7, 15)), -2);
});

test("convertirHora respeta el horario de verano del destino", () => {
  // Madrid: UTC+1 en invierno, UTC+2 en verano; Bogotá siempre UTC-5.
  assert.equal(convertirHora("07:00", CO, "Europe/Madrid", "2026-01-12").hhmm, "13:00");
  assert.equal(convertirHora("07:00", CO, "Europe/Madrid", "2026-07-13").hhmm, "14:00");
});

test("horarioEnZona: la semana del horario argentino vista en Colombia", () => {
  const ahora = Date.UTC(2026, 11, 9, 15); // miércoles
  const filas = horarioEnZona(H, CO, ahora);
  assert.equal(filas.length, 7);
  assert.equal(filas[0].nombre, "Lunes");
  assert.deepEqual(filas[0].inicioLocal, { hhmm: "05:00", dias: 0 });
  assert.equal(filas[4].finLocal.hhmm, "14:00");
  assert.equal(filas[5].inicio, null);
  assert.equal(fechaEnZona(ahora, AR), "2026-12-09");
});

test("resumenHorario agrupa días seguidos con la misma jornada", () => {
  assert.equal(resumenHorario(DIAS), "L-J 07:00–16:30 · V 07:00–16:00");
  assert.equal(resumenHorario({ 1: { inicio: "08:00", fin: "12:00" }, 3: { inicio: "08:00", fin: "12:00" } }), "L 08:00–12:00 · X 08:00–12:00");
  assert.equal(resumenHorario({}), "Sin días de trabajo");
});
