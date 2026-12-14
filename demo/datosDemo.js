// Datos de ejemplo del ENTORNO DE PRUEBA. Todo se crea llamando a las
// mismas funciones de servidor que usa la app (crear_tarea_auditoria,
// iniciar_etapa, …) como el usuario correspondiente, así que pasan por las
// mismas validaciones. Después de cada paso se "retrocede el reloj" de lo
// recién escrito, para que haya historia de varios días y las métricas de
// tiempo tengan algo que mostrar desde el primer momento.
//
// Nombres, correos y proyectos son inventados.

export const CLAVE_DEMO = "demo1234";

export const USUARIOS_DEMO = [
  { clave: "laura", nombre: "Laura Gómez", rol: "Coordinadora (Auditoría + Interventoría)", coordA: true, coordI: true, pais: "Colombia", ciudad: "Montería" },
  { clave: "martina", nombre: "Martina Sosa", rol: "Coordinadora de Auditoría · Argentina", coordA: true, pais: "Argentina", ciudad: "Buenos Aires" },
  { clave: "gabriel", nombre: "Gabriel Núñez", rol: "Apoyo de asignaciones", apoyo: true, pais: "Argentina", ciudad: "Mendoza" },
  { clave: "andres", nombre: "Andrés Ruiz", rol: "Auditor · Instalaciones", auditor: true, familia: "Instalaciones", sytex: true, pais: "Colombia", ciudad: "Cartagena" },
  { clave: "beatriz", nombre: "Beatriz Mora", rol: "Auditora · Instalaciones", auditor: true, familia: "Instalaciones", sytex: true, pais: "Argentina", ciudad: "Córdoba" },
  { clave: "camilo", nombre: "Camilo Paz", rol: "Auditor · Mantenimientos", auditor: true, familia: "Mantenimientos", sytex: true, pais: "Colombia", ciudad: "Sincelejo" },
  { clave: "carlos", nombre: "Carlos Díaz", rol: "Analista de Interventoría", interv: true, pais: "Colombia", ciudad: "Lorica" },
  { clave: "diana", nombre: "Diana López", rol: "Analista de Interventoría", interv: true, pais: "Colombia", ciudad: "Cereté" },
  { clave: "elena", nombre: "Elena Vargas", rol: "Revisora de Interventoría", interv: true, pais: "Argentina", ciudad: "Rosario" },
  { clave: "felipe", nombre: "Felipe Rojas", rol: "Analista + auditor de Mantenimientos", interv: true, auditor: true, familia: "Mantenimientos", sytex: true, pais: "Colombia", ciudad: "Sahagún" },
].map((u) => ({ ...u, correo: `${u.clave}@demo.co`, correoSytex: u.sytex ? `${u.clave}@sytex-demo.co` : null }));

const H = 3_600_000;
const D = 24 * H;

