// Pruebas de 0016: última actividad (respaldo de la presencia en línea).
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

const ultima = async (id) => (await pool.query("select ultima_actividad from colaboradores where id = $1", [id])).rows[0].ultima_actividad;

test("marcar_actividad: cada quien marca la suya, como mucho una vez por minuto; la coordinación la ve", async () => {
  assert.equal(await ultima(auditor), null);
  await como(auditor, (c) => c.query("select marcar_actividad()"));
  const primera = await ultima(auditor);
  assert.ok(primera);
  assert.equal(await ultima(coord), null, "no marca a los demás");
  await como(auditor, (c) => c.query("select marcar_actividad()"));
  assert.equal((await ultima(auditor)).getTime(), primera.getTime(), "antes de un minuto no vuelve a escribir");
  await pool.query("update colaboradores set ultima_actividad = now() - interval '5 minutes' where id = $1", [auditor]);
  await como(auditor, (c) => c.query("select marcar_actividad()"));
  assert.ok((await ultima(auditor)) > primera);
  const vista = await como(coord, (c) => c.query("select id, ultima_actividad from colaboradores where id = $1", [auditor]));
  assert.ok(vista.rows[0].ultima_actividad);
  await pool.query("update colaboradores set activo = false where id = $1", [auditor]);
  await pool.query("update colaboradores set ultima_actividad = null where id = $1", [auditor]);
  await como(auditor, (c) => c.query("select marcar_actividad()"));
  assert.equal(await ultima(auditor), null, "un inactivo no marca");
});
