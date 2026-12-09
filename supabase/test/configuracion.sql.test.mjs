// Pruebas del panel de configuración (0005): ajustes, horarios por país y
// chats de Telegram, con sus permisos.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, como, crearUsuario, reiniciarBase } from "./db.mjs";

let coordCo, coordAr, auditor, otro;

const rpc = (uid, fn, args) => como(uid, async (c) => {
  const n = Object.keys(args);
  await c.query(`select public.${fn}(${n.map((k, i) => `${k} => $${i + 1}`).join(", ")})`, Object.values(args));
});
const DIAS = {
  1: { inicio: "06:30", fin: "15:30" }, 2: { inicio: "06:30", fin: "15:30" }, 3: { inicio: "06:30", fin: "15:30" },
  4: { inicio: "06:30", fin: "15:30" }, 5: { inicio: "06:30", fin: "14:00" }, 6: { inicio: "08:00", fin: "12:00" }, 7: null,
};
const horario = (uid, pais, extra = {}) => rpc(uid, "guardar_horario_pais", {
  p_pais: pais, p_zona_horaria: "America/Argentina/Buenos_Aires", p_dias: JSON.stringify(DIAS),
  p_almuerzo_inicio: "12:00", p_almuerzo_fin: "12:45", ...extra,
});

before(async () => {
  await reiniciarBase();
  coordCo = await crearUsuario("co@x.co", { nombre: "Coord CO", coord: true });
  coordAr = await crearUsuario("ar@x.co", { nombre: "Coord AR", coord: true, pais: " argentina " });
  auditor = await crearUsuario("au@x.co", { nombre: "Auditor", auditor: true, familia: "Instalaciones" });
  otro = await crearUsuario("ot@x.co", { nombre: "Otro", auditor: true, familia: "Instalaciones" });
});
after(() => pool.end());

test("vienen sembrados los horarios de Colombia y Argentina y los ajustes por defecto", async () => {
  const filas = await como(auditor, async (c) => (await c.query("select pais, zona_horaria, dias from horarios_pais order by pais")).rows);
  assert.deepEqual(filas.map((f) => f.pais), ["Argentina", "Colombia"]);
  assert.equal(filas[1].zona_horaria, "America/Bogota");
  assert.deepEqual(filas[1].dias["5"], { inicio: "07:00", fin: "16:00" });
  assert.equal(filas[1].dias["6"], null);
  const a = await como(auditor, async (c) => (await c.query("select * from ajustes")).rows);
  assert.equal(a.length, 1);
  assert.equal(a[0].pausa_activa_min, 15);
});

test("cada coordinador edita solo el horario de su país", async () => {
  await assert.rejects(horario(coordCo, "Argentina"), /tu país \(Colombia\)/);
  await assert.rejects(horario(auditor, "Colombia"), /coordinador/);
  await horario(coordAr, "Argentina");
  const ar = (await pool.query("select * from horarios_pais where pais = 'Argentina'")).rows[0];
  assert.deepEqual(ar.dias["6"], { inicio: "08:00", fin: "12:00" });
  assert.equal(ar.almuerzo_fin, "12:45:00");
  assert.equal(ar.actualizado_por, coordAr);
  assert.equal((await pool.query("select count(*)::int n from horarios_pais")).rows[0].n, 2, "no duplica el país por mayúsculas o espacios");
});

test("horario: valida zona, horas y almuerzo", async () => {
  await assert.rejects(horario(coordCo, "Colombia", { p_zona_horaria: "America/Narnia" }), /Zona horaria desconocida/);
  await assert.rejects(horario(coordCo, "Colombia", { p_dias: JSON.stringify({ ...DIAS, 2: { inicio: "17:00", fin: "08:00" } }) }), /día 2/);
  await assert.rejects(horario(coordCo, "Colombia", { p_dias: JSON.stringify({ ...DIAS, 3: { inicio: "25:00", fin: "26:00" } }) }), /inválida en el día 3/);
  await assert.rejects(horario(coordCo, "Colombia", { p_dias: JSON.stringify({}) }), /al menos un día/);
  await assert.rejects(horario(coordCo, "Colombia", { p_almuerzo_fin: null }), /almuerzo/);
  await horario(coordCo, "Colombia", { p_zona_horaria: "America/Bogota", p_almuerzo_inicio: null, p_almuerzo_fin: null });
  const co = (await pool.query("select * from horarios_pais where pais = 'Colombia'")).rows[0];
  assert.equal(co.almuerzo_inicio, null);
});

