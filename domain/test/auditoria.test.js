import { test } from "node:test";
import assert from "node:assert/strict";
import {
  repartirEquitativo, estadoValidacion, atraso, tiemposRealesPorPlantilla, estaViva, correoEsperado,
} from "../auditoria.js";

test("repartirEquitativo: bloques consecutivos, los primeros reciben uno más", () => {
  const r = repartirEquitativo(["a", "b", "c", "d", "e", "f", "g"], ["x", "y", "z"]);
  assert.deepEqual(r, [
    { auditorId: "x", codigos: ["a", "b", "c"] },
    { auditorId: "y", codigos: ["d", "e"] },
    { auditorId: "z", codigos: ["f", "g"] },
  ]);
  assert.deepEqual(repartirEquitativo(["a"], ["x", "y"]), [{ auditorId: "x", codigos: ["a"] }]);
  assert.deepEqual(repartirEquitativo(["a"], []), []);
  assert.equal(repartirEquitativo(["a", "b"], ["x", "x"]).length, 1, "ids repetidos cuentan una vez");
});

test("estadoValidacion: pendiente, falta RE, otro correo, cerrada por el auditor", () => {
  const aud = { correo: "ana@tablero.co", correoSytex: "Ana@Fibrazo.com" };
  const viva = { estado: "pendiente", tipo: "auditoria" };
  assert.equal(estadoValidacion(viva, { estadoSytex: "Enviado" }, null, aud).clave, "pendiente_sytex");
  const cerrada = { estadoSytex: "Aprobado", revisadoPor: "ana@fibrazo.com" };
  assert.equal(estadoValidacion(viva, cerrada, { estadoSytex: "Enviado" }, aud).clave, "falta_re");
  assert.equal(estadoValidacion(viva, cerrada, { estadoSytex: "Aprobado" }, aud).clave, "por_confirmar");
  const otro = estadoValidacion(viva, { estadoSytex: "Cancelado", revisadoPor: "beto@x.co" }, null, aud);
  assert.equal(otro.clave, "otro_correo");
  assert.match(otro.texto, /beto@x.co/);
  assert.equal(estadoValidacion({ estado: "completada", tipo: "auditoria" }, cerrada, null, aud).texto, "Validada");
  assert.equal(correoEsperado({ correo: "A@b.co" }), "a@b.co");
});

test("atraso respecto al SLA", () => {
  const t = Date.UTC(2026, 0, 1, 12);
  assert.deepEqual(atraso(t, 15, t + 20 * 60000), { minutos: 20, sla: 15, atrasada: true, exceso: 5 });
  assert.equal(atraso(t, 15, t + 10 * 60000).atrasada, false);
  assert.equal(atraso(t, null, t + 99 * 60000).atrasada, false);
  assert.equal(estaViva("esperando_sytex"), true);
  assert.equal(estaViva("devuelta"), false);
});

test("tiemposRealesPorPlantilla: mediana entre cierres consecutivos del mismo día", () => {
  const m = (h, min) => Date.UTC(2026, 0, 5, h, min);
  const f = (plantilla, ms, quien = "ana@x.co") => ({ plantilla, estadoSytex: "Aprobado", aprobadoEl: ms, canceladoEl: null, revisadoPor: quien });
  const forms = [
    f("INST", m(13, 0)), f("INST", m(13, 10)), f("INST", m(13, 22)), f("INST", m(13, 34)),
    f("MTTO", m(13, 42)),                        // 8 min
    f("INST", m(16, 0)),                         // hueco de 2h18: se descarta
    f("INST", m(16, 14)),                        // 14 min
    f("INST", m(13, 5), "beto@x.co"), f("INST", m(13, 20), "beto@x.co"), // 15 min
  ];
  const r = tiemposRealesPorPlantilla(forms, { minMuestras: 1 });
  assert.equal(r.INST.muestras, 5); // 10, 12, 12, 14, 15
  assert.equal(r.INST.mediana, 12);
  assert.equal(r.MTTO.mediana, 8);
  assert.equal(tiemposRealesPorPlantilla(forms).MTTO, undefined, "con pocas muestras no se sugiere nada");
});
