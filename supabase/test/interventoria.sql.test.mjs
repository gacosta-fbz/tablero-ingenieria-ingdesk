// Pruebas de punta a punta de Interventoría (0003) contra Postgres real.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, como, crearUsuario, reiniciarBase } from "./db.mjs";

let coordA, coordI, an1, an2, an3, rev, sinPermiso, P;
const rpc = (uid, fn, args) => como(uid, (c) => {
  const n = Object.keys(args);
  return c.query(`select public.${fn}(${n.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`, Object.values(args)).then((x) => x.rows[0].r);
});
const etapa = async (i) => (await pool.query("select * from etapas where proyecto_id=$1 and indice=$2", [P, i])).rows[0];
const proyecto = async () => (await pool.query("select * from proyectos where id=$1", [P])).rows[0];
const asignar = (uid, i, lista) => rpc(uid, "asignar_responsables_etapa", { p_proyecto_id: P, p_indice: i, p_colaboradores: lista });
const iniciar = (uid, i) => rpc(uid, "iniciar_etapa", { p_proyecto_id: P, p_indice: i });
const finalizar = (uid, i, ub = "Drive/Proyecto/etapa" + i) => rpc(uid, "finalizar_etapa", { p_proyecto_id: P, p_indice: i, p_ubicacion: ub, p_comentarios: null });

before(async () => {
  await reiniciarBase();
  // coordinador de auditoría ANTES de 0003 recibe el permiso nuevo: aquí ya
  // corrió 0003, así que se le da a mano a coordI y se prueba coordA aparte.
  coordA = await crearUsuario("ca@x.co", { nombre: "Coord Auditoría", coord: true });
  coordI = await crearUsuario("ci@x.co", { nombre: "Coord Interventoría" });
  await pool.query("update colaboradores set permiso_coordinador_interventoria = true where id=$1", [coordI]);
  an1 = await crearUsuario("an1@x.co", { nombre: "Ana", interv: true });
  an2 = await crearUsuario("an2@x.co", { nombre: "Beto", interv: true });
  an3 = await crearUsuario("an3@x.co", { nombre: "Caro", interv: true });
  rev = await crearUsuario("rev@x.co", { nombre: "Revisora", interv: true });
  sinPermiso = await crearUsuario("sp@x.co", { nombre: "Auditor puro", auditor: true, familia: "Instalaciones" });
});
after(() => pool.end());

test("solo coordinador de Interventoría crea proyectos; se crean las 13 etapas", async () => {
  await assert.rejects(rpc(an1, "crear_proyecto", { p_nombre: "X", p_zona_frente: null }), /coordinador/);
  await assert.rejects(rpc(coordA, "crear_proyecto", { p_nombre: "X", p_zona_frente: null }), /coordinador/);
  P = await rpc(coordI, "crear_proyecto", { p_nombre: "Lorica IV", p_zona_frente: "Frente 2" });
  const { rows } = await pool.query("select indice, rol, permite_multiples_responsables m, etapas_revisadas_indices r from etapas where proyecto_id=$1 order by indice", [P]);
  assert.equal(rows.length, 13);
  assert.deepEqual(rows[7].r, [5, 6]);
  assert.equal(rows[3].rol, "auditor");
  await assert.rejects(rpc(coordI, "crear_proyecto", { p_nombre: " lorica iv ", p_zona_frente: null }), /Ya existe/);
});

test("lectura: participantes y coordinadores ven; un auditor puro no", async () => {
  const v1 = await como(an1, (c) => c.query("select count(*)::int n from etapas"));
  assert.equal(v1.rows[0].n, 13);
  const v2 = await como(sinPermiso, (c) => c.query("select count(*)::int n from proyectos"));
  assert.equal(v2.rows[0].n, 0);
  const v3 = await como(coordA, (c) => c.query("select count(*)::int n from proyectos"));
  assert.equal(v3.rows[0].n, 1);
  await assert.rejects(como(coordI, (c) => c.query("update etapas set estado='finalizada'")).then(async () => {
    if ((await etapa(0)).estado === "pendiente") throw new Error("row-level security");
  }), /row-level security/);
});

test("asignar responsables: permisos, único responsable, permiso de Interventoría", async () => {
  await assert.rejects(asignar(an1, 0, [an1]), /coordinador/);
  await assert.rejects(asignar(coordI, 2, [an1, an2]), /un solo responsable/);
  await assert.rejects(asignar(coordI, 0, [sinPermiso]), /permiso de Interventoría/);
  await asignar(coordI, 0, [an1, an2]);
  const r = await pool.query("select count(*)::int n from etapa_responsables where proyecto_id=$1 and indice=0", [P]);
  assert.equal(r.rows[0].n, 2);
});

test("secuencia estricta: no se inicia sin responsables ni con la anterior abierta", async () => {
  await assert.rejects(iniciar(coordI, 1), /no está finalizada/);
  await assert.rejects(iniciar(an3, 0), /responsable/); // an3 no es responsable de la 0
  await iniciar(an1, 0);
  assert.equal((await etapa(0)).estado, "en_curso");
  await assert.rejects(asignar(coordI, 0, []), /al menos un responsable/);
  await assert.rejects(iniciar(an1, 0), /pendiente/);
});

