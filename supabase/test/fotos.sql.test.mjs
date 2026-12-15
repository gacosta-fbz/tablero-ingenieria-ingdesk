// Pruebas de 0017: registro de fotos de ayudas y novedades y su borrado.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, como, crearUsuario, reiniciarBase } from "./db.mjs";

let coord, ana, beto;
const rpc = (uid, nombre, args) =>
  como(uid, (c) => c.query(`select * from ${nombre}(${Object.keys(args).map((k, i) => `${k} => $${i + 1}`).join(", ")})`, Object.values(args)))
    .then((r) => r.rows);

before(async () => {
  await reiniciarBase();
  coord = await crearUsuario("co@x.co", { nombre: "Coord", coord: true });
  ana = await crearUsuario("ana@x.co", { nombre: "Ana", auditor: true });
  beto = await crearUsuario("beto@x.co", { nombre: "Beto", auditor: true });
});
after(() => pool.end());

const nueva = async (uid, tipo = "ayuda") =>
  (await rpc(uid, "crear_novedad", { p_tipo: tipo, p_detalle: "mira la foto", p_codigo: "FO-1",
    ...(tipo === "novedad" ? { p_categoria: "sst", p_subcategoria: "EPP faltantes o en mal estado" } : {}) }))[0].crear_novedad;

test("registrar_foto: solo el autor o la coordinación, ruta bajo la solicitud, tamaño y cantidad máximos", async () => {
  const n = await nueva(ana);
  await rpc(ana, "registrar_foto", { p_novedad: n, p_ruta: `${n}/a.jpg`, p_bytes: 150000 });
  await rpc(coord, "registrar_foto", { p_novedad: n, p_ruta: `${n}/b.jpg`, p_bytes: 1000 });
  await assert.rejects(rpc(beto, "registrar_foto", { p_novedad: n, p_ruta: `${n}/c.jpg`, p_bytes: 1000 }), /Solo quien creó/);
  await assert.rejects(rpc(ana, "registrar_foto", { p_novedad: n, p_ruta: "otra/c.jpg", p_bytes: 1000 }), /Ruta de foto inválida/);
  await assert.rejects(rpc(ana, "registrar_foto", { p_novedad: n, p_ruta: `${n}/c.jpg`, p_bytes: 500 * 1024 }), /pesa demasiado/);
  for (const x of ["c", "d", "e", "f"]) await rpc(ana, "registrar_foto", { p_novedad: n, p_ruta: `${n}/${x}.jpg`, p_bytes: 1000 });
  await assert.rejects(rpc(ana, "registrar_foto", { p_novedad: n, p_ruta: `${n}/g.jpg`, p_bytes: 1000 }), /Máximo 6 fotos/);
  const aus = (await rpc(ana, "crear_novedad", { p_tipo: "ausencia", p_detalle: "cita" }))[0].crear_novedad;
  await assert.rejects(rpc(ana, "registrar_foto", { p_novedad: aus, p_ruta: `${aus}/a.jpg`, p_bytes: 1000 }), /Solo las ayudas y las novedades/);
});

test("fotos_por_borrar: las de solicitudes cerradas o de más de un mes; el registro queda marcado", async () => {
  const abierta = await nueva(ana, "novedad");
  const cerrada = await nueva(ana);
  const vieja = await nueva(beto);
  await rpc(ana, "registrar_foto", { p_novedad: abierta, p_ruta: `${abierta}/1.jpg`, p_bytes: 1000 });
  await rpc(ana, "registrar_foto", { p_novedad: cerrada, p_ruta: `${cerrada}/1.jpg`, p_bytes: 1000 });
  await rpc(beto, "registrar_foto", { p_novedad: vieja, p_ruta: `${vieja}/1.jpg`, p_bytes: 1000 });
  await pool.query("update novedad_fotos set creada_en = now() - interval '31 days' where ruta = $1", [`${vieja}/1.jpg`]);
  await rpc(coord, "cerrar_novedad", { p_novedad: cerrada, p_cierre: "escalada" });
  await assert.rejects(rpc(ana, "registrar_foto", { p_novedad: cerrada, p_ruta: `${cerrada}/2.jpg`, p_bytes: 1000 }), /ya está cerrada/);

  const deCoord = (await rpc(coord, "fotos_por_borrar", {})).map((r) => r.ruta);
  assert.ok(deCoord.includes(`${cerrada}/1.jpg`) && deCoord.includes(`${vieja}/1.jpg`));
  assert.ok(!deCoord.includes(`${abierta}/1.jpg`));
  assert.deepEqual((await rpc(ana, "fotos_por_borrar", {})).map((r) => r.ruta).filter((r) => r.startsWith(vieja)), [], "a cada quien, solo las suyas");

  const marcadas = (await rpc(coord, "marcar_fotos_borradas", { p_rutas: [...deCoord, `${abierta}/1.jpg`] }))[0].marcar_fotos_borradas;
  assert.ok(marcadas >= 2);
  const filas = (await pool.query("select ruta, borrada_en from novedad_fotos where ruta = any($1)", [[`${cerrada}/1.jpg`, `${abierta}/1.jpg`]])).rows;
  assert.ok(filas.find((f) => f.ruta === `${cerrada}/1.jpg`).borrada_en, "queda la fila con fecha de borrado");
  assert.equal(filas.find((f) => f.ruta === `${abierta}/1.jpg`).borrada_en, null, "una abierta y reciente no se marca");
  assert.equal((await pool.query("select count(*)::int c from novedades where id = $1", [cerrada])).rows[0].c, 1, "el registro de la solicitud se conserva");
});

test("novedad_fotos: las ve quien ve la solicitud", async () => {
  const n = await nueva(ana, "novedad");
  await rpc(ana, "registrar_foto", { p_novedad: n, p_ruta: `${n}/x.jpg`, p_bytes: 1000 });
  const ver = (uid) => como(uid, (c) => c.query("select ruta from novedad_fotos where novedad_id = $1", [n])).then((r) => r.rows.length);
  assert.equal(await ver(ana), 1);
  assert.equal(await ver(coord), 1);
});
