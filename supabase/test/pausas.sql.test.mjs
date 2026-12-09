// Pruebas de pausas (0008): activa con sus reglas, por falla y de ayuda; y
// novedades de formulario.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, como, crearUsuario, reiniciarBase } from "./db.mjs";

const INST = "Ops - Instalaciones - Instalación de Cliente";
const MIN = 60_000;
let coord, apoyo, ana, beto, otro;

const rpc = (uid, fn, args = {}) => como(uid, async (c) => {
  const n = Object.keys(args);
  const r = await c.query(`select to_json(public.${fn}(${n.map((k, i) => `${k} => $${i + 1}`).join(", ")})) as r`, Object.values(args));
  return r.rows[0].r;
});
const fila = (codigo, estado = "Enviado", extra = {}) => ({
  codigo, plantilla: INST, proyecto: "P", tarea: `T-${codigo}`, estadoSytex: estado, enviadoEl: Date.now() - 120 * MIN,
  aprobadoEl: null, canceladoEl: null, revisadoPor: null, aprobadoPor: null, ...extra,
});
const importar = (filas) => rpc(coord, "importar_sytex_lote", {
  p_filas: JSON.stringify(filas), p_total_filas: filas.length, p_sin_cambios: 0, p_importacion_id: null,
});
const pausa = async (id) => (await pool.query("select * from pausas where id = $1", [id])).rows[0];

before(async () => {
  await reiniciarBase();
  coord = await crearUsuario("co@x.co", { nombre: "Coord", coord: true });
  apoyo = await crearUsuario("ap@x.co", { nombre: "Apoyo", apoyo: true });
  ana = await crearUsuario("ana@x.co", { nombre: "Ana", auditor: true, familia: "Instalaciones", correoSytex: "ana@sytex.co" });
  beto = await crearUsuario("beto@x.co", { nombre: "Beto", auditor: true, familia: "Instalaciones" });
  otro = await crearUsuario("otro@x.co", { nombre: "Otro", auditor: true, familia: "Instalaciones" });
});
after(() => pool.end());

test("pausa activa: un cierre en Sytex la corrige y la cierra sola (cierre − tiempo de plantilla)", async () => {
  await importar([fila("FO-1")]);
  await rpc(coord, "asignar_formularios", { p_reparto: JSON.stringify([{ auditorId: ana, codigos: ["FO-1"] }]), p_tipo: "auditoria", p_nota: null });
  const id = await rpc(ana, "iniciar_pausa_activa");
  await assert.rejects(rpc(ana, "iniciar_pausa_activa"), /en curso/);
  const p0 = await pausa(id);
  assert.ok(["AM", "PM"].includes(p0.jornada));
  // Empezó hace 32 min; FO-1 (plantilla de 15 min) se cerró hace 5: volvió a trabajar hace 20 (12 min de pausa).
  await pool.query("update pausas set inicio = now() - interval '32 minutes' where id = $1", [id]);
  const cierre = Date.now() - 5 * MIN;
  await importar([fila("FO-1", "Aprobado", { aprobadoEl: cierre, revisadoPor: "ana@sytex.co" })]);
  const p = await pausa(id);
  assert.ok(p.fin, "se cerró sola");
  assert.ok(Math.abs(p.fin.getTime() - (cierre - 15 * MIN)) < 1000, "fin = cierre − 15 min");
  assert.equal(p.cuenta, true, "duró 12 min");
  assert.match(p.correccion, /FO-1 se cerró en Sytex/);
  await assert.rejects(rpc(ana, "iniciar_pausa_activa"), /Ya tomaste tu pausa activa/);
});

test("pausa activa de menos de 10 minutos no cuenta y se puede tomar otra", async () => {
  const id = await rpc(beto, "iniciar_pausa_activa");
  await pool.query("update pausas set inicio = now() - interval '6 minutes' where id = $1", [id]);
  await assert.rejects(rpc(otro, "finalizar_pausa", { p_pausa: id }), /Solo quien tomó/);
  await rpc(beto, "finalizar_pausa", { p_pausa: id });
  const p = await pausa(id);
  assert.equal(p.cuenta, false);
  assert.ok(p.fin_registrado);
  const otra = await rpc(beto, "iniciar_pausa_activa");
  assert.ok(otra, "puede tomar otra en la misma jornada");
  await rpc(beto, "finalizar_pausa", { p_pausa: otra });
  await assert.rejects(rpc(coord, "iniciar_pausa_activa"), /Solo los auditores/);
});

test("pausa por falla: solo la coordinación la activa y la termina", async () => {
  await assert.rejects(rpc(otro, "iniciar_pausa_falla", { p_colaborador: otro, p_motivo: "sin internet" }), /coordinación/);
  await assert.rejects(rpc(coord, "iniciar_pausa_falla", { p_colaborador: otro, p_motivo: " " }), /motivo/);
  const id = await rpc(coord, "iniciar_pausa_falla", { p_colaborador: otro, p_motivo: "Caída de Sytex" });
  await assert.rejects(rpc(coord, "iniciar_pausa_falla", { p_colaborador: otro, p_motivo: "otra" }), /Ya tiene/);
  await assert.rejects(rpc(otro, "finalizar_pausa", { p_pausa: id }), /la termina la coordinación/);
  await rpc(coord, "finalizar_pausa", { p_pausa: id });
  const p = await pausa(id);
  assert.ok(p.fin);
  assert.equal(p.finalizada_por, coord);
});

