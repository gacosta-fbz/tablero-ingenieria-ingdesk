import { test } from "node:test";
import assert from "node:assert/strict";
import { repartir, sugerirReparto, estadoJornada, bloqueEnCurso, disponibleParaBloque } from "../reparto.js";

const CO = {
  zonaHoraria: "America/Bogota",
  dias: { 1: { inicio: "07:00", fin: "16:30" }, 5: { inicio: "07:00", fin: "16:00" }, 6: null },
  almuerzoInicio: "12:00", almuerzoFin: "13:00",
};
// Lunes 7 de diciembre de 2026, hora de Bogotá (UTC-5).
const lunes = (h, m = 0) => Date.UTC(2026, 11, 7, h + 5, m);
const F = (codigo, minutos) => ({ codigo, minutos });
const contar = (r) => Object.fromEntries(r.reparto.map((x) => [x.auditorId, x.codigos.length]));

test("estadoJornada: en jornada (descuenta almuerzo), almuerzo, fuera, sin horario", () => {
  assert.deepEqual(estadoJornada(CO, lunes(9)), { estado: "en_jornada", minutosRestantes: 7 * 60 + 30 - 60 });
  assert.deepEqual(estadoJornada(CO, lunes(12, 30)), { estado: "almuerzo", minutosRestantes: 3 * 60 + 30 });
  assert.deepEqual(estadoJornada(CO, lunes(14)), { estado: "en_jornada", minutosRestantes: 150 });
  assert.equal(estadoJornada(CO, lunes(6, 59)).estado, "fuera");
  assert.equal(estadoJornada(CO, lunes(16, 30)).estado, "fuera");
  assert.equal(estadoJornada(CO, Date.UTC(2026, 11, 12, 15)).estado, "fuera", "sábado");
  assert.equal(estadoJornada(null).estado, "sin_horario");
  // Argentina (UTC-3): a las 9:00 de Bogotá son las 11:00 allá.
  assert.equal(estadoJornada({ ...CO, zonaHoraria: "America/Argentina/Buenos_Aires" }, lunes(9)).minutosRestantes, 270);
});

test("bloque en curso y disponibilidad para un bloque", () => {
  assert.equal(bloqueEnCurso({ pendientesInstalaciones: 3 }), "Instalaciones");
  assert.equal(bloqueEnCurso({ pendientesInstalaciones: 1, pendientesMantenimientos: 2 }), "ambos");
  assert.equal(bloqueEnCurso({}), null);
  const enJ = { estado: "en_jornada" };
  assert.equal(disponibleParaBloque({ jornada: enJ, bloque: null }, "Instalaciones"), true);
  assert.equal(disponibleParaBloque({ jornada: enJ, bloque: "Mantenimientos" }, "Instalaciones"), false);
  assert.equal(disponibleParaBloque({ jornada: { estado: "almuerzo" }, bloque: null }, "Instalaciones"), false);
  assert.equal(disponibleParaBloque({ jornada: { estado: "sin_horario" }, bloque: "Instalaciones" }, "Instalaciones"), true);
});

test("nivelar carga: el que tiene menos pendiente recibe más", () => {
  const forms = Array.from({ length: 8 }, (_, i) => F(`F${i}`, 15));
  const r = repartir(forms, [{ id: "a", cargaMin: 60 }, { id: "b", cargaMin: 0 }], "nivelar");
  assert.deepEqual(contar(r), { a: 2, b: 6 });
  assert.deepEqual(r.reparto.map((x) => x.totalMin), [90, 90]);
  assert.deepEqual(r.sinAsignar, []);
});

test("igual tiempo equilibra minutos; igual cantidad, formularios", () => {
  const forms = [F("T1", 20), F("T2", 20), F("V1", 10), F("V2", 10), F("V3", 10), F("V4", 10)];
  const t = repartir(forms, [{ id: "a", cargaMin: 100 }, { id: "b" }], "tiempo");
  assert.deepEqual(t.reparto.map((x) => x.minutos), [40, 40], "ignora la carga previa");
  const c = repartir(forms, [{ id: "a" }, { id: "b" }], "cantidad");
  assert.deepEqual(contar(c), { a: 3, b: 3 });
  assert.deepEqual(c.reparto[0].codigos, ["T1", "V1", "V3"], "alterna, del más antiguo al más nuevo");
});

