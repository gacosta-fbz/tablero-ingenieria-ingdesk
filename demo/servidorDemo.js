// ENTORNO DE PRUEBA — "Supabase" simulado dentro del navegador.
//
// Corre un Postgres real (PGlite, compilado a WebAssembly) con las MISMAS
// migraciones de supabase/migrations, y responde a las peticiones que hace
// el SDK de Supabase (auth, PostgREST y la Edge Function `colaboradores`)
// sin salir del navegador. Las consultas se ejecutan con el rol
// `authenticated` y los claims del usuario, igual que en Supabase, así que
// RLS, las funciones de servidor y el trigger de cierre automático se
// comportan como en producción.
//
// Lo que NO se simula: el envío real de correos (la invitación queda con la
// contraseña de prueba) y Realtime por red (se reemplaza por un aviso local
// después de cada cambio — ver barraDemo.js).
//
// Este archivo no usa nada exclusivo del navegador: se puede probar en Node.

import { SQL_BASE, MIGRACIONES } from "./sql.js";
import { sembrar, CLAVE_DEMO } from "./datosDemo.js";

export { CLAVE_DEMO };

/**
 * @param {{PGlite:any, pgcrypto?:any, fsBundle?:Blob, borrarBase?:()=>Promise<void>, dataDir?:string, alProgreso?:(texto:string)=>void, alCambiar?:()=>void}} opciones
 */
