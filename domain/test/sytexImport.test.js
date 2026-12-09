import { test } from "node:test";
import assert from "node:assert/strict";
import { derivarFamilia, parsearCSV, filasACampos, planearUpsert, parsearFechaSytex } from "../sytexImport.js";

test("derivarFamilia: reconoce Instalaciones y Mantenimientos, ignora mayúsculas", () => {
  assert.equal(derivarFamilia("Ops - Instalaciones - Traslados"), "Instalaciones");
  assert.equal(derivarFamilia("ops - mantenimientos - Correctivo"), "Mantenimientos");
  assert.equal(derivarFamilia("Ops - Otra cosa"), null);
  assert.equal(derivarFamilia(""), null);
});

test("parsearCSV: filas simples separadas por coma", () => {
  const filas = parsearCSV("a,b,c\n1,2,3\n");
  assert.deepEqual(filas, [["a", "b", "c"], ["1", "2", "3"]]);
});

test("parsearCSV: respeta comillas con comas y saltos de línea embebidos", () => {
  const csv = 'Código,Notas\nFO-1,"Comentario, con coma"\nFO-2,"Línea 1\nLínea 2"\n';
  const filas = parsearCSV(csv);
  assert.deepEqual(filas, [
    ["Código", "Notas"],
    ["FO-1", "Comentario, con coma"],
    ["FO-2", "Línea 1\nLínea 2"],
  ]);
});

test("parsearCSV: comillas escapadas como \"\"", () => {
  const csv = 'Código,Notas\nFO-1,"Dijo ""hola"""\n';
  const filas = parsearCSV(csv);
  assert.equal(filas[1][1], 'Dijo "hola"');
});

test("filasACampos: mapea encabezado a objetos", () => {
  const filas = [["Código", "Estado"], ["FO-1", "Enviado"]];
  const campos = filasACampos(filas);
  assert.deepEqual(campos, [{ Código: "FO-1", Estado: "Enviado" }]);
});

test("parsearFechaSytex: entiende ISO 8601", () => {
  assert.equal(parsearFechaSytex("2026-08-11T03:00:00.000Z"), Date.parse("2026-08-11T03:00:00.000Z"));
});

test("parsearFechaSytex: entiende DD/MM/AAAA HH:mm como hora de Colombia (UTC-5)", () => {
  assert.equal(parsearFechaSytex("11/08/2026 03:00"), Date.UTC(2026, 7, 11, 8, 0, 0));
});

test("parsearFechaSytex: ISO sin zona (como lo produce el adaptador de xlsx) es hora de pared en la zona de Sytex", () => {
  assert.equal(parsearFechaSytex("2026-08-11T03:00:00"), Date.UTC(2026, 7, 11, 8, 0, 0));
  // Si Sytex exporta en hora de Argentina (UTC-3)
  assert.equal(parsearFechaSytex("2026-08-11T03:00:00", "America/Argentina/Buenos_Aires"), Date.UTC(2026, 7, 11, 6, 0, 0));
  // Cerca de medianoche no se corre de día
  assert.equal(parsearFechaSytex("2026-12-31T23:30:00"), Date.UTC(2027, 0, 1, 4, 30, 0));
});

test("parsearFechaSytex: dos fechas ISO sin zona del mismo formulario dan una resta de horas correcta", () => {
  const enviado = parsearFechaSytex("2026-08-11T03:00:00");
  const aprobado = parsearFechaSytex("2026-08-13T15:00:00");
  assert.equal((aprobado - enviado) / (1000 * 60 * 60), 60);
});

test("parsearFechaSytex: solo fecha ISO da medianoche en la zona de Sytex", () => {
  assert.equal(parsearFechaSytex("2026-08-11"), Date.UTC(2026, 7, 11, 5, 0, 0));
});

test("parsearFechaSytex: vacío o null da null", () => {
  assert.equal(parsearFechaSytex(""), null);
  assert.equal(parsearFechaSytex(null), null);
  assert.equal(parsearFechaSytex(undefined), null);
});

test("planearUpsert: crea cuando no existe el formulario", () => {
  const fila = { "Código": "FO-1", "Plantilla": "Ops - Instalaciones - Traslados", "Estado": "Enviado" };
  const r = planearUpsert(null, fila);
  assert.equal(r.accion, "crear");
  assert.equal(r.patch.familia, "Instalaciones");
  assert.equal(r.patch.codigo, "FO-1");
});

test("planearUpsert: sin cambios si el estado y fechas representan el mismo instante aunque el texto difiera", () => {
  const existente = {
    estadoSytex: "Enviado",
    enviadoEl: parsearFechaSytex("2026-01-01T05:00:00.000Z"),
    aprobadoEl: null, canceladoEl: null, revisadoPor: null, aprobadoPor: null,
  };
  const fila = { "Código": "FO-1", "Plantilla": "x", "Estado": "Enviado", "Enviado el": "01/01/2026" };
  const r = planearUpsert(existente, fila);
  assert.equal(r.accion, "sin_cambios");
});

test("planearUpsert: detecta que un formulario pasó de Enviado a Aprobado, sin perder lo demás", () => {
  const existente = {
    estadoSytex: "Enviado",
    enviadoEl: parsearFechaSytex("2026-01-01"),
    aprobadoEl: null, canceladoEl: null, revisadoPor: null, aprobadoPor: null,
  };
  const fila = {
    "Código": "FO-1", "Plantilla": "x", "Estado": "Aprobado",
    "Enviado el": "2026-01-01", "Aprobado el": "2026-01-03", "Aprobado por": "jgonzalez@fibrazo.com",
  };
  const r = planearUpsert(existente, fila);
  assert.equal(r.accion, "actualizar");
  assert.equal(r.patch.estadoSytex, "Aprobado");
  assert.equal(r.patch.aprobadoEl, parsearFechaSytex("2026-01-03"));
  // enviadoEl no cambió, así que no debería venir en el patch (solo lo que cambió)
  assert.equal("enviadoEl" in r.patch, false);
});
