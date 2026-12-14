// Pruebas de punta a punta del modelo de Auditoría por paquetes (0004)
// contra un Postgres real con todas las migraciones de supabase/migrations.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, como, crearUsuario, reiniciarBase } from "./db.mjs";

const INST = "Ops - Instalaciones - Instalación de Cliente";
const TRAS = "Ops - Instalaciones - Traslados";
const CORR_INST = "Ops - Instalaciones - Correcion instalaciones";
const GARANTIA = "Ops - Mantenimientos - Garantias";
const SERV_AD = "Ops - Mantenimientos - Servicios Adicionales";
const RE = "Ops - Registro - Comprobación eléctrica";
const T0 = Date.UTC(2026, 11, 1, 13, 0, 0);
const H = 3_600_000;

let coord, apoyo, apoyo2, aud1, aud2, audInactivo, interv;
let importacion = null;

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
const importar = (filas, uid = coord) => rpc(uid, "importar_sytex_lote", {
  p_filas: JSON.stringify(filas), p_total_filas: filas.length, p_sin_cambios: 0, p_importacion_id: null,
});
const asignar = (uid, reparto, tipo = "auditoria") =>
  rpc(uid, "asignar_formularios", { p_reparto: JSON.stringify(reparto), p_tipo: tipo, p_nota: null });
const asig = async (codigo, tipo = "auditoria") =>
  (await pool.query("select * from asignaciones where codigo=$1 and tipo=$2 order by asignado_en desc, estado limit 1", [codigo, tipo])).rows[0];
const alertas = async (tipo) => (await pool.query("select * from alertas where tipo=$1 and estado='abierta' order by creada_en", [tipo])).rows;

before(async () => {
  await reiniciarBase();
  coord = await crearUsuario("coord@x.co", { nombre: "Coordinadora", coord: true });
  apoyo = await crearUsuario("apoyo@x.co", { nombre: "Apoyo", apoyo: true });
  apoyo2 = await crearUsuario("apoyo2@x.co", { nombre: "Apoyo Dos", apoyo: true });
  aud1 = await crearUsuario("a1@x.co", { nombre: "Ana", auditor: true, familia: "Instalaciones", correoSytex: "ana@fibrazo.com" });
  aud2 = await crearUsuario("a2@x.co", { nombre: "Beto", auditor: true, familia: "Instalaciones" });
  audInactivo = await crearUsuario("a3@x.co", { nombre: "Inactivo", auditor: true, activo: false });
  interv = await crearUsuario("i@x.co", { nombre: "Analista", interv: true });
});
after(() => pool.end());

test("importar: solo plantillas conocidas; omite el resto y cuenta las omitidas", async () => {
  await assert.rejects(importar([fila("X", INST, "T")], apoyo), /coordinador/);
  const r = await importar([
    fila("FO-1", INST, "T1"), fila("RE-1", RE, "T1"),
    fila("FO-2", TRAS, "T2"), fila("FO-3", INST, "T3"), fila("FO-4", INST, "T4"),
    fila("FO-5", GARANTIA, "T5"), fila("FO-6", INST, "T6"),
    fila("OTRO-1", "Ops - Otra cosa - No nuestra", "T9"),
    { ...fila("FO-7", INST, "T7"), estadoSytex: "Abierto" },
  ]);
  assert.equal(r.nuevos, 7);
  assert.equal(r.omitidas, 2);
  const fam = (await pool.query("select familia from formularios where codigo='FO-5'")).rows[0].familia;
  assert.equal(fam, "Mantenimientos", "el bloque sale de la tabla de plantillas");
});

test("estructura de tarea: dos principales, corrección que no corresponde, RE no admitido", async () => {
  await importar([
    fila("FO-20", INST, "T20"), fila("FO-21", TRAS, "T20"),                       // dos principales
    fila("FO-22", GARANTIA, "T22"), fila("CO-22", CORR_INST, "T22"),             // Garantías no lleva corrección
    fila("FO-23", SERV_AD, "T23"), fila("RE-23", RE, "T23"),                     // Servicios Adicionales no admite RE
    fila("FO-24", INST, "T24"), fila("CO-24", CORR_INST, "T24", "Aprobado"),     // correcta: sin alerta
  ]);
  const a = await alertas("estructura_tarea");
  const porTarea = Object.fromEntries(a.map((x) => [x.tarea, x.detalle]));
  assert.match(porTarea.T20, /2 formularios principales/);
  assert.match(porTarea.T22, /no lleva corrección/);
  assert.match(porTarea.T23, /no admite RE/);
  assert.equal(porTarea.T24, undefined);
  // Si en Sytex se corrige (FO-21 se mueve a otra tarea), la alerta se cierra sola
  await importar([fila("FO-21", TRAS, "T21")]);
  assert.equal((await alertas("estructura_tarea")).filter((x) => x.tarea === "T20").length, 0);
});

