import { test } from "node:test";
import assert from "node:assert/strict";
import { PLANTILLA_ETAPAS, puedeIniciarEtapa, validarExclusionRevisor } from "../interventoria.js";

test("PLANTILLA_ETAPAS tiene las 13 etapas en orden 0..12", () => {
  assert.equal(PLANTILLA_ETAPAS.length, 13);
  PLANTILLA_ETAPAS.forEach((e, i) => assert.equal(e.indice, i));
});

test("puedeIniciarEtapa: la etapa 0 siempre puede iniciar", () => {
  const etapas = [{ indice: 0, estado: "pendiente" }];
  assert.equal(puedeIniciarEtapa(etapas, 0).ok, true);
});

test("puedeIniciarEtapa: bloquea si la anterior no está finalizada", () => {
  const etapas = [
    { indice: 0, estado: "finalizada" },
    { indice: 1, estado: "en_curso" },
    { indice: 2, estado: "pendiente" },
  ];
  const r = puedeIniciarEtapa(etapas, 2);
  assert.equal(r.ok, false);
});

test("puedeIniciarEtapa: permite si la anterior ya finalizó", () => {
  const etapas = [
    { indice: 0, estado: "finalizada" },
    { indice: 1, estado: "finalizada" },
    { indice: 2, estado: "pendiente" },
  ];
  assert.equal(puedeIniciarEtapa(etapas, 2).ok, true);
});

test("puedeIniciarEtapa: una etapa ya en curso admite sumar otro responsable (no es 'reinicio')", () => {
  const etapas = [
    { indice: 0, estado: "en_curso" },
  ];
  assert.equal(puedeIniciarEtapa(etapas, 0).ok, true);
});

test("validarExclusionRevisor: bloquea si el revisor participó en la etapa que revisa", () => {
  const etapas = [
    { indice: 2, responsables: ["ana", "beto"] },
    { indice: 3, responsables: [] },
  ];
  const r = validarExclusionRevisor(etapas, 3, ["ana"]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.conflictos, ["ana"]);
});

test("validarExclusionRevisor: permite si el revisor es distinto a todos los analistas", () => {
  const etapas = [
    { indice: 2, responsables: ["ana", "beto"] },
    { indice: 3, responsables: [] },
  ];
  const r = validarExclusionRevisor(etapas, 3, ["carla"]);
  assert.equal(r.ok, true);
});

test("validarExclusionRevisor: etapa 7 revisa 5 y 6 a la vez — excluye a los responsables de ambas", () => {
  const etapas = [
    { indice: 5, responsables: ["ana"] },
    { indice: 6, responsables: ["beto"] },
    { indice: 7, responsables: [] },
  ];
  assert.equal(validarExclusionRevisor(etapas, 7, ["ana"]).ok, false);
  assert.equal(validarExclusionRevisor(etapas, 7, ["beto"]).ok, false);
  assert.equal(validarExclusionRevisor(etapas, 7, ["carla"]).ok, true);
});

test("validarExclusionRevisor: no aplica si la etapa no es de revisión", () => {
  const etapas = [{ indice: 1, responsables: ["ana"] }];
  const r = validarExclusionRevisor(etapas, 1, ["ana"]);
  assert.equal(r.ok, true);
});

import { validarAsignacionEtapa, duracionEtapa, metricasInterventoria, revisoresDe } from "../interventoria.js";

test("puedeIniciarEtapa: una etapa anterior descartada (no aplica) cuenta como cerrada", () => {
  const etapas = [{ indice: 0, estado: "descartada" }, { indice: 1, estado: "pendiente" }];
  assert.equal(puedeIniciarEtapa(etapas, 1).ok, true);
});

test("revisoresDe: la 7 revisa la 5 y la 6; la 11 revisa 8, 9 y 10", () => {
  assert.deepEqual(revisoresDe(5), [7]);
  assert.deepEqual(revisoresDe(10), [11]);
  assert.deepEqual(revisoresDe(4), []);
});

