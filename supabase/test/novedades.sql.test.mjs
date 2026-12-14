// Pruebas de las solicitudes del colaborador (0007): ayuda, bloqueo y ausencia.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, como, crearUsuario, reiniciarBase } from "./db.mjs";

let coord, auditor, otro, apoyo;

const rpc = (uid, fn, args) => como(uid, async (c) => {
  const n = Object.keys(args);
  const r = await c.query(`select public.${fn}(${n.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`, Object.values(args));
  return r.rows[0].r;
});
const ver = (uid, sql) => como(uid, async (c) => (await c.query(sql)).rows);

before(async () => {
  await reiniciarBase();
  coord = await crearUsuario("co@x.co", { nombre: "Coord", coord: true });
  auditor = await crearUsuario("au@x.co", { nombre: "Auditor", auditor: true, familia: "Instalaciones" });
  otro = await crearUsuario("ot@x.co", { nombre: "Otro", auditor: true, familia: "Instalaciones" });
  apoyo = await crearUsuario("ap@x.co", { nombre: "Apoyo", apoyo: true });
});
after(() => pool.end());

test("el auditor pide ayuda; la ve él, la coordinación y (desde 0010) sus compañeros activos", async () => {
  const id = await rpc(auditor, "crear_novedad", { p_tipo: "ayuda", p_detalle: "  No sé si la foto de la roseta sirve ", p_codigo: " fo-26-1 " });
  const [n] = (await pool.query("select * from novedades where id = $1", [id])).rows;
  assert.equal(n.estado, "abierta");
  assert.equal(n.codigo, "FO-26-1");
  assert.equal(n.detalle, "No sé si la foto de la roseta sirve");
  assert.equal(n.regreso_estimado, null);
  assert.equal((await ver(auditor, "select id from novedades")).length, 1);
  assert.equal((await ver(coord, "select id from novedades")).length, 1);
  assert.equal((await ver(otro, "select id from novedades")).length, 1);
  assert.equal((await ver(apoyo, "select id from novedades")).length, 1);
});

test("validaciones al crear", async () => {
  await assert.rejects(rpc(auditor, "crear_novedad", { p_tipo: "chisme", p_detalle: "x" }), /Tipo/);
  await assert.rejects(rpc(auditor, "crear_novedad", { p_tipo: "bloqueo", p_detalle: "   " }), /Cuéntale/);
  await assert.rejects(rpc(auditor, "crear_novedad", { p_tipo: "ausencia", p_detalle: "cita", p_regreso_estimado: "2000-01-01T00:00:00Z" }), /ya pasó/);
  const id = await rpc(auditor, "crear_novedad", { p_tipo: "ausencia", p_detalle: "Cita médica", p_regreso_estimado: new Date(Date.now() + 3600e3).toISOString() });
  assert.ok((await pool.query("select regreso_estimado from novedades where id = $1", [id])).rows[0].regreso_estimado);
  await pool.query("update colaboradores set activo = false where id = $1", [otro]);
  await assert.rejects(rpc(otro, "crear_novedad", { p_tipo: "ayuda", p_detalle: "x" }), /no está activo/);
  await pool.query("update colaboradores set activo = true where id = $1", [otro]);
});

test("conversación: el colaborador actualiza; la coordinación responde y la pone en atención", async () => {
  const id = await rpc(auditor, "crear_novedad", { p_tipo: "bloqueo", p_detalle: "Sytex no carga" });
  await pool.query("update novedades set ultima_actualizacion = now() - interval '40 minutes' where id = $1", [id]);
  await rpc(auditor, "comentar_novedad", { p_novedad: id, p_texto: "Sigue caído, probé otro navegador" });
  let [n] = (await pool.query("select * from novedades where id = $1", [id])).rows;
  assert.ok(Date.now() - n.ultima_actualizacion.getTime() < 60e3, "cuenta como actualización");
  assert.equal(n.estado, "abierta");
  await rpc(coord, "comentar_novedad", { p_novedad: id, p_texto: "Ya escalé a soporte" });
  [n] = (await pool.query("select * from novedades where id = $1", [id])).rows;
  assert.equal(n.estado, "en_atencion");
  assert.equal(n.atendida_por, coord);
  await assert.rejects(rpc(otro, "comentar_novedad", { p_novedad: id, p_texto: "hola" }), /No puedes/);
  await assert.rejects(rpc(auditor, "comentar_novedad", { p_novedad: id, p_texto: " " }), /Escribe/);
  assert.equal((await ver(auditor, `select texto from novedad_mensajes where novedad_id = '${id}'`)).length, 2);
  assert.equal((await ver(otro, `select texto from novedad_mensajes where novedad_id = '${id}'`)).length, 0);
});