test("asignar: reparto en varios paquetes, validaciones y anti doble asignación", async () => {
  await assert.rejects(asignar(aud1, [{ auditorId: aud1, codigos: ["FO-1"] }]), /coordinador o el apoyo/);
  await assert.rejects(asignar(coord, [{ auditorId: audInactivo, codigos: ["FO-1"] }]), /no está activo/);
  await assert.rejects(asignar(coord, [{ auditorId: aud1, codigos: ["RE-1"] }]), /principales o correcciones en estado Enviado/);
  const r = await asignar(coord, [
    { auditorId: aud1, codigos: ["FO-1", "FO-2"] },
    { auditorId: aud2, codigos: ["FO-3"] },
  ]);
  assert.equal(r.paquetes.length, 2);
  assert.equal(r.formularios, 3);
  await assert.rejects(asignar(apoyo, [{ auditorId: aud2, codigos: ["FO-1"] }]), /Ya están asignados: FO-1 \(Ana\)/);
  // el apoyo puede asignar
  await asignar(apoyo, [{ auditorId: aud2, codigos: ["FO-4", "FO-6"] }]);
});

test("RLS: auditor ve lo suyo, apoyo solo sus paquetes, analista no ve auditoría", async () => {
  const ana = await como(aud1, (c) => c.query("select codigo from asignaciones order by codigo"));
  assert.deepEqual(ana.rows.map((r) => r.codigo), ["FO-1", "FO-2"]);
  const ap = await como(apoyo, (c) => c.query("select codigo from asignaciones order by codigo"));
  assert.deepEqual(ap.rows.map((r) => r.codigo), ["FO-4", "FO-6"]);
  const ap2 = await como(apoyo2, (c) => c.query("select count(*)::int n from asignaciones"));
  assert.equal(ap2.rows[0].n, 0);
  assert.equal((await como(apoyo, (c) => c.query("select count(*)::int n from formularios"))).rows[0].n > 0, true, "el apoyo ve la bandeja");
  assert.equal((await como(interv, (c) => c.query("select count(*)::int n from formularios"))).rows[0].n, 0);
  assert.equal((await como(apoyo, (c) => c.query("select count(*)::int n from alertas"))).rows[0].n, 0, "alertas: solo coordinador");
  await assert.rejects(como(coord, (c) => c.query("insert into alertas(tipo, detalle) values ('no_auditable','x')")), /row-level security/);
});

test("reasignar: reinicia el tiempo, deja historia; el apoyo solo reasigna lo suyo", async () => {
  const antes = await asig("FO-2");
  await assert.rejects(rpc(apoyo, "reasignar_asignaciones", { p_ids: [antes.id], p_nuevo_auditor: aud2, p_motivo: null }), /que tú creaste/);
  await new Promise((r) => setTimeout(r, 20));
  await rpc(coord, "reasignar_asignaciones", { p_ids: [antes.id], p_nuevo_auditor: aud2, p_motivo: "Ana sin conexión" });
  const viejo = (await pool.query("select * from asignaciones where id=$1", [antes.id])).rows[0];
  const nuevo = await asig("FO-2");
  assert.equal(viejo.estado, "reasignada");
  assert.equal(viejo.reasignada_a, nuevo.id);
  assert.equal(nuevo.auditor_id, aud2);
  assert.equal(nuevo.estado, "pendiente");
  assert.ok(nuevo.asignado_en > antes.asignado_en, "el tiempo vuelve a cero");
  // apoyo reasigna lo que él asignó
  const fo6 = await asig("FO-6");
  await rpc(apoyo, "reasignar_asignaciones", { p_ids: [fo6.id], p_nuevo_auditor: aud1, p_motivo: null });
  // devolver a la bandeja
  const fo6b = await asig("FO-6");
  assert.equal(await rpc(apoyo, "devolver_asignaciones", { p_ids: [fo6b.id], p_motivo: "No corresponde" }), 1);
  assert.equal((await asig("FO-6")).estado, "devuelta");
  await asignar(coord, [{ auditorId: aud1, codigos: ["FO-6"] }]); // vuelve a estar libre
});