test("un coordinador de un país nuevo puede crear su horario", async () => {
  const pe = await crearUsuario("pe@x.co", { nombre: "Coord PE", coord: true, pais: "Perú" });
  await horario(pe, "Perú", { p_zona_horaria: "America/Lima" });
  assert.equal((await pool.query("select zona_horaria from horarios_pais where pais = 'Perú'")).rows[0].zona_horaria, "America/Lima");
});

test("ajustes: solo coordinador; valida pausa y IDs de Telegram; descarta temas vacíos", async () => {
  const args = { p_pausa_activa_min: 20, p_telegram_grupo_id: "-1001234567890", p_telegram_temas: JSON.stringify({ Mantenimientos: "18", General: "", "Escalar SST": " 21 " }) };
  await assert.rejects(rpc(auditor, "guardar_ajustes", args), /coordinador/);
  await assert.rejects(rpc(coordCo, "guardar_ajustes", { ...args, p_pausa_activa_min: 3 }), /entre 5 y 60/);
  await assert.rejects(rpc(coordCo, "guardar_ajustes", { ...args, p_telegram_grupo_id: "grupo" }), /grupo debe ser un número/);
  await assert.rejects(rpc(coordCo, "guardar_ajustes", { ...args, p_telegram_temas: JSON.stringify({ General: "abc" }) }), /tema "General"/);
  await rpc(coordCo, "guardar_ajustes", args);
  const a = (await pool.query("select * from ajustes")).rows[0];
  assert.equal(a.pausa_activa_min, 20);
  assert.equal(a.telegram_grupo_id, "-1001234567890");
  assert.deepEqual(a.telegram_temas, { Mantenimientos: "18", "Escalar SST": "21" });
});

test("chats de Telegram: los guarda el coordinador; cada quien ve solo el suyo", async () => {
  await assert.rejects(rpc(auditor, "guardar_telegram_chat", { p_colaborador: auditor, p_chat_id: "123" }), /coordinador/);
  await assert.rejects(rpc(coordCo, "guardar_telegram_chat", { p_colaborador: auditor, p_chat_id: "@usuario" }), /número/);
  await rpc(coordCo, "guardar_telegram_chat", { p_colaborador: auditor, p_chat_id: "123456" });
  await rpc(coordCo, "guardar_telegram_chat", { p_colaborador: otro, p_chat_id: "777" });
  const vistos = async (uid) => como(uid, async (c) => (await c.query("select chat_id from telegram_chats order by chat_id")).rows.map((r) => r.chat_id));
  assert.deepEqual(await vistos(coordCo), ["123456", "777"]);
  assert.deepEqual(await vistos(auditor), ["123456"]);
  await rpc(coordCo, "guardar_telegram_chat", { p_colaborador: otro, p_chat_id: "" });
  assert.deepEqual(await vistos(coordCo), ["123456"], "vacío = quitar");
});

test("nadie escribe directo en las tablas de configuración", async () => {
  await assert.rejects(como(coordCo, (c) => c.query("update ajustes set pausa_activa_min = 30")).then(async () => {
    if ((await pool.query("select pausa_activa_min from ajustes")).rows[0].pausa_activa_min === 30) throw new Error("escribió");
    throw new Error("sin efecto");
  }), /sin efecto|row-level/);
  await assert.rejects(como(coordCo, (c) => c.query("insert into horarios_pais(pais, zona_horaria, dias) values ('X','UTC','{}')")), /row-level/);
});

test("cola objetivo para la sugerencia de reparto (0006)", async () => {
  const base = { p_pausa_activa_min: 15, p_telegram_grupo_id: null, p_telegram_temas: "{}" };
  assert.equal((await pool.query("select cola_objetivo_min from ajustes")).rows[0].cola_objetivo_min, 60);
  await assert.rejects(rpc(coordCo, "guardar_ajustes", { ...base, p_cola_objetivo_min: 5 }), /entre 10 y 480/);
  await rpc(coordCo, "guardar_ajustes", { ...base, p_cola_objetivo_min: 90 });
  await rpc(coordCo, "guardar_ajustes", base);
  assert.equal((await pool.query("select cola_objetivo_min from ajustes")).rows[0].cola_objetivo_min, 90, "sin el parámetro no se cambia");
});

test("carga_auditores trae lo pendiente por bloque (0006)", async () => {
  const filas = await como(coordCo, async (c) => (await c.query("select * from carga_auditores(now() - interval '1 day')")).rows);
  assert.ok(filas.length >= 2);
  assert.ok("pendientes_instalaciones" in filas[0] && "pendientes_mantenimientos" in filas[0]);
  const vacio = await como(auditor, async (c) => (await c.query("select * from carga_auditores(now())")).rows);
  assert.equal(vacio.length, 0, "un auditor no ve la carga del equipo");
});