test("atender y cerrar", async () => {
  const id = await rpc(auditor, "crear_novedad", { p_tipo: "ayuda", p_detalle: "duda", p_codigo: "FO-66" });
  await assert.rejects(rpc(auditor, "atender_novedad", { p_novedad: id }), /propia/);
  await rpc(coord, "atender_novedad", { p_novedad: id });
  assert.equal((await pool.query("select estado from novedades where id = $1", [id])).rows[0].estado, "en_atencion");
  await assert.rejects(rpc(otro, "cerrar_novedad", { p_novedad: id }), /No puedes/);
  await rpc(auditor, "cerrar_novedad", { p_novedad: id, p_cierre: "Resuelto, gracias" });
  const [n] = (await pool.query("select * from novedades where id = $1", [id])).rows;
  assert.equal(n.estado, "cerrada");
  assert.equal(n.cerrada_por, auditor);
  assert.equal(n.cierre, "Resuelto, gracias");
  await rpc(coord, "cerrar_novedad", { p_novedad: id });
  await assert.rejects(rpc(auditor, "comentar_novedad", { p_novedad: id, p_texto: "otra" }), /cerrada/);
});

test("nadie escribe directo en las tablas", async () => {
  await assert.rejects(como(auditor, (c) => c.query("insert into novedades (colaborador_id, tipo, detalle) values ($1, 'ayuda', 'x')", [auditor])), /row-level/);
});

test("ayuda entre todos (0010): los compañeros la ven y responden; lo demás sigue siendo privado", async () => {
  const ayuda = await rpc(auditor, "crear_novedad", { p_tipo: "ayuda", p_detalle: "¿Alguien sabe leer este OTDR?", p_codigo: "FO-77" });
  const bloqueo = await rpc(auditor, "crear_novedad", { p_tipo: "bloqueo", p_detalle: "sin internet" });
  const ids = (await ver(otro, "select id from novedades")).map((r) => r.id);
  assert.ok(ids.includes(ayuda), "el compañero ve la ayuda");
  assert.ok(!ids.includes(bloqueo), "pero no el bloqueo");
  assert.ok((await ver(apoyo, "select id from novedades")).some((r) => r.id === ayuda), "el apoyo también la ve");
  await assert.rejects(rpc(otro, "comentar_novedad", { p_novedad: bloqueo, p_texto: "hola" }), /No puedes/);
  await assert.rejects(rpc(auditor, "atender_novedad", { p_novedad: ayuda }), /propia/);
  await rpc(otro, "comentar_novedad", { p_novedad: ayuda, p_texto: "Sí: la pérdida está dentro del rango" });
  const [n] = (await pool.query("select * from novedades where id = $1", [ayuda])).rows;
  assert.equal(n.estado, "en_atencion");
  assert.equal(n.atendida_por, otro);
  assert.ok((await pool.query("select fin from pausas where novedad_id = $1", [ayuda])).rows[0].fin, "su respuesta reanuda el reloj");
  assert.equal((await ver(otro, `select texto from novedad_mensajes where novedad_id = '${ayuda}'`)).length, 1);
  await assert.rejects(rpc(otro, "cerrar_novedad", { p_novedad: ayuda }), /No puedes cerrar/);
  await pool.query("update colaboradores set activo = false where id = $1", [otro]);
  assert.equal((await ver(otro, "select id from novedades")).length, 0, "inactivo no ve nada");
  await pool.query("update colaboradores set activo = true where id = $1", [otro]);
});

test("tipos de novedad editables: solo coordinación; nuevos sirven, desactivados no", async () => {
  await assert.rejects(rpc(auditor, "guardar_categoria_novedad", { p_id: null, p_categoria: "Calidad", p_subcategoria: "X" }), /coordinador/);
  const id = await rpc(coord, "guardar_categoria_novedad", { p_id: null, p_categoria: "Calidad de servicio", p_subcategoria: "Potencia óptica fuera de rango", p_descripcion: "Lectura fuera de −8 a −27 dBm" });
  const fila = (await pool.query("select * from categorias_novedad where id = $1", [id])).rows[0];
  assert.equal(fila.categoria, "calidad_de_servicio");
  await assert.rejects(rpc(coord, "guardar_categoria_novedad", { p_id: null, p_categoria: "Calidad de servicio", p_subcategoria: "Potencia óptica fuera de rango" }), /Ya existe/);
  const n = await rpc(auditor, "crear_novedad", { p_tipo: "novedad", p_detalle: "−30 dBm", p_codigo: "FO-90", p_categoria: "calidad_de_servicio", p_subcategoria: "Potencia óptica fuera de rango" });
  assert.ok(n);
  await rpc(coord, "guardar_categoria_novedad", { p_id: id, p_categoria: "Calidad de servicio", p_subcategoria: "Potencia óptica fuera de rango", p_descripcion: null, p_activo: false });
  await assert.rejects(rpc(auditor, "crear_novedad", { p_tipo: "novedad", p_detalle: "x", p_codigo: "FO-91", p_categoria: "calidad_de_servicio", p_subcategoria: "Potencia óptica fuera de rango" }), /de la lista/);
  // La lista base sigue ahí
  assert.equal((await pool.query("select count(*)::int c from categorias_novedad where categoria in ('sst','proceso_constructivo')")).rows[0].c, 10);
});
