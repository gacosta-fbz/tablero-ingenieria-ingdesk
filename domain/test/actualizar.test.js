import { test } from "node:test";
import assert from "node:assert/strict";
import { codigosPorActualizar, listaParaSytex, resumenTrasImportar, GRUPOS_ACTUALIZAR } from "../actualizar.js";

const formularios = new Map([
  ["FO-1", { tarea: "TA-1", estadoSytex: "Enviado" }],
  ["FO-2", { tarea: "TA-2", estadoSytex: "Enviado" }],
  ["FO-3", { tarea: "TA-3", estadoSytex: "Enviado" }],
  ["FO-9", { tarea: "TA-9", estadoSytex: "Aprobado" }],
]);
const rePorTarea = new Map([
  ["TA-1", { codigo: "FO-R1", estadoSytex: "Enviado" }],
  ["TA-2", { codigo: "FO-R2", estadoSytex: "Aprobado" }],
  ["TA-3", { codigo: "FO-R3", estadoSytex: "Enviado" }],
]);
const asignaciones = [
  { codigo: "FO-2", tipo: "auditoria", estado: "pendiente", asignadoEnMs: 2 },
  { codigo: "FO-1", tipo: "auditoria", estado: "pendiente", asignadoEnMs: 1 },
  { codigo: "FO-3", tipo: "auditoria", estado: "no_auditable_solicitada", asignadoEnMs: 3 },
  { codigo: "FO-9", tipo: "revision", estado: "esperando_sytex", asignadoEnMs: 4 },
  { codigo: "FO-1", tipo: "revision", estado: "pendiente", asignadoEnMs: 5 },
];
const alertas = [
  { tipo: "generar_correccion", codigo: "FO-7", estado: "abierta" },
  { tipo: "eliminar_correccion", codigo: "FO-8", estado: "resuelta" },
  { tipo: "cerrado_por_otro", codigo: "FO-6", estado: "abierta" },
];

test("agrupa lo asignado y lo relacionado", () => {
  const g = codigosPorActualizar({ asignaciones, formularios, rePorTarea, alertas });
  assert.deepEqual(g.pendientes, ["FO-1", "FO-2"], "por antigüedad de asignación");
  assert.deepEqual(g.re, ["FO-R1", "FO-R3"], "solo RE en Enviado, también de no auditables");
  assert.deepEqual(g.revisiones, ["FO-9", "FO-1"]);
  assert.deepEqual(g.no_auditables, ["FO-3"]);
  assert.deepEqual(g.correcciones, ["FO-7"], "solo alertas abiertas de corrección");
});

test("lista para Sytex: grupos elegidos, sin repetidos, en mayúsculas", () => {
  const g = codigosPorActualizar({ asignaciones, formularios, rePorTarea, alertas });
  assert.deepEqual(listaParaSytex(g, GRUPOS_ACTUALIZAR.map((x) => x.clave)), ["FO-1", "FO-2", "FO-R1", "FO-R3", "FO-9", "FO-3", "FO-7"]);
  assert.deepEqual(listaParaSytex(g, ["re"]), ["FO-R1", "FO-R3"]);
  assert.deepEqual(listaParaSytex({ pendientes: [" fo-5 ", "FO-5"] }, ["pendientes"]), ["FO-5"]);
});

test("resumen tras importar", () => {
  const r = resumenTrasImportar({ "FO-1": "Enviado", "FO-2": "Enviado", "FO-3": "Enviado", "FO-X": "Enviado" },
    new Map([["FO-1", { estadoSytex: "Aprobado" }], ["FO-2", { estadoSytex: "Enviado" }], ["FO-3", { estadoSytex: "Cancelado" }]]));
  assert.deepEqual(r, { total: 4, cambiaron: 2, siguenEnviado: 1, sinDato: 1 });
});