test("cierre: correo de Sytex del auditor + RE cerrado; otro correo = alerta", async () => {
  // FO-1 de Ana (correo Sytex ana@fibrazo.com), su tarea T1 tiene RE-1 en Enviado
  await importar([fila("FO-1", INST, "T1", "Aprobado", { revisadoPor: "ANA@fibrazo.com" })]);
  assert.equal((await asig("FO-1")).estado, "pendiente", "falta cerrar el RE");
  await importar([fila("RE-1", RE, "T1", "Aprobado", { revisadoPor: "ana@fibrazo.com" })]);
  const fo1 = await asig("FO-1");
  assert.equal(fo1.estado, "completada");
  assert.equal(fo1.cerrado_por_correo, "ana@fibrazo.com");
  // FO-3 de Beto lo cierra otra persona
  await importar([fila("FO-3", INST, "T3", "Cancelado", { revisadoPor: "otro@fibrazo.com" })]);
  assert.equal((await asig("FO-3")).estado, "cerrada_por_otro");
  const a = await alertas("cerrado_por_otro");
  assert.equal(a.length, 1);
  assert.match(a[0].detalle, /FO-3 estaba asignado a Beto pero lo cerró otro@fibrazo.com/);
  // el paquete de Ana (FO-1 completada, FO-2 reasignada) quedó cerrado
  const paq = (await pool.query("select estado from paquetes where id=$1", [fo1.paquete_id])).rows[0];
  assert.equal(paq.estado, "cerrado");
});

test("no auditable: el auditor lo pide, el coordinador responde o confirma", async () => {
  const fo4 = await asig("FO-4"); // de Beto
  await assert.rejects(rpc(aud1, "marcar_no_auditable", { p_asignacion: fo4.id, p_motivo: "x" }), /auditor asignado/);
  await assert.rejects(rpc(aud2, "marcar_no_auditable", { p_asignacion: fo4.id, p_motivo: " " }), /Explica/);
  await rpc(aud2, "marcar_no_auditable", { p_asignacion: fo4.id, p_motivo: "Fotos no cargan" });
  assert.equal((await alertas("no_auditable")).length, 1);
  await assert.rejects(rpc(coord, "resolver_alerta", { p_alerta: (await alertas("no_auditable"))[0].id, p_resolucion: "x" }), /confirmando o respondiendo/);
  await assert.rejects(rpc(coord, "resolver_no_auditable", { p_asignacion: fo4.id, p_confirmar: false, p_respuesta: "" }), /solución/);
  await rpc(coord, "resolver_no_auditable", { p_asignacion: fo4.id, p_confirmar: false, p_respuesta: "Ábrelas desde la app móvil" });
  let a = await asig("FO-4");
  assert.equal(a.estado, "pendiente");
  assert.equal(a.respuesta_coordinador, "Ábrelas desde la app móvil");
  // segunda vez: confirma
  await rpc(aud2, "marcar_no_auditable", { p_asignacion: a.id, p_motivo: "Siguen sin cargar" });
  await rpc(coord, "resolver_no_auditable", { p_asignacion: a.id, p_confirmar: true, p_respuesta: null });
  a = await asig("FO-4");
  assert.equal(a.estado, "no_auditable");
  assert.equal((await alertas("no_auditable")).length, 0);
});

test("regla de corrección: Cancelado ⇒ con corrección, Aprobado ⇒ sin ella; se cierra sola", async () => {
  const de = (lista) => lista.filter((x) => ["FO-30", "FO-31", "FO-32"].includes(x.codigo)); // otras pruebas dejan sus propios casos
  // Primera importación ya Cancelado y sin corrección: alerta (no hace falta un cambio previo).
  await importar([fila("FO-30", INST, "T30", "Cancelado"), fila("FO-31", TRAS, "T31", "Aprobado"), fila("FO-32", GARANTIA, "T32", "Cancelado")]);
  let gen = de(await alertas("generar_correccion"));
  assert.deepEqual(gen.map((x) => x.codigo), ["FO-30"], "Garantías no lleva corrección");
  assert.match(gen[0].detalle, /aún no tiene su corrección "Ops - Instalaciones - Correcion instalaciones"/);
  await importar([fila("FO-30", INST, "T30", "Aprobado"), fila("FO-31", TRAS, "T31", "Cancelado"), fila("FO-32", GARANTIA, "T32", "Aprobado")]);
  gen = de(await alertas("generar_correccion"));
  assert.deepEqual(gen.map((x) => x.codigo), ["FO-31"]);
  assert.equal(de(await alertas("eliminar_correccion")).length, 0, "FO-30 Aprobado y sin corrección: nada que eliminar");
  const r30 = (await pool.query("select resolucion, resuelta_por from alertas where tipo = 'generar_correccion' and codigo = 'FO-30'")).rows[0];
  assert.match(r30.resolucion, /ya no está Cancelado/);
  assert.equal(r30.resuelta_por, null, "la cerró el sistema");
  // Sytex crea la corrección: al importarla, la alerta se cierra sola.
  await importar([fila("FO-31C", CORR_INST, "T31")]);
  assert.equal(de(await alertas("generar_correccion")).length, 0);
  assert.match((await pool.query("select resolucion from alertas where tipo = 'generar_correccion' and codigo = 'FO-31'")).rows[0].resolucion, /ya aparece en Sytex/);
  const cambios = (await pool.query("select count(*)::int n from formulario_cambios where codigo in ('FO-30','FO-31','FO-32')")).rows[0].n;
  assert.equal(cambios, 3);
});