test("pedir ayuda sobre un formulario abre una pausa de ayuda que cierra la respuesta de la coordinación", async () => {
  const n = await rpc(ana, "crear_novedad", { p_tipo: "ayuda", p_detalle: "¿Sirve esta foto?", p_codigo: "FO-9" });
  const [p] = (await pool.query("select * from pausas where novedad_id = $1", [n])).rows;
  assert.equal(p.tipo, "ayuda");
  assert.equal(p.codigo, "FO-9");
  assert.equal(p.fin, null);
  await assert.rejects(rpc(ana, "finalizar_pausa", { p_pausa: p.id }), /coordinación responde/);
  await rpc(ana, "comentar_novedad", { p_novedad: n, p_texto: "Adjunto más detalle" });
  assert.equal((await pausa(p.id)).fin, null, "escribir uno mismo no la cierra");
  await rpc(coord, "comentar_novedad", { p_novedad: n, p_texto: "Sí sirve" });
  assert.ok((await pausa(p.id)).fin, "la respuesta la cierra");
  // Sin código no hay pausa de ayuda
  const n2 = await rpc(ana, "crear_novedad", { p_tipo: "ayuda", p_detalle: "duda general" });
  assert.equal((await pool.query("select count(*)::int c from pausas where novedad_id = $1", [n2])).rows[0].c, 0);
  // Cerrar la solicitud también cierra la pausa
  const n3 = await rpc(ana, "crear_novedad", { p_tipo: "ayuda", p_detalle: "otra", p_codigo: "FO-10" });
  await rpc(ana, "cerrar_novedad", { p_novedad: n3 });
  assert.ok((await pool.query("select fin from pausas where novedad_id = $1", [n3])).rows[0].fin);
});

test("novedad de formulario: exige formulario, categoría y tipo", async () => {
  const base = { p_tipo: "novedad", p_detalle: "Reserva de cable fuera de norma", p_codigo: "FO-11" };
  await assert.rejects(rpc(ana, "crear_novedad", { ...base, p_codigo: null, p_categoria: "sst", p_subcategoria: "x" }), /formulario/);
  await assert.rejects(rpc(ana, "crear_novedad", { ...base, p_categoria: "otra", p_subcategoria: "x" }), /proceso constructivo o de SST/);
  await assert.rejects(rpc(ana, "crear_novedad", { ...base, p_categoria: "sst" }), /tipo de novedad/);
  const id = await rpc(ana, "crear_novedad", { ...base, p_categoria: "proceso_constructivo", p_subcategoria: "Mala instalación / Reserva deficiente" });
  const [n] = (await pool.query("select * from novedades where id = $1", [id])).rows;
  assert.equal(n.categoria, "proceso_constructivo");
  assert.equal(n.subcategoria, "Mala instalación / Reserva deficiente");
  assert.equal((await pool.query("select count(*)::int c from pausas where novedad_id = $1", [id])).rows[0].c, 0, "una novedad no pausa");
});

test("quién ve las pausas: la persona, la coordinación y el apoyo", async () => {
  const ver = (uid) => como(uid, async (c) => (await c.query("select colaborador_id from pausas")).rows.map((r) => r.colaborador_id));
  assert.ok((await ver(coord)).includes(ana));
  assert.ok((await ver(apoyo)).includes(beto));
  assert.ok((await ver(beto)).every((x) => x === beto));
  await assert.rejects(como(ana, (c) => c.query("insert into pausas (colaborador_id, tipo) values ($1, 'activa')", [ana])), /row-level/);
});

test("ayuda y novedad guardan el enlace; se valida que sea http(s)", async () => {
  await assert.rejects(rpc(ana, "crear_novedad", { p_tipo: "ayuda", p_detalle: "x", p_codigo: "FO-20", p_enlace: "sytex.io/tarea/1" }), /http/);
  const id = await rpc(ana, "crear_novedad", { p_tipo: "ayuda", p_detalle: "x", p_codigo: "fo-20", p_enlace: " https://app.sytex.io/o/1/task/99 " });
  const [n] = (await pool.query("select codigo, enlace from novedades where id = $1", [id])).rows;
  assert.deepEqual(n, { codigo: "FO-20", enlace: "https://app.sytex.io/o/1/task/99" });
  const b = await rpc(ana, "crear_novedad", { p_tipo: "bloqueo", p_detalle: "x", p_enlace: "https://algo" });
  assert.equal((await pool.query("select enlace from novedades where id = $1", [b])).rows[0].enlace, null, "solo ayuda y novedad");
});