export async function sembrar(db, comoRol) {
  const ahora = Date.now();
  const hace = (ms) => new Date(ahora - ms);
  const id = {};

  // --- Colaboradores ---
  for (const u of USUARIOS_DEMO) {
    id[u.clave] = (await db.query(
      "insert into auth.users(email, encrypted_password, created_at) values ($1, crypt($2, gen_salt('bf')), $3) returning id",
      [u.correo, CLAVE_DEMO, hace(30 * D)]
    )).rows[0].id;
    await db.query(
      `insert into colaboradores(id, nombre, correo, pais, ciudad_provincia, familia_auditoria, permiso_auditor,
         permiso_coordinador_auditoria, permiso_interventoria, permiso_coordinador_interventoria, creado_en,
         permiso_apoyo_auditoria, correo_sytex)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [id[u.clave], u.nombre, u.correo, u.pais, u.ciudad, u.familia ?? null, !!u.auditor, !!u.coordA, !!u.interv, !!u.coordI, hace(30 * D), !!u.apoyo, u.correoSytex]
    );
  }

  const como = (clave, fn, args) => comoRol({ sub: id[clave] }, async (tx) => {
    const nombres = Object.keys(args);
    const r = await tx.query(`select to_json(public.${fn}(${nombres.map((n, i) => `${n} => $${i + 1}`).join(", ")})) as r`, Object.values(args));
    return r.rows[0].r;
  });

  // --- Configuración: temas de Telegram y algunos chats personales (IDs inventados) ---
  await como("laura", "guardar_ajustes", {
    p_pausa_activa_min: 15, p_telegram_grupo_id: "-1009876543210",
    p_telegram_temas: JSON.stringify({ "Instalaciones y Traslados": "15", Mantenimientos: "18", "Escalar SST": "21" }),
  });
  for (const [clave, chat] of [["laura", "51000001"], ["andres", "51000002"], ["beatriz", "51000003"]]) {
    await como("laura", "guardar_telegram_chat", { p_colaborador: id[clave], p_chat_id: chat });
  }

  // Mueve al instante `t` todo lo que se acaba de escribir (fechas "de ahora").
  const COLUMNAS = [
    ["importaciones", "creado_en"], ["formularios", "actualizado_en"], ["formulario_cambios", "detectado_en"],
    ["paquetes", "creado_en"], ["paquetes", "cerrado_en"], ["asignaciones", "asignado_en"], ["asignaciones", "iniciado_en"],
    ["alertas", "creada_en"], ["alertas", "actualizada_en"], ["alertas", "resuelta_en"],
    ["proyectos", "creado_en"], ["proyectos", "actualizado_en"], ["proyectos", "finalizado_en"],
    ["etapas", "fecha_inicio"], ["etapas", "fecha_fin"], ["eventos_etapa", "creado_en"],
  ];
  // asignaciones.cerrado_en solo se mueve cuando el cierre no viene de Sytex (reasignar, devolver, revisión…).
  const COLUMNAS_CIERRE = [["asignaciones", "cerrado_en"]];
  const fechar = async (t) => {
    for (const [tabla, col] of [...COLUMNAS, ...COLUMNAS_CIERRE]) {
      await db.query(`update ${tabla} set ${col} = $1 where ${col} > now() - interval '20 minutes'`, [t]);
    }
  };
  const paso = async (t, clave, fn, args) => {
    const r = await como(clave, fn, args);
    await fechar(t);
    return r;
  };

  // --- Auditoría ---
  const INST = "Ops - Instalaciones - Instalación de Cliente";
  const TRAS = "Ops - Instalaciones - Traslados";
  const TVBOX = "Ops - Instalaciones - Instalacion de TV-Box";
  const CORR = "Ops - Mantenimientos - Mantenimiento Correctivo";
  const PREV = "Ops - Mantenimientos - Mantenimiento preventivo";
  const SERV = "Ops - Mantenimientos - Servicios Adicionales";
  const GAR = "Ops - Mantenimientos - Garantias";
  const RE = "Ops - Registro - Comprobación eléctrica";
  const sytex = (clave) => `${clave}@sytex-demo.co`;
  const proyectos = ["Proyecto - Colombia - Cartagena", "Proyecto - Colombia - Barranquilla", "Contratista - Colombia - Cartagena - Sitoc"];

  // Generador pseudoaleatorio con semilla: los datos salen iguales en cada reinicio.
  let semilla = 7;
  const azar = () => ((semilla = (semilla * 16807) % 2147483647) / 2147483647);

  let n = 0;
  const formularios = [];
  const nuevo = (plantilla, { tarea, estado = "Enviado", enviadoHace, cierreHace = null, quien = null, codigo }) => {
    n++;
    const f = {
      codigo: codigo ?? `FO-26-${3000100 + n}`,
      plantilla, proyecto: proyectos[n % 3], tarea: tarea ?? `TA-26-${1800100 + n}`,
      estadoSytex: estado, enviadoEl: ahora - enviadoHace,
      aprobadoEl: estado === "Aprobado" ? ahora - cierreHace : null,
      canceladoEl: estado === "Cancelado" ? ahora - cierreHace : null,
      revisadoPor: quien, aprobadoPor: null,
    };
    formularios.push(f);
    return f;
  };
  const conRe = (f, estado = "Enviado", cierreHace = null, quien = null) =>
    nuevo(RE, { tarea: f.tarea, estado, enviadoHace: ahora - f.enviadoEl, cierreHace, quien, codigo: `FO-26-${3500100 + n}` });

  // Histórico ya cerrado (da datos al "tiempo real por plantilla").
  const ritmo = { [INST]: 12, [TRAS]: 17, [TVBOX]: 8, [CORR]: 10, [PREV]: 18, [SERV]: 13, [GAR]: 11 };
  const turnos = [
    { quien: "andres", plantillas: [INST, INST, TRAS, INST, TVBOX] },
    { quien: "beatriz", plantillas: [INST, TRAS, INST, INST, TRAS] },
    { quien: "camilo", plantillas: [CORR, CORR, PREV, SERV, CORR, GAR] },
    { quien: "felipe", plantillas: [CORR, PREV, CORR, GAR, SERV] },
  ];
  for (let dia = 9; dia >= 2; dia--) {
    for (const t of turnos) {
      let reloj = ahora - dia * D + (8 - 5) * H; // ~8 a. m. hora Colombia (UTC-5) aprox.
      for (let i = 0; i < 9; i++) {
        const plantilla = t.plantillas[i % t.plantillas.length];
        reloj += (ritmo[plantilla] + Math.round((azar() - 0.5) * 6)) * 60000;
        nuevo(plantilla, { estado: azar() < 0.8 ? "Aprobado" : "Cancelado", enviadoHace: ahora - reloj + 6 * H, cierreHace: ahora - reloj, quien: sytex(t.quien) });
      }
    }
  }

  // Pendientes de hoy y de ayer (bandeja).
  const pend = [];
  const plantillasPend = [INST, INST, INST, TRAS, INST, TVBOX, INST, TRAS, INST, INST, INST, TRAS, INST, INST,
    CORR, CORR, PREV, CORR, SERV, GAR, CORR, PREV, CORR, CORR];
  plantillasPend.forEach((plantilla, i) => {
    const f = nuevo(plantilla, { enviadoHace: (i < 4 ? 30 : 10) * H - i * 17 * 60000 });
    if ([INST, TRAS, CORR, PREV].includes(plantilla) && i % 3 === 0) conRe(f);
    pend.push(f);
  });
  // Tarea que rompe el flujo: dos formularios principales.
  const dobleTarea = "TA-26-1899001";
  nuevo(INST, { tarea: dobleTarea, enviadoHace: 5 * H, codigo: "FO-26-3099001" });
  nuevo(TRAS, { tarea: dobleTarea, enviadoHace: 5 * H, codigo: "FO-26-3099002" });
  // Garantías con RE (Garantías no admite RE).
  const gar = nuevo(GAR, { enviadoHace: 7 * H, codigo: "FO-26-3099003" });
  conRe(gar);
  // Instalación cancelada que luego se aprueba (revisión de auditoría): genera "eliminar corrección".
  const revisada = nuevo(INST, { estado: "Cancelado", enviadoHace: 3 * D, cierreHace: 3 * D - 2 * H, quien: sytex("andres"), codigo: "FO-26-3099004" });
  // Correctivo cancelado sobre el que coordinación pide revisión.
  const paraRevisar = nuevo(CORR, { estado: "Cancelado", enviadoHace: 2 * D, cierreHace: 2 * D - 3 * H, quien: sytex("camilo"), codigo: "FO-26-3099005" });
  // Correcciones en Enviado: se auditan en su propia bandeja (por defecto, con quien auditó el principal).
  nuevo("Ops - Auditoria - Mantenimiento Correctivo Cambio de Equipo", { tarea: paraRevisar.tarea, enviadoHace: 20 * H, codigo: "FO-26-3199005" });
  const cancelada = nuevo(INST, { estado: "Cancelado", enviadoHace: 2 * D, cierreHace: 2 * D - H, quien: sytex("beatriz"), codigo: "FO-26-3099006" });
  nuevo("Ops - Instalaciones - Correcion instalaciones", { tarea: cancelada.tarea, enviadoHace: 6 * H, codigo: "FO-26-3199006" });
  const cancelada2 = nuevo(TRAS, { estado: "Cancelado", enviadoHace: 3 * D, cierreHace: 3 * D - H, quien: sytex("andres"), codigo: "FO-26-3099007" });
  nuevo("Ops - Instalaciones - Correcion instalaciones", { tarea: cancelada2.tarea, enviadoHace: 4 * H, codigo: "FO-26-3199007" });

  await paso(hace(10 * D), "laura", "importar_sytex_lote", { p_filas: JSON.stringify(formularios), p_total_filas: formularios.length, p_sin_cambios: 0 });

  const asignar = (t, quien, auditor, codigos, tipo = "auditoria", nota = null) =>
    paso(t, quien, "asignar_formularios", { p_reparto: JSON.stringify([{ auditorId: id[auditor], codigos }]), p_tipo: tipo, p_nota: nota });
  const idAsig = async (codigo, tipo = "auditoria") =>
    (await db.query("select id from asignaciones where codigo = $1 and tipo = $2 order by asignado_en desc limit 1", [codigo, tipo])).rows[0].id;
  const inst = pend.filter((f) => [INST, TRAS, TVBOX].includes(f.plantilla));
  const mant = pend.filter((f) => ![INST, TRAS, TVBOX].includes(f.plantilla));

  // Andrés: 5 de ayer. Dos ya validadas, una cerrada con el RE pendiente, dos pendientes (atrasadas).
  await asignar(hace(26 * H), "laura", "andres", inst.slice(0, 5).map((f) => f.codigo), "auditoria", "Lote de la mañana");
  // Beatriz: 4 de hoy; una la marca "no auditable".
  await asignar(hace(3 * H), "laura", "beatriz", inst.slice(5, 9).map((f) => f.codigo));
  await paso(hace(2 * H), "beatriz", "marcar_no_auditable", { p_asignacion: await idAsig(inst[6].codigo), p_motivo: "Las fotos del formulario no cargan en Sytex" });
  // Una de Beatriz se reasigna a Andrés (sin conexión).
  await paso(hace(90 * 60000), "laura", "reasignar_asignaciones", { p_ids: [await idAsig(inst[8].codigo)], p_nuevo_auditor: id.andres, p_motivo: "Beatriz reportó caída de internet" });
  // Camilo: 4 de mantenimiento; una la cierra otra persona.
  await asignar(hace(4 * H), "laura", "camilo", mant.slice(0, 4).map((f) => f.codigo));
  // Gabriel (apoyo) le asigna 3 a Felipe.
  await asignar(hace(2 * H), "gabriel", "felipe", mant.slice(4, 7).map((f) => f.codigo), "auditoria", "Apoyo: cubrir pico de mantenimientos");
  // Revisiones de auditoría.
  await asignar(hace(26 * H), "laura", "andres", [revisada.codigo], "revision", "El técnico envió nuevas fotos: verificar si la instalación sí cumple.");
  await asignar(hace(60 * 60000), "laura", "felipe", [paraRevisar.codigo], "revision", "Supervisión indica que el cambio de equipo sí se hizo; revisar evidencia.");

  // Segundo export: cierres de Sytex.
  const cerrar = (f, estado, minutosAtras, quien) => ({ ...f, estadoSytex: estado,
    aprobadoEl: estado === "Aprobado" ? ahora - minutosAtras * 60000 : null,
    canceladoEl: estado === "Cancelado" ? ahora - minutosAtras * 60000 : null, revisadoPor: quien });
  const reDe = (f) => formularios.find((x) => x.plantilla === RE && x.tarea === f.tarea);
  const deAndres = inst.slice(0, 5);
  const conReAndres = deAndres.find((f) => reDe(f)) ?? deAndres[2];
  const validadas = deAndres.filter((f) => f !== conReAndres).slice(0, 2);
  const cierres = [
    cerrar(validadas[0], "Aprobado", 23 * 60, sytex("andres")),
    cerrar(validadas[1], "Cancelado", 22 * 60 + 40, sytex("andres")),
    cerrar(conReAndres, "Aprobado", 22 * 60, sytex("andres")),       // su RE sigue en Enviado: "falta RE"
    cerrar(mant[1], "Aprobado", 2 * 60, "supervisor@sytex-demo.co"), // la cerró otra persona
    cerrar(mant[0], "Aprobado", 3 * 60, sytex("camilo")),
    cerrar(revisada, "Aprobado", 20 * 60, sytex("andres")),           // Cancelado → Aprobado
  ];
  for (const f of [...validadas, mant[0]]) {
    const r = reDe(f);
    if (r) cierres.push(cerrar(r, "Aprobado", 21 * 60, sytex(f === mant[0] ? "camilo" : "andres")));
  }
  await paso(hace(20 * H), "laura", "importar_sytex_lote", { p_filas: JSON.stringify(cierres), p_total_filas: cierres.length, p_sin_cambios: 0 });
  // Andrés respondió la revisión (cambia) antes del import: queda cerrada.
  const revAndres = await idAsig(revisada.codigo, "revision");
  await db.query(
    `update asignaciones set estado = 'completada', resultado_revision = 'cambia', comentario = 'Con las fotos nuevas cumple: pasa a Aprobado',
       iniciado_en = $2, cerrado_en = $3 where id = $1`,
    [revAndres, hace(22 * H), hace(20 * H)]);
  // --- Solicitudes a la coordinación (ayuda, bloqueo) ---
  const pendienteDe = async (clave) =>
    (await db.query("select codigo from asignaciones where auditor_id = $1 and estado = 'pendiente' order by asignado_en limit 1", [id[clave]])).rows[0]?.codigo ?? null;
  const ayudaBeatriz = await como("beatriz", "crear_novedad", {
    p_tipo: "ayuda", p_codigo: await pendienteDe("beatriz"),
    p_detalle: "La foto de la roseta está borrosa y no se lee la potencia. ¿La rechazo o pido otra foto al técnico?",
  });
  await db.query("update novedades set creada_en = $2, ultima_actualizacion = $2 where id = $1", [ayudaBeatriz, hace(6 * 60e3)]);
  await db.query("update pausas set inicio = $2 where novedad_id = $1", [ayudaBeatriz, hace(6 * 60e3)]);
  const novedadAndres = await como("andres", "crear_novedad", {
    p_tipo: "novedad", p_codigo: await pendienteDe("andres"), p_categoria: "sst", p_subcategoria: "EPP faltantes o en mal estado",
    p_detalle: "En la foto del poste el técnico trabaja sin casco ni guantes dieléctricos.",
  });
  await db.query("update novedades set creada_en = $2, ultima_actualizacion = $2 where id = $1", [novedadAndres, hace(25 * 60e3)]);
  // Pausas activas: Andrés ya tomó una hoy; Camilo está en pausa y ya pasó los 15 min sugeridos.
  const jornadaHace = (ms) => (Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Bogota", hour: "2-digit", hourCycle: "h23" }).format(new Date(ahora - ms))) < 12 ? "AM" : "PM");
  await db.query("insert into pausas (colaborador_id, tipo, jornada, inicio, fin, fin_registrado, creada_por) values ($1, 'activa', $2, $3, $4, $4, $1)",
    [id.andres, jornadaHace(2 * H), hace(2 * H), hace(2 * H - 12 * 60e3)]);
  const pausaCamilo = await como("camilo", "iniciar_pausa_activa", {});
  await db.query("update pausas set inicio = $2 where id = $1", [pausaCamilo, hace(18 * 60e3)]);
  const bloqueoFelipe = await como("felipe", "crear_novedad", {
    p_tipo: "bloqueo", p_detalle: "Sytex no me carga las fotos de los formularios desde hace un rato; ya borré caché y cambié de navegador.",
  });
  await como("laura", "comentar_novedad", { p_novedad: bloqueoFelipe, p_texto: "Gracias. Lo escalé a soporte de Sytex; avísame si vuelve." });
  await db.query("update novedades set creada_en = $2, ultima_actualizacion = $3, atendida_en = $4 where id = $1",
    [bloqueoFelipe, hace(52 * 60e3), hace(41 * 60e3), hace(45 * 60e3)]);
  await db.query("update novedad_mensajes set creado_en = $2 where novedad_id = $1", [bloqueoFelipe, hace(45 * 60e3)]);

  // --- Presencia ---
  // Sin Realtime real, la conexión sale de la última actividad. Para que se vea
  // variada, en este entorno cada marca de actividad mantiene "conectados" a
  // Laura, Andrés y Beatriz; Felipe se fue hace 25 min, Camilo hace 3 h y
  // Martina nunca ha entrado.
  await db.query(`create or replace function public.marcar_actividad()
    returns void language plpgsql security definer set search_path = public as $f$
    begin
      update colaboradores set ultima_actividad = now()
       where id = auth.uid() or correo in ('laura@demo.co', 'andres@demo.co', 'beatriz@demo.co');
    end; $f$`);
  await db.query("update colaboradores set ultima_actividad = now() where correo in ('laura@demo.co', 'andres@demo.co', 'beatriz@demo.co')");
  await db.query("update colaboradores set ultima_actividad = $1 where correo = 'felipe@demo.co'", [hace(25 * 60e3)]);
  await db.query("update colaboradores set ultima_actividad = $1 where correo = 'camilo@demo.co'", [hace(3 * 3600e3)]);
  await db.query("update colaboradores set ultima_actividad = $1 where correo in ('gabriel@demo.co', 'carlos@demo.co', 'diana@demo.co', 'elena@demo.co')", [hace(50 * 60e3)]);

  // --- Interventoría ---
  const etapa = (proyecto) => ({
    asignar: (t, i, claves) => paso(t, "laura", "asignar_responsables_etapa", { p_proyecto_id: proyecto, p_indice: i, p_colaboradores: claves.map((c) => id[c]) }),
    iniciar: (t, i, quien = "laura") => paso(t, quien, "iniciar_etapa", { p_proyecto_id: proyecto, p_indice: i }),
    pausar: (t, i, quien, motivo) => paso(t, quien, "pausar_etapa", { p_proyecto_id: proyecto, p_indice: i, p_motivo: motivo }),
    reanudar: (t, i, quien) => paso(t, quien, "reanudar_etapa", { p_proyecto_id: proyecto, p_indice: i }),
    finalizar: (t, i, quien, ubicacion = null, comentarios = null) =>
      paso(t, quien, "finalizar_etapa", { p_proyecto_id: proyecto, p_indice: i, p_ubicacion: ubicacion, p_comentarios: comentarios }),
    descartar: (t, i, motivo) => paso(t, "laura", "descartar_etapa", { p_proyecto_id: proyecto, p_indice: i, p_motivo: motivo }),
  });
  const carpeta = (p, i) => `https://drive.google.com/drive/folders/demo-${p.toLowerCase()}-etapa-${i}`;

  // Plan de responsables respetando la exclusión analista/revisor
  const plan = {
    0: ["carlos", "diana"], 1: ["diana"], 2: ["carlos"], 3: ["elena"], 4: ["felipe", "diana"],
    5: ["carlos"], 6: ["felipe"], 7: ["elena"], 8: ["diana"], 9: ["diana"], 10: ["carlos"], 11: ["elena"], 12: ["felipe"],
  };
  const duracionH = [10, 6, 8, 3, 12, 9, 11, 4, 7, 5, 4, 3, 2];

  // Recorre las etapas [desde, hasta] de un proyecto avanzando el reloj.
  async function avanzar(e, nombreProyecto, desde, hasta, t0, opciones = {}) {
    let t = t0;
    for (let i = desde; i <= hasta; i++) {
      if (opciones.noAplica?.includes(i)) {
        await e.descartar(t + 0.5 * H, i, "No aplica en este frente: lo entregó el cliente");
        t += H;
        continue;
      }
      await e.asignar(t, i, plan[i]);
      const quien = plan[i][0];
      await e.iniciar(t + 0.5 * H, i, quien);
      let fin = t + 0.5 * H + duracionH[i] * H;
      if (i === 4) { // una pausa en el camino
        await e.pausar(t + 3 * H, i, quien, "Esperando planos de la electrificadora");
        await e.reanudar(t + 20 * H, i, quien);
        fin += 17 * H;
      }
      const esRevision = [3, 7, 11].includes(i);
      await e.finalizar(fin, i, quien, esRevision ? null : carpeta(nombreProyecto, i), esRevision ? "Revisado sin observaciones" : null);
      t = fin + 2 * H; // tiempo muerto entre etapas
    }
    return t;
  }
  const relativo = (msAtras) => ahora - msAtras;
  const enFecha = async (fn, msAbsoluto, ...args) => fn(new Date(msAbsoluto), ...args);
  const envolver = (e) => ({
    asignar: (t, ...a) => enFecha(e.asignar, t, ...a),
    iniciar: (t, ...a) => enFecha(e.iniciar, t, ...a),
    pausar: (t, ...a) => enFecha(e.pausar, t, ...a),
    reanudar: (t, ...a) => enFecha(e.reanudar, t, ...a),
    finalizar: (t, ...a) => enFecha(e.finalizar, t, ...a),
    descartar: (t, ...a) => enFecha(e.descartar, t, ...a),
  });

  // P1 terminado (da datos a las métricas por fase)
  const p1 = await paso(hace(26 * D), "laura", "crear_proyecto", { p_nombre: "INT-UFI-SAHAGUN_I", p_zona_frente: "Frente Sur" });
  await avanzar(envolver(etapa(p1)), "SAHAGUN_I", 0, 12, relativo(26 * D) + H);

  // P2 a mitad de camino: revisión de despliegue (7) en curso
  const p2 = await paso(hace(12 * D), "laura", "crear_proyecto", { p_nombre: "INT-UFI-LORICA_IV", p_zona_frente: "Frente Norte" });
  const e2 = envolver(etapa(p2));
  const t2fin = await avanzar(e2, "LORICA_IV", 0, 6, relativo(12 * D) + H);
  await e2.asignar(t2fin, 7, plan[7]);
  await e2.iniciar(relativo(6 * H), 7, "elena"); // la revisión empezó esta mañana

  // P3 al principio, con la etapa 1 "no aplica" y la 2 pausada
  const p3 = await paso(hace(4 * D), "laura", "crear_proyecto", { p_nombre: "INT-UFI-MONTERIA_II", p_zona_frente: "Zona Centro" });
  const e3 = envolver(etapa(p3));
  const t3fin = await avanzar(e3, "MONTERIA_II", 0, 1, relativo(4 * D) + H, { noAplica: [1] });
  await e3.asignar(t3fin, 2, plan[2]);
  await e3.iniciar(t3fin + H, 2, "carlos");
  await e3.pausar(Math.min(t3fin + 6 * H, relativo(2 * H)), 2, "carlos", "Esperando información del cliente");

  // P4 recién creado: responsables de la etapa 0 asignados, sin iniciar
  const p4 = await paso(hace(6 * H), "laura", "crear_proyecto", { p_nombre: "INT-UFI-CERETE_I", p_zona_frente: null });
  await envolver(etapa(p4)).asignar(relativo(5 * H), 0, ["diana", "felipe"]);
}

function isoFecha(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
