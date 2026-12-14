// Pruebas de 0012: las correcciones se asignan y se validan como auditorías.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, como, crearUsuario, reiniciarBase } from "./db.mjs";

const INST = "Ops - Instalaciones - Instalación de Cliente";
const CORR_INST = "Ops - Instalaciones - Correcion instalaciones";
const RE = "Ops - Registro - Comprobación eléctrica";
const T0 = Date.UTC(2026, 11, 1, 13, 0, 0);
const H = 3_600_000;
let coord, ana;

const fila = (codigo, plantilla, tarea, estado = "Enviado", extra = {}) => ({
  codigo, plantilla, proyecto: "P", tarea, estadoSytex: estado, enviadoEl: T0,
  aprobadoEl: estado === "Aprobado" ? T0 + H : null, canceladoEl: estado === "Cancelado" ? T0 + H : null,
  revisadoPor: null, aprobadoPor: null, ...extra,
});
const rpc = (uid, fn, args) => como(uid, async (c) => {
  const n = Object.keys(args);
  const r = await c.query(`select to_json(public.${fn}(${n.map((k, i) => `${k} => $${i + 1}`).join(", ")})) as r`, Object.values(args));
  return r.rows[0].r;
});
const importar = (filas) => rpc(coord, "importar_sytex_lote", {
  p_filas: JSON.stringify(filas), p_total_filas: filas.length, p_sin_cambios: 0, p_importacion_id: null,
});
const asignar = (reparto, tipo = "auditoria") => rpc(coord, "asignar_formularios", { p_reparto: JSON.stringify(reparto), p_tipo: tipo, p_nota: null });

before(async () => {
  await reiniciarBase();
  coord = await crearUsuario("coord@x.co", { nombre: "Coordinadora", coord: true });
  ana = await crearUsuario("a1@x.co", { nombre: "Ana", auditor: true, correoSytex: "ana@fibrazo.com" });
});
after(() => pool.end());

test("las correcciones tienen tiempo estándar (el de su principal) y se puede cambiar", async () => {
  const { rows } = await pool.query("select plantilla, sla_minutos from plantillas where tipo = 'correccion' order by plantilla");
  assert.ok(rows.every((r) => r.sla_minutos > 0), JSON.stringify(rows));
  assert.equal(rows.find((r) => r.plantilla === CORR_INST).sla_minutos, 15, "el menor de sus principales (Instalación 15, Traslados 20)");
  await rpc(coord, "actualizar_sla_plantilla", { p_plantilla: CORR_INST, p_sla_minutos: 8 });
  assert.equal((await pool.query("select sla_minutos from plantillas where plantilla = $1", [CORR_INST])).rows[0].sla_minutos, 8);
});

test("una corrección en Enviado se asigna y se valida al cerrarla, sin esperar el RE", async () => {
  // Principal cancelado, su corrección en Enviado y un RE todavía en Enviado en la misma tarea.
  await importar([fila("FO-1", INST, "T1", "Cancelado"), fila("FO-C1", CORR_INST, "T1"), fila("RE-1", RE, "T1")]);
  await assert.rejects(asignar([{ auditorId: ana, codigos: ["RE-1"] }]), /principales o correcciones/);
  const r = await asignar([{ auditorId: ana, codigos: ["FO-C1"] }]);
  assert.equal(r.formularios, 1);
  const carga = (await pool.query("select * from asignaciones where codigo = 'FO-C1'")).rows[0];
  assert.equal(carga.estado, "pendiente");
  await importar([fila("FO-C1", CORR_INST, "T1", "Aprobado", { revisadoPor: "ana@fibrazo.com" }), fila("RE-1", RE, "T1")]);
  const a = (await pool.query("select estado, cerrado_por_correo from asignaciones where codigo = 'FO-C1'")).rows[0];
  assert.deepEqual(a, { estado: "completada", cerrado_por_correo: "ana@fibrazo.com" });
});

test("el principal sí sigue esperando su RE", async () => {
  await importar([fila("FO-2", INST, "T2"), fila("RE-2", RE, "T2")]);
  await asignar([{ auditorId: ana, codigos: ["FO-2"] }]);
  await importar([fila("FO-2", INST, "T2", "Aprobado", { revisadoPor: "ana@fibrazo.com" }), fila("RE-2", RE, "T2")]);
  assert.equal((await pool.query("select estado from asignaciones where codigo = 'FO-2'")).rows[0].estado, "pendiente");
});

test("solo cuenta «Revisado por»: con «Aprobado por» y sin revisor queda cerrada por otro", async () => {
  await importar([fila("FO-3", INST, "T3")]);
  await asignar([{ auditorId: ana, codigos: ["FO-3"] }]);
  await importar([fila("FO-3", INST, "T3", "Aprobado", { aprobadoPor: "ana@fibrazo.com" })]);
  const a = (await pool.query("select estado from asignaciones where codigo = 'FO-3'")).rows[0];
  assert.equal(a.estado, "cerrada_por_otro");
  const alerta = (await pool.query("select detalle from alertas where tipo = 'cerrado_por_otro' and codigo = 'FO-3'")).rows[0];
  assert.ok(alerta, "queda la alerta para la coordinación");
});