test("revisión de auditoría: mantiene sale de la lista; cambia espera a Sytex", async () => {
  await assert.rejects(asignar(coord, [{ auditorId: aud1, codigos: ["FO-6"] }], "revision"), /ya Aprobados o Cancelados/);
  await asignar(coord, [{ auditorId: aud1, codigos: ["FO-30"] }, { auditorId: aud2, codigos: ["FO-31"] }], "revision");
  const r30 = await asig("FO-30", "revision");
  assert.equal(r30.estado_al_asignar, "Aprobado");
  await rpc(aud1, "iniciar_revision", { p_asignacion: r30.id });
  await assert.rejects(rpc(aud1, "responder_revision", { p_asignacion: r30.id, p_resultado: "mantiene", p_comentario: "" }), /comentario/);
  assert.equal(await rpc(aud1, "responder_revision", { p_asignacion: r30.id, p_resultado: "mantiene", p_comentario: "Correcto" }), "completada");
  const r31 = await asig("FO-31", "revision");
  assert.equal(await rpc(aud2, "responder_revision", { p_asignacion: r31.id, p_resultado: "cambia", p_comentario: "Sí cumple, pasa a Aprobado" }), "esperando_sytex");
  const esperando = await asig("FO-31", "revision");
  assert.ok(esperando.respondido_en, "guarda cuándo respondió aunque siga esperando a Sytex");
  assert.equal(esperando.cerrado_en, null);
  await importar([fila("FO-31", TRAS, "T31", "Aprobado")]);
  const fin = await asig("FO-31", "revision");
  assert.equal(fin.estado, "completada");
  assert.equal(fin.resultado_revision, "cambia");
  // Aprobado y con corrección: hay que eliminarla.
  const elim = (await alertas("eliminar_correccion")).filter((x) => x.codigo === "FO-31");
  assert.equal(elim.length, 1);
  // Cerrada a mano: no se vuelve a abrir en la siguiente importación (Sytex no avisa cuando se elimina).
  await rpc(coord, "resolver_alerta", { p_alerta: elim[0].id, p_resolucion: "Corrección eliminada en Sytex" });
  await importar([fila("FO-31", TRAS, "T31", "Aprobado")]);
  assert.equal((await alertas("eliminar_correccion")).filter((x) => x.codigo === "FO-31").length, 0);
});

test("SLA por plantilla: solo coordinador; principales y correcciones, no RE", async () => {
  await assert.rejects(rpc(apoyo, "actualizar_sla_plantilla", { p_plantilla: INST, p_sla_minutos: 18 }), /coordinador/);
  await assert.rejects(rpc(coord, "actualizar_sla_plantilla", { p_plantilla: RE, p_sla_minutos: 5 }), /principal/);
  await rpc(coord, "actualizar_sla_plantilla", { p_plantilla: INST, p_sla_minutos: 18 });
  assert.equal((await pool.query("select sla_minutos from plantillas where plantilla=$1", [INST])).rows[0].sla_minutos, 18);
});

test("bitácora: una fila por archivo aunque vaya en varios lotes", async () => {
  const r1 = await rpc(coord, "importar_sytex_lote", { p_filas: JSON.stringify([fila("FO-40", INST, "T40"), fila("FO-40", INST, "T40")]), p_total_filas: 3, p_sin_cambios: 1, p_importacion_id: null });
  const r2 = await rpc(coord, "importar_sytex_lote", { p_filas: JSON.stringify([fila("FO-41", INST, "T41")]), p_total_filas: 3, p_sin_cambios: 1, p_importacion_id: r1.importacionId });
  assert.equal(r2.importacionId, r1.importacionId);
  const imp = (await pool.query("select * from importaciones where id=$1", [r1.importacionId])).rows[0];
  assert.equal(imp.nuevos, 2);
  assert.equal(imp.omitidas, 1, "el código repetido cuenta como omitido");
});