test("cantidades fijas: se respetan y el resto se reparte entre los demás", () => {
  const forms = Array.from({ length: 10 }, (_, i) => F(`F${i}`, 10));
  const r = repartir(forms, [{ id: "a", fijo: 6 }, { id: "b" }, { id: "c" }], "nivelar");
  assert.deepEqual(contar(r), { a: 6, b: 2, c: 2 });
  const todo = repartir(forms.slice(0, 3), [{ id: "a", fijo: 2 }, { id: "b", fijo: 0 }], "nivelar");
  assert.deepEqual(contar(todo), { a: 2, b: 0 });
  assert.deepEqual(todo.sinAsignar, ["F2"], "si todos son fijos, lo que sobra no se asigna");
});

test("sugerir: llena cada cola hasta el objetivo o lo que le queda de jornada", () => {
  const forms = Array.from({ length: 20 }, (_, i) => F(`F${String(i).padStart(2, "0")}`, 15));
  const r = sugerirReparto(forms, [
    { id: "a", cargaMin: 30 },
    { id: "b", cargaMin: 0 },
    { id: "c", cargaMin: 0, capacidadMin: 30 },
    { id: "d", cargaMin: 75 },
  ], 60);
  assert.deepEqual(contar(r), { a: 2, b: 4, c: 2, d: 0 });
  assert.equal(r.codigos.length, 8);
  assert.deepEqual(r.codigos, forms.slice(0, 8).map((f) => f.codigo), "toma los más antiguos");
  assert.deepEqual(sugerirReparto(forms.slice(0, 1), [{ id: "a" }, { id: "b" }], 60).codigos, ["F00"]);
});

test("prioridad: Sitoc primero y, dentro de cada grupo, lo más antiguo", async () => {
  const { clavesPrioridad, esPrioritario, ordenarParaAsignar } = await import("../reparto.js");
  const claves = clavesPrioridad(" Sitoc , ,Otra ");
  assert.deepEqual(claves, ["sitoc", "otra"]);
  assert.equal(esPrioritario({ proyecto: "Contratista - Colombia - Cartagena - SITOC" }, claves), true);
  assert.equal(esPrioritario({ proyecto: "Proyecto - Colombia" }, claves), false);
  assert.equal(esPrioritario({ proyecto: "Sitoc" }, []), false);
  const lista = [
    { codigo: "A", proyecto: "Proyecto", enviadoEl: 1 },
    { codigo: "B", proyecto: "x Sitoc", enviadoEl: 5 },
    { codigo: "C", proyecto: "Proyecto", enviadoEl: 0 },
    { codigo: "D", proyecto: "Sitoc y", enviadoEl: 3 },
  ];
  assert.deepEqual(ordenarParaAsignar(lista, claves).map((f) => f.codigo), ["D", "B", "C", "A"]);
  assert.deepEqual(lista.map((f) => f.codigo), ["A", "B", "C", "D"], "no modifica la original");
  assert.deepEqual(ordenarParaAsignar(lista, []).map((f) => f.codigo), ["C", "A", "D", "B"]);
});

test("correcciones: cualquiera en jornada, sin importar el bloque en curso", async () => {
  const { disponibleParaBloque } = await import("../reparto.js");
  const s = { jornada: { estado: "en_jornada" }, bloque: "Mantenimientos" };
  assert.equal(disponibleParaBloque(s, "Instalaciones"), false);
  assert.equal(disponibleParaBloque(s, "Correcciones"), true);
  assert.equal(disponibleParaBloque({ jornada: { estado: "almuerzo" }, bloque: null }, "Correcciones"), false);
});