test("validarAsignacionEtapa: un solo responsable donde corresponde", () => {
  const r = validarAsignacionEtapa([], 2, ["a", "b"]);
  assert.equal(r.ok, false);
  assert.match(r.error, /un solo responsable/);
  assert.equal(validarAsignacionEtapa([], 0, ["a", "b", "c"]).ok, true);
});

test("validarAsignacionEtapa: exclusión en los dos sentidos", () => {
  const etapas = [
    { indice: 5, responsables: ["ana"] },
    { indice: 6, responsables: ["beto"] },
    { indice: 7, responsables: ["rev"] },
  ];
  // a) el revisor de la 7 no puede ser quien trabajó en 5 o 6
  assert.deepEqual(validarAsignacionEtapa(etapas, 7, ["beto"]).conflictos, ["beto"]);
  // b) en la 6 no puede trabajar quien ya revisa la 7
  assert.deepEqual(validarAsignacionEtapa(etapas, 6, ["rev", "caro"]).conflictos, ["rev"]);
  assert.equal(validarAsignacionEtapa(etapas, 4, ["rev"]).ok, true); // la 4 no tiene revisor
});

test("duracionEtapa: descuenta pausas y mide tramo abierto", () => {
  const h = 3_600_000;
  const ev = [
    { tipo: "responsables", timestampMs: 0 },
    { tipo: "iniciada", timestampMs: 1 * h },
    { tipo: "pausada", timestampMs: 3 * h },
    { tipo: "reanudada", timestampMs: 4 * h },
    { tipo: "finalizada", timestampMs: 6 * h },
  ];
  const d = duracionEtapa(ev, 100 * h);
  assert.equal(d.activoMs, 4 * h);
  assert.equal(d.pausadoMs, 1 * h);
  assert.equal(d.inicioMs, 1 * h);
  assert.equal(d.finMs, 6 * h);
  assert.equal(d.abierta, false);

  const abierta = duracionEtapa([{ tipo: "iniciada", timestampMs: 0 }], 2 * h);
  assert.equal(abierta.activoMs, 2 * h);
  assert.equal(abierta.abierta, true);
});

test("duracionEtapa: reabrir continúa sumando tiempo", () => {
  const h = 3_600_000;
  const d = duracionEtapa([
    { tipo: "iniciada", timestampMs: 0 },
    { tipo: "finalizada", timestampMs: 2 * h },
    { tipo: "reabierta", timestampMs: 10 * h },
    { tipo: "finalizada", timestampMs: 11 * h },
  ], 50 * h);
  assert.equal(d.activoMs, 3 * h);
  assert.equal(d.finMs, 11 * h);
});

test("metricasInterventoria: promedio por etapa solo con finalizadas; fase solo si está completa", () => {
  const h = 3_600_000;
  const etapas = [
    { proyectoId: "p1", indice: 1, estado: "finalizada" },
    { proyectoId: "p1", indice: 2, estado: "finalizada" },
    { proyectoId: "p1", indice: 3, estado: "finalizada" },
    { proyectoId: "p2", indice: 1, estado: "finalizada" },
    { proyectoId: "p2", indice: 2, estado: "en_curso" },
  ];
  const ev = (desde, hasta) => [{ tipo: "iniciada", timestampMs: desde }, ...(hasta != null ? [{ tipo: "finalizada", timestampMs: hasta }] : [])];
  const eventos = {
    "p1:1": ev(0, 2 * h), "p1:2": ev(2 * h, 3 * h), "p1:3": ev(3 * h, 4 * h),
    "p2:1": ev(0, 4 * h), "p2:2": ev(4 * h, null),
  };
  const m = metricasInterventoria(etapas, eventos, 10 * h);
  assert.equal(m.porEtapa[1].promedioHoras, 3); // (2 + 4) / 2
  assert.equal(m.porEtapa[2].promedioHoras, 1); // solo p1 (p2 sigue en curso)
  const faseI = m.porFase.find((f) => f.fase === "I");
  assert.equal(faseI.proyectos, 1); // p2 aún no completa la fase I
  assert.equal(faseI.promedioHoras, 4);
  assert.equal(m.porProyecto.p2.horasTrabajadas, 4 + 6);
  assert.equal(m.porProyecto.p1.etapasCerradas, 3);
});