export async function crearServidor({ PGlite, pgcrypto, fsBundle, dataDir, alProgreso = () => {}, alCambiar = () => {}, borrarBase }) {
  alProgreso("Iniciando la base de datos…");
  const extensions = pgcrypto ? { pgcrypto } : {};
  // fsBundle: archivos base de Postgres (pglite.data) ya cargados, si el
  // hosting no puede servir el .data original.
  const comunes = fsBundle ? { extensions, fsBundle } : { extensions };
  let db = await PGlite.create({ dataDir, ...comunes });

  const existe = (await db.query("select to_regclass('public.colaboradores') as r")).rows[0].r;
  if (!existe) {
    // La base nueva se arma en memoria (cientos de consultas, rapidísimo) y
    // después se copia de una sola vez al almacenamiento del navegador. Si se
    // armara directo sobre IndexedDB, cada consulta esperaría a que el
    // navegador guarde y tardaría casi un minuto.
    const memoria = dataDir ? await PGlite.create({ ...comunes }) : db;
    alProgreso("Aplicando migraciones…");
    await memoria.exec(SQL_BASE);
    for (const m of MIGRACIONES) {
      alProgreso(`Aplicando ${m.nombre}…`);
      await memoria.exec(m.sql);
    }
    alProgreso("Cargando datos de ejemplo…");
    await sembrar(memoria, (claims, fn) => comoRolEn(memoria, claims, fn));
    if (dataDir) {
      alProgreso("Guardando en el navegador…");
      const copia = await memoria.dumpDataDir("none");
      await memoria.close();
      await db.close();
      await borrarBase?.();
      db = await PGlite.create({ dataDir, ...comunes, loadDataDir: copia });
    }
  }

  const comoRol = (claims, fn) => comoRolEn(db, claims, fn);

  // PGlite es una sola conexión: si dos peticiones del navegador llegan a la
  // vez (p. ej. la recarga tras una acción y la de "tiempo real"), sus
  // consultas pueden mezclarse. Se atienden de a una, en orden.
  let cola = Promise.resolve();
  const enFila = (fn) => {
    const resultado = cola.then(fn, fn);
    cola = resultado.catch(() => {});
    return resultado;
  };

  const fetchDemo = (entrada, init = {}) => enFila(() => atenderFetch(entrada, init));

  const atenderFetch = async (entrada, init = {}) => {
    const url = new URL(typeof entrada === "string" ? entrada : entrada.url);
    const metodo = (init.method || (typeof entrada === "string" ? "GET" : entrada.method) || "GET").toUpperCase();
    const cabeceras = new Headers(init.headers || (typeof entrada === "string" ? undefined : entrada.headers));
    // --- Storage (fotos de solicitudes): en memoria; se pierden al recargar la página ---
    if (url.pathname.startsWith("/storage/v1/object/")) return atenderStorage(url, metodo, init.body);
    let cuerpo = {};
    if (init.body) {
      try { cuerpo = JSON.parse(init.body); } catch { cuerpo = {}; }
    }
    const claims = leerToken((cabeceras.get("authorization") || "").replace(/^Bearer /i, ""));
    try {
      const [status, datos] = await atender(url, metodo, cuerpo, claims);
      return responder(status, datos);
    } catch (e) {
      console.warn("[entorno de prueba]", metodo, url.pathname, e.message);
      const status = e.code === "42501" ? 403 : 400;
      return responder(status, { code: e.code ?? "XX000", message: e.message, details: e.detail ?? null, hint: e.hint ?? null });
    }
  };

  const archivosDemo = new Map(); // "bucket/ruta" → Blob
  async function atenderStorage(url, metodo, cuerpo) {
    const resto = decodeURIComponent(url.pathname.slice("/storage/v1/object/".length));
    if (metodo === "POST" || metodo === "PUT") {
      let blob = cuerpo;
      if (cuerpo instanceof FormData) blob = [...cuerpo.values()].find((v) => v instanceof Blob);
      if (!(blob instanceof Blob)) return responder(400, { message: "Archivo vacío" });
      if (blob.size > 400 * 1024) return responder(413, { statusCode: "413", error: "Payload too large", message: "The object exceeded the maximum allowed size" });
      archivosDemo.set(resto, blob);
      return responder(200, { Key: resto, Id: crypto.randomUUID() });
    }
    if (metodo === "GET") {
      const clave = resto.replace(/^authenticated\//, "");
      const blob = archivosDemo.get(clave);
      if (!blob) return responder(404, { statusCode: "404", error: "not_found", message: "Object not found" });
      return new Response(blob, { status: 200, headers: { "Content-Type": blob.type || "image/jpeg" } });
    }
    if (metodo === "DELETE") {
      let prefijos = [];
      try { prefijos = JSON.parse(cuerpo).prefixes ?? []; } catch { /* nada */ }
      for (const r of prefijos) archivosDemo.delete(`${resto}/${r}`);
      return responder(200, prefijos.map((name) => ({ name })));
    }
    return responder(405, { message: "No simulado" });
  }

  async function atender(url, metodo, cuerpo, claims) {
    const ruta = url.pathname;

    // --- Auth ---
    if (ruta === "/auth/v1/token") {
      const tipo = url.searchParams.get("grant_type");
      let fila = null;
      if (tipo === "password") {
        fila = (await db.query(
          "select * from auth.users where email = lower($1) and encrypted_password = crypt($2, encrypted_password)",
          [cuerpo.email ?? "", cuerpo.password ?? ""]
        )).rows[0];
        if (!fila) return [400, { error: "invalid_grant", error_description: "Invalid login credentials", code: "invalid_credentials", msg: "Invalid login credentials" }];
      } else if (tipo === "refresh_token") {
        const id = String(cuerpo.refresh_token || "").replace(/^demo\./, "");
        fila = (await db.query("select * from auth.users where id::text = $1", [id])).rows[0];
        if (!fila) return [400, { error: "invalid_grant", error_description: "Invalid Refresh Token" }];
      }
      if (fila) return [200, sesion(fila)];
    }
    if (ruta === "/auth/v1/user") {
      if (!claims?.sub) return [401, { msg: "invalid JWT" }];
      if (metodo === "PUT" && cuerpo.password) {
        await db.query("update auth.users set encrypted_password = crypt($2, gen_salt('bf')) where id = $1", [claims.sub, cuerpo.password]);
      }
      const fila = (await db.query("select * from auth.users where id = $1", [claims.sub])).rows[0];
      return [200, sesion(fila).user];
    }
    if (ruta === "/auth/v1/logout") return [204, null];

    // --- PostgREST ---
    if (ruta.startsWith("/rest/v1/rpc/")) {
      const r = await rpc(ruta.slice("/rest/v1/rpc/".length), cuerpo, claims);
      alCambiar();
      return [200, r];
    }
    if (ruta.startsWith("/rest/v1/") && metodo === "GET") {
      return [200, await seleccionar(ruta.slice("/rest/v1/".length), url.searchParams, claims)];
    }
    if (ruta.startsWith("/rest/v1/")) {
      return [405, { message: "El frontend no escribe directo en las tablas: toda escritura pasa por funciones." }];
    }

    // --- Edge Function ---
    if (ruta === "/functions/v1/colaboradores") {
      const r = await funcionColaboradores(claims, cuerpo);
      if (r[0] === 200) alCambiar();
      return r;
    }
    return [404, { message: `Ruta no simulada: ${ruta}` }];
  }

  // ------------------------------------------------------------------
  // PostgREST mínimo: select con relaciones anidadas, eq/in/is, order, limit
  // ------------------------------------------------------------------
  const cacheRelaciones = new Map();
  async function relacion(padre, hijo) {
    const clave = `${padre}>${hijo}`;
    if (!cacheRelaciones.has(clave)) {
      const { rows } = await db.query(
        `select a.attname as hijo_col, af.attname as padre_col
           from pg_constraint c
           join pg_class tc on tc.oid = c.conrelid
           join pg_class tp on tp.oid = c.confrelid
           join lateral unnest(c.conkey, c.confkey) with ordinality as k(hc, pc, n) on true
           join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.hc
           join pg_attribute af on af.attrelid = c.confrelid and af.attnum = k.pc
          where c.contype = 'f' and tc.relname = $1 and tp.relname = $2
          order by c.oid, k.n`,
        [hijo, padre]
      );
      if (!rows.length) throw Object.assign(new Error(`Sin relación entre ${padre} y ${hijo}`), { code: "PGRST200" });
      cacheRelaciones.set(clave, rows);
    }
    return cacheRelaciones.get(clave);
  }

  async function columnasSql(tabla, arbol, alias) {
    const partes = [];
    for (const it of arbol) {
      if (it.col) {
        partes.push(it.col === "*" ? `${alias}.*` : `${alias}.${ident(it.col)}`);
        continue;
      }
      const rel = await relacion(tabla, it.tabla);
      const sub = `${alias}_${it.tabla}`;
      const cond = rel.map((r) => `${sub}.${ident(r.hijo_col)} = ${alias}.${ident(r.padre_col)}`).join(" and ");
      const interno = await columnasSql(it.tabla, it.hijos, sub);
      partes.push(`(select coalesce(json_agg(x), '[]'::json) from (select ${interno} from public.${ident(it.tabla)} ${sub} where ${cond}) x) as ${ident(it.tabla)}`);
    }
    return partes.join(", ");
  }

  async function seleccionar(tabla, params, claims) {
    const cols = await columnasSql(tabla, parsearSelect(params.get("select") || "*"), "t");
    const where = [];
    const valores = [];
    let orden = "";
    let limite = "";
    for (const [k, v] of params) {
      if (k === "select") continue;
      if (k === "order") {
        orden = " order by " + v.split(",").map((p) => {
          const [c, dir] = p.split(".");
          return `t.${ident(c)} ${dir === "desc" ? "desc" : "asc"}`;
        }).join(", ");
        continue;
      }
      if (k === "limit") { limite = ` limit ${Number(v) | 0}`; continue; }
      if (k === "offset") { limite += ` offset ${Number(v) | 0}`; continue; }
      if (k === "or") {
        // or=(col.op.valor,col.op.valor)
        const partes = partirOr(v.replace(/^\(/, "").replace(/\)$/, ""));
        where.push("(" + partes.map((parte) => {
          const i = parte.indexOf(".");
          return condicion(parte.slice(0, i), parte.slice(i + 1), valores);
        }).join(" or ") + ")");
        continue;
      }
      where.push(condicion(k, v, valores));
    }
    const sql = `select coalesce(json_agg(r), '[]'::json) as filas from (select ${cols} from public.${ident(tabla)} t${where.length ? " where " + where.join(" and ") : ""}${orden}${limite}) r`;
    return comoRol(claims, async (tx) => (await tx.query(sql, valores)).rows[0].filas);
  }

  const cacheTipos = new Map();
  async function rpc(nombre, args, claims) {
    ident(nombre);
    if (!cacheTipos.has(nombre)) {
      const { rows } = await db.query(
        "select unnest(proargnames) as n, format_type(unnest(proargtypes), null) as t from pg_proc where proname = $1",
        [nombre]
      );
      const conjunto = (await db.query("select bool_or(proretset) as r from pg_proc where proname = $1", [nombre])).rows[0]?.r;
      cacheTipos.set(nombre, { tipos: Object.fromEntries(rows.map((r) => [r.n, r.t])), conjunto: !!conjunto });
    }
    const { tipos, conjunto } = cacheTipos.get(nombre);
    const nombres = Object.keys(args || {});
    const valores = nombres.map((n) => {
      const v = args[n];
      if (v != null && /json/.test(tipos[n] || "")) return JSON.stringify(v);
      return v;
    });
    const llamada = `public.${ident(nombre)}(${nombres.map((n, i) => `${ident(n)} => $${i + 1}${tipos[n] ? `::${tipos[n]}` : ""}`).join(", ")})`;
    // Como PostgREST: una función que devuelve un conjunto responde un arreglo.
    const sql = conjunto
      ? `select coalesce(json_agg(x), '[]'::json) as r from ${llamada} x`
      : `select to_json(${llamada}) as r`;
    return comoRol(claims, async (tx) => (await tx.query(sql, valores)).rows[0].r);
  }

  // ------------------------------------------------------------------
  // Edge Function `colaboradores` (misma lógica que supabase/functions/colaboradores/index.ts)
  // ------------------------------------------------------------------
  async function funcionColaboradores(claims, cuerpo) {
    if (!claims?.sub) return [401, { error: "No hay una sesión válida." }];
    const sol = (await db.query("select * from colaboradores where id = $1", [claims.sub])).rows[0];
    if (!sol?.activo || !(sol.permiso_coordinador_auditoria || sol.permiso_coordinador_interventoria)) {
      return [403, { error: "Solo un coordinador puede gestionar colaboradores." }];
    }
    const p = cuerpo.permisos || {};
    const permisos = [!!p.auditor, !!p.coordinadorAuditoria, !!p.interventoria, !!p.coordinadorInterventoria, !!p.apoyoAuditoria];
    const correoSytex = cuerpo.correoSytex ? String(cuerpo.correoSytex).trim().toLowerCase() : null;
    const familia = cuerpo.familiaAuditoria || null;
    if (familia && !["Instalaciones", "Mantenimientos"].includes(familia)) return [400, { error: "Familia de auditoría inválida." }];

    if (cuerpo.accion === "crear") {
      const { nombre, correo, pais, ciudadProvincia } = cuerpo;
      if (!nombre || !correo || !pais || !ciudadProvincia) return [400, { error: "Completa nombre, correo, país y ciudad." }];
      const correoN = String(correo).trim().toLowerCase();
      if ((await db.query("select 1 from auth.users where email = $1", [correoN])).rows.length) {
        return [400, { error: "No se pudo crear la cuenta de acceso: A user with this email address has already been registered" }];
      }
      const id = (await db.query(
        "insert into auth.users(email, encrypted_password) values ($1, crypt($2, gen_salt('bf'))) returning id",
        [correoN, CLAVE_DEMO]
      )).rows[0].id;
      await db.query(
        `insert into colaboradores(id, nombre, correo, pais, ciudad_provincia, familia_auditoria,
           permiso_auditor, permiso_coordinador_auditoria, permiso_interventoria, permiso_coordinador_interventoria,
           permiso_apoyo_auditoria, correo_sytex)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, String(nombre).trim(), correoN, String(pais).trim(), String(ciudadProvincia).trim(), familia, ...permisos, correoSytex]
      );
      return [200, { uid: id }];
    }
    if (cuerpo.accion === "actualizar") {
      const { uid, nombre, pais, ciudadProvincia } = cuerpo;
      if (!uid || !nombre || !pais || !ciudadProvincia) return [400, { error: "Faltan datos." }];
      if (uid === claims.sub && !permisos[1] && !permisos[3]) return [400, { error: "No puedes quitarte a ti mismo el permiso de coordinador." }];
      await db.query(
        `update colaboradores set nombre=$2, pais=$3, ciudad_provincia=$4, familia_auditoria=$5, permiso_auditor=$6,
           permiso_coordinador_auditoria=$7, permiso_interventoria=$8, permiso_coordinador_interventoria=$9,
           permiso_apoyo_auditoria=$10, correo_sytex=$11, actualizado_en = now() where id=$1`,
        [uid, String(nombre).trim(), String(pais).trim(), String(ciudadProvincia).trim(), familia, ...permisos, correoSytex]
      );
      return [200, { ok: true }];
    }
    if (cuerpo.accion === "set_activo") {
      if (!cuerpo.uid || typeof cuerpo.activo !== "boolean") return [400, { error: "Faltan datos." }];
      if (cuerpo.uid === claims.sub && !cuerpo.activo) return [400, { error: "No puedes desactivarte a ti mismo." }];
      await db.query("update colaboradores set activo = $2, actualizado_en = now() where id = $1", [cuerpo.uid, cuerpo.activo]);
      return [200, { ok: true }];
    }
    if (cuerpo.accion === "reenviar_invitacion") return [200, { ok: true, tipo: "invitacion" }];
    return [400, { error: "Acción desconocida." }];
  }

  return { db, fetch: fetchDemo };
}

// ----------------------------------------------------------------------
// Utilidades
// ----------------------------------------------------------------------

/** Ejecuta `fn` en una transacción con el rol y los claims de Supabase (como PostgREST). */
async function comoRolEn(db, claims, fn) {
  return db.transaction(async (tx) => {
    if (claims?.sub) {
      await tx.query("set local role authenticated");
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ ...claims, role: "authenticated" })]);
    } else {
      // Igual que PostgREST: también una petición anónima lleva sus claims.
      await tx.query("set local role anon");
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "anon" })]);
    }
    return fn(tx);
  });
}

function responder(status, datos) {
  const sinCuerpo = status === 204 || datos === null || datos === undefined;
  return new Response(sinCuerpo ? null : JSON.stringify(datos), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const b64url = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const desdeB64url = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))));

/** Token con formato JWT (sin firma real: no sale del navegador). */
function sesion(fila) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const creado = fila.created_at instanceof Date ? fila.created_at.toISOString() : fila.created_at;
  const user = {
    id: fila.id, email: fila.email, aud: "authenticated", role: "authenticated",
    app_metadata: { provider: "email" }, user_metadata: {}, created_at: creado,
  };
  const token = [
    b64url(JSON.stringify({ alg: "none", typ: "JWT" })),
    b64url(JSON.stringify({ sub: fila.id, email: fila.email, role: "authenticated", aud: "authenticated", exp })),
    "demo",
  ].join(".");
  return { access_token: token, token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: "demo." + fila.id, user };
}

function leerToken(token) {
  const partes = (token || "").split(".");
  if (partes.length !== 3 || partes[2] !== "demo") return null;
  try {
    const p = JSON.parse(desdeB64url(partes[1]));
    if (p.exp && p.exp * 1000 < Date.now()) return null;
    return p;
  } catch {
    return null;
  }
}

function ident(s) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw Object.assign(new Error(`Identificador inválido: ${s}`), { code: "PGRST100" });
  return `"${s}"`;
}

function parsearSelect(texto) {
  let i = 0;
  const lista = () => {
    const items = [];
    while (i < texto.length) {
      while (texto[i] === " " || texto[i] === ",") i++;
      if (i >= texto.length || texto[i] === ")") break;
      let nombre = "";
      while (i < texto.length && !"(),".includes(texto[i])) nombre += texto[i++];
      nombre = nombre.trim();
      if (texto[i] === "(") {
        i++;
        const hijos = lista();
        i++;
        items.push({ tabla: nombre, hijos });
      } else {
        items.push({ col: nombre });
      }
    }
    return items;
  };
  return lista();
}

/** Traduce un filtro de PostgREST (`op.valor`) a SQL, agregando el valor a `valores`. */
function condicion(columna, expresion, valores) {
  const p = expresion.indexOf(".");
  const op = expresion.slice(0, p);
  const val = expresion.slice(p + 1);
  const col = `t.${ident(columna)}`;
  const param = (x) => { valores.push(x); return `$${valores.length}`; };
  switch (op) {
    case "eq": return `${col}::text = ${param(val)}`;
    case "neq": return `${col}::text <> ${param(val)}`;
    case "in": return `${col}::text = any(${param(parsearIn(val))}::text[])`;
    case "gte": return `${col} >= ${param(val)}`;
    case "lte": return `${col} <= ${param(val)}`;
    case "gt": return `${col} > ${param(val)}`;
    case "lt": return `${col} < ${param(val)}`;
    case "ilike": return `${col}::text ilike ${param(val.replace(/\*/g, "%"))}`;
    case "is": return `${col} is ${val === "null" ? "null" : val === "true" ? "true" : "false"}`;
    default: throw Object.assign(new Error(`Filtro no simulado: ${op}`), { code: "PGRST100" });
  }
}

function partirOr(texto) {
  const out = [];
  let actual = "";
  let nivel = 0;
  for (const ch of texto) {
    if (ch === "(") nivel++;
    if (ch === ")") nivel--;
    if (ch === "," && nivel === 0) { out.push(actual); actual = ""; } else actual += ch;
  }
  if (actual) out.push(actual);
  return out;
}

function parsearIn(v) {
  const dentro = v.replace(/^\(/, "").replace(/\)$/, "");
  const out = [];
  let actual = "";
  let comillas = false;
  for (const ch of dentro) {
    if (ch === '"') comillas = !comillas;
    else if (ch === "," && !comillas) { out.push(actual); actual = ""; }
    else actual += ch;
  }
  if (dentro.length) out.push(actual);
  return out;
}
