// Pruebas de 0011: prioridad de reparto por proyecto y resolución de alertas por lote.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, como, crearUsuario, reiniciarBase } from "./db.mjs";

let coord, auditor;

before(async () => {
  await reiniciarBase();
  coord = await crearUsuario("co@x.co", { nombre: "Coord", coord: true });
  auditor = await crearUsuario("au@x.co", { nombre: "Auditor", auditor: true });
});
after(() => pool.end());

test("la prioridad por proyecto viene en Sitoc y la cambia solo un coordinador", async () => {
  const antes = (await pool.query("select prioridad_proyectos from ajustes")).rows[0];
  assert.equal(antes.prioridad_proyectos, "Sitoc");
  await assert.rejects(como(auditor, (c) => c.query("select guardar_prioridad_reparto('X')")), /coordinador/);
  await como(coord, (c) => c.query("select guardar_prioridad_reparto($1)", [" Sitoc ,, Otra Empresa ,"]));
  const despues = (await pool.query("select prioridad_proyectos from ajustes")).rows[0];
  assert.equal(despues.prioridad_proyectos, "Sitoc, Otra Empresa");
  await como(coord, (c) => c.query("select guardar_prioridad_reparto('')"));
  assert.equal((await pool.query("select prioridad_proyectos from ajustes")).rows[0].prioridad_proyectos, "");
});

test("resolver_alertas marca varias de una vez y salta las de no auditable", async () => {
  const ids = (await pool.query(`insert into alertas (tipo, codigo, detalle) values
    ('cerrado_por_otro', 'FO-1', 'a'), ('cerrado_por_otro', 'FO-2', 'b'),
    ('generar_correccion', 'FO-3', 'c'), ('no_auditable', 'FO-4', 'd') returning id`)).rows.map((r) => r.id);
  await assert.rejects(como(auditor, (c) => c.query("select resolver_alertas($1, 'x')", [ids])), /coordinador/);
  await assert.rejects(como(coord, (c) => c.query("select resolver_alertas($1, 'x')", [[]])), /ninguna alerta/);
  const n = (await como(coord, (c) => c.query("select resolver_alertas($1, $2) n", [ids, "Revisadas en lote"]))).rows[0].n;
  assert.equal(n, 3);
  const filas = (await pool.query("select codigo, estado, resolucion, resuelta_por from alertas order by codigo")).rows;
  assert.deepEqual(filas.map((f) => f.estado), ["resuelta", "resuelta", "resuelta", "abierta"]);
  assert.equal(filas[0].resolucion, "Revisadas en lote");
  assert.equal(filas[0].resuelta_por, coord);
  // Repetir no cuenta las ya resueltas.
  assert.equal((await como(coord, (c) => c.query("select resolver_alertas($1, null) n", [ids]))).rows[0].n, 0);
});
