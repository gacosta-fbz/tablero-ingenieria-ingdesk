// Helpers para las pruebas SQL: ejecutan consultas "como" un usuario de
// Supabase (rol authenticated + request.jwt.claims, igual que PostgREST),
// para que RLS y las funciones security definer se comporten como en
// producción.
//
// Conexión: variables PGHOST, PGPORT, PGUSER, PGPASSWORD (las estándar de
// Postgres). Por defecto localhost:5432, usuario postgres. La base
// `tablero_test` se BORRA y se recrea en cada corrida.
import pg from "pg";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const BASE = "tablero_test";
const conexion = {
  host: process.env.PGHOST || "localhost",
  port: Number(process.env.PGPORT || 5432),
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD,
};

/** Recrea la base de prueba y aplica supabase_base.sql + todas las migraciones en orden. */
export async function reiniciarBase() {
  const admin = new pg.Client({ ...conexion, database: "postgres" });
  await admin.connect();
  await admin.query(`drop database if exists ${BASE} with (force)`);
  await admin.query(`create database ${BASE}`);
  await admin.end();
  const c = new pg.Client({ ...conexion, database: BASE });
  await c.connect();
  await c.query(readFileSync(path.join(aqui, "supabase_base.sql"), "utf8"));
  const carpeta = path.join(aqui, "..", "migrations");
  for (const f of readdirSync(carpeta).filter((x) => x.endsWith(".sql")).sort()) {
    await c.query(readFileSync(path.join(carpeta, f), "utf8"));
  }
  await c.end();
}

export const pool = new pg.Pool({ ...conexion, database: BASE });

export async function como(uid, fn) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    if (uid) {
      await c.query("set local role authenticated");
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: "authenticated" })]);
    } else {
      await c.query("set local role anon");
    }
    const r = await fn(c);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function crearUsuario(email, colab) {
  const { rows } = await pool.query(
    "insert into auth.users(email, encrypted_password) values ($1, crypt('clave1234', gen_salt('bf'))) returning id",
    [email]
  );
  const id = rows[0].id;
  if (colab) {
    await pool.query(
      `insert into colaboradores(id,nombre,correo,pais,ciudad_provincia,activo,permiso_coordinador_auditoria,permiso_auditor,permiso_interventoria,familia_auditoria)
       values ($1,$2,$3,$9,'Bogotá',$4,$5,$6,$7,$8)`,
      [id, colab.nombre, email, colab.activo ?? true, !!colab.coord, !!colab.auditor, !!colab.interv, colab.familia ?? null, colab.pais ?? "Colombia"]
    );
    // Columnas que llegaron en migraciones posteriores (si existen).
    await pool.query(
      `update colaboradores set permiso_apoyo_auditoria = $2, correo_sytex = $3 where id = $1`,
      [id, !!colab.apoyo, colab.correoSytex ?? null]
    );
  }
  return id;
}
