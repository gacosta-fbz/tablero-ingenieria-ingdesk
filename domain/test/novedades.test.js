import { test } from "node:test";
import assert from "node:assert/strict";
import { situacionNovedad, ordenarNovedades } from "../novedades.js";

const T0 = Date.UTC(2026, 11, 9, 15, 0);
const M = 60000;
const n = (extra) => ({ id: "x", tipo: "ayuda", estado: "abierta", creadaEnMs: T0, ultimaActualizacionMs: T0, ...extra });

test("bloqueo: pide actualizar a los 30 min sin noticias y propone reasignar pasados 30 min", () => {
  const b = n({ tipo: "bloqueo" });
  assert.deepEqual(
    [situacionNovedad(b, T0 + 29 * M).debeActualizar, situacionNovedad(b, T0 + 30 * M).debeActualizar],
    [false, true],
  );
  assert.equal(situacionNovedad(b, T0 + 30 * M).proponerReasignar, false);
  assert.equal(situacionNovedad(b, T0 + 31 * M).proponerReasignar, true);
  const actualizado = { ...b, ultimaActualizacionMs: T0 + 25 * M };
  const s = situacionNovedad(actualizado, T0 + 40 * M);
  assert.equal(s.minutosSinActualizar, 15);
  assert.equal(s.debeActualizar, false, "se actualizó hace 15 min");
  assert.equal(s.proponerReasignar, true, "pero sigue bloqueado desde hace 40");
  assert.equal(situacionNovedad({ ...b, estado: "cerrada" }, T0 + 90 * M).debeActualizar, false);
});

test("ayuda y ausencia no piden actualización; la ausencia se vence al pasar la hora de regreso", () => {
  assert.equal(situacionNovedad(n(), T0 + 90 * M).debeActualizar, false);
  const a = n({ tipo: "ausencia", regresoEstimadoMs: T0 + 60 * M });
  assert.equal(situacionNovedad(a, T0 + 59 * M).ausenciaVencida, false);
  assert.equal(situacionNovedad(a, T0 + 61 * M).ausenciaVencida, true);
  assert.equal(situacionNovedad(n({ tipo: "ausencia" }), T0 + 600 * M).ausenciaVencida, false, "sin hora de regreso");
});

test("orden para la coordinación: sin atender primero, luego bloqueos sin noticias, luego el resto", () => {
  const lista = [
    n({ id: "cerrada", estado: "cerrada", creadaEnMs: T0 - 100 * M }),
    n({ id: "atendida", estado: "en_atencion", creadaEnMs: T0 - 90 * M }),
    n({ id: "bloqueo-viejo", tipo: "bloqueo", estado: "en_atencion", creadaEnMs: T0 - 80 * M, ultimaActualizacionMs: T0 - 45 * M }),
    n({ id: "ausencia-nueva", tipo: "ausencia", creadaEnMs: T0 - 5 * M }),
    n({ id: "ayuda-nueva", creadaEnMs: T0 - 2 * M }),
    n({ id: "ayuda-vieja", creadaEnMs: T0 - 10 * M }),
  ];
  assert.deepEqual(ordenarNovedades(lista, T0).map((x) => x.id),
    ["ayuda-vieja", "ayuda-nueva", "ausencia-nueva", "bloqueo-viejo", "atendida", "cerrada"]);
});