test("pausa, entregable obligatorio en analista, finalizar y avanzar", async () => {
  await rpc(an2, "pausar_etapa", { p_proyecto_id: P, p_indice: 0, p_motivo: "Sin energía" });
  await assert.rejects(rpc(an2, "pausar_etapa", { p_proyecto_id: P, p_indice: 0, p_motivo: "x" }), /en curso/);
  await rpc(an2, "reanudar_etapa", { p_proyecto_id: P, p_indice: 0 });
  await assert.rejects(finalizar(an1, 0, ""), /entregable/);
  await rpc(an1, "registrar_entregable_etapa", { p_proyecto_id: P, p_indice: 0, p_ubicacion: "Drive/Lorica/cartografia", p_comentarios: "v1" });
  await finalizar(an1, 0, ""); // usa la ubicación ya registrada
  const e0 = await etapa(0);
  assert.equal(e0.estado, "finalizada");
  assert.equal(e0.ubicacion_entregable, "Drive/Lorica/cartografia");
  assert.equal((await proyecto()).etapa_actual_indice, 1);
});

test("exclusión analista/revisor en los dos sentidos", async () => {
  await asignar(coordI, 2, [an3]);
  await assert.rejects(asignar(coordI, 3, [an3]), /Caro/);       // a) revisor que trabajó en la 2
  await asignar(coordI, 3, [rev]);
  await assert.rejects(asignar(coordI, 2, [rev]), /Revisora/);   // b) analista que ya es revisor de la 3
  await asignar(coordI, 5, [an1, an2]);
  await asignar(coordI, 6, [an3]);
  await assert.rejects(asignar(coordI, 7, [an3]), /Caro/);
  await asignar(coordI, 7, [rev]);
});

test("descartar cuenta como cerrada; reabrir solo si la siguiente no empezó", async () => {
  await rpc(coordI, "descartar_etapa", { p_proyecto_id: P, p_indice: 1, p_motivo: "No aplica en este frente" });
  await assert.rejects(rpc(an1, "descartar_etapa", { p_proyecto_id: P, p_indice: 4, p_motivo: "x" }), /coordinador/);
  await iniciar(an3, 2);
  await assert.rejects(rpc(coordI, "reabrir_etapa", { p_proyecto_id: P, p_indice: 1, p_motivo: "error" }), /ya empezó/);
  await finalizar(an3, 2);
  // la de revisión no exige entregable
  await iniciar(rev, 3);
  await rpc(rev, "finalizar_etapa", { p_proyecto_id: P, p_indice: 3, p_ubicacion: null, p_comentarios: "OK" });
  await rpc(coordI, "reabrir_etapa", { p_proyecto_id: P, p_indice: 3, p_motivo: "faltó un plano" });
  assert.equal((await etapa(3)).estado, "en_curso");
  assert.equal((await proyecto()).etapa_actual_indice, 3);
  await rpc(rev, "finalizar_etapa", { p_proyecto_id: P, p_indice: 3, p_ubicacion: null, p_comentarios: "OK v2" });
});

test("proyecto pausado bloquea iniciar; al cerrar las 13 queda finalizado", async () => {
  await rpc(coordI, "cambiar_estado_proyecto", { p_proyecto_id: P, p_estado: "pausado", p_motivo: "Esperando permisos" });
  await asignar(coordI, 4, [an1]);
  await assert.rejects(iniciar(an1, 4), /pausado/);
  await rpc(coordI, "cambiar_estado_proyecto", { p_proyecto_id: P, p_estado: "en_curso", p_motivo: null });
  for (const i of [4, 5, 6]) { await iniciar(coordI, i); await finalizar(coordI, i); }
  await iniciar(rev, 7); await rpc(rev, "finalizar_etapa", { p_proyecto_id: P, p_indice: 7, p_ubicacion: null, p_comentarios: null });
  for (const i of [8, 9, 10]) { await asignar(coordI, i, [an2]); await iniciar(an2, i); await finalizar(an2, i); }
  await assert.rejects(asignar(coordI, 11, [an2]), /Beto/);
  await asignar(coordI, 11, [rev]); await iniciar(rev, 11); await rpc(rev, "finalizar_etapa", { p_proyecto_id: P, p_indice: 11, p_ubicacion: null, p_comentarios: null });
  await asignar(coordI, 12, [an1]); await iniciar(an1, 12);
  assert.equal((await proyecto()).estado_general, "en_curso");
  await finalizar(an1, 12, "Drive/Lorica/gpkg");
  const p = await proyecto();
  assert.equal(p.estado_general, "finalizado");
  assert.ok(p.finalizado_en);
  await assert.rejects(rpc(coordI, "cambiar_estado_proyecto", { p_proyecto_id: P, p_estado: "pausado", p_motivo: "x" }), /finalizado/);
});

test("bitácora completa y funciones internas no expuestas", async () => {
  const { rows } = await pool.query("select tipo, count(*)::int n from eventos_etapa where proyecto_id=$1 group by tipo", [P]);
  const porTipo = Object.fromEntries(rows.map((r) => [r.tipo, r.n]));
  assert.equal(porTipo.iniciada, 12);
  assert.equal(porTipo.reabierta, 1);
  assert.equal(porTipo.descartada, 1);
  await assert.rejects(como(coordI, (c) => c.query("select public._recalcular_proyecto($1)", [P])), /permission denied/);
});
