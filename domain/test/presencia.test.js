import { test } from "node:test";
import assert from "node:assert/strict";
import { estadoConexion } from "../presencia.js";

const A = Date.parse("2026-12-14T22:00:00Z");

test("presencia: en línea por Realtime; en segundo plano; respaldo por última actividad; visto hace…", () => {
  assert.equal(estadoConexion({ enLinea: { visible: true }, ahoraMs: A }).estado, "conectado");
  assert.equal(estadoConexion({ enLinea: { visible: false }, ahoraMs: A }).estado, "en_segundo_plano");
  assert.equal(estadoConexion({ ultimaActividadMs: A - 2 * 60000, ahoraMs: A }).conectado, true);
  assert.equal(estadoConexion({ ultimaActividadMs: A - 30 * 60000, ahoraMs: A }).texto, "Desconectado · visto hace 30 min");
  assert.equal(estadoConexion({ ultimaActividadMs: A - 5 * 3600e3, ahoraMs: A }).texto, "Desconectado · visto hace 5 h");
  assert.equal(estadoConexion({ ultimaActividadMs: A - 3 * 86400e3, ahoraMs: A }).texto, "Desconectado · visto hace 3 días");
  assert.equal(estadoConexion({ ahoraMs: A }).estado, "nunca");
});
