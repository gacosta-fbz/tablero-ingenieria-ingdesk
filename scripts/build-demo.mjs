// Arma el ENTORNO DE PRUEBA en dist/demo: una copia de frontend/public que,
// en vez de conectarse a Supabase, corre un Postgres dentro del navegador
// (PGlite) con las migraciones reales y datos de ejemplo.
//
// Uso: npm run build:demo
//      Luego sirve dist/demo con cualquier servidor estático, por ejemplo:
//      npx serve dist/demo   (o súbelo a Netlify como un sitio aparte)
//
// No toca frontend/public: lo que se publica en producción no lleva nada de esto.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const destino = path.join(raiz, "dist", "demo");
const jsDemo = path.join(destino, "js", "demo");

rmSync(destino, { recursive: true, force: true });
cpSync(path.join(raiz, "frontend", "public"), destino, { recursive: true });

// 1) Configuración: modo demo en vez de URL/llave de Supabase.
writeFileSync(
  path.join(destino, "js", "supabaseConfig.js"),
  `// Generado por scripts/build-demo.mjs — ENTORNO DE PRUEBA, sin Supabase real.\n` +
    `export const supabaseConfig = { url: "https://demo.supabase.local", anonKey: "demo", demo: true };\n`
);

// 2) Código del servidor simulado y datos de ejemplo.
mkdirSync(jsDemo, { recursive: true });
for (const f of readdirSync(path.join(raiz, "demo")).filter((f) => f.endsWith(".js"))) {
  cpSync(path.join(raiz, "demo", f), path.join(jsDemo, f));
}

// 3) SQL: base que imita lo que Supabase trae + migraciones del repo, en orden.
// En el navegador no se carga la extensión pgcrypto (vendría como .tar.gz):
// solo se usa para las contraseñas de prueba, así que se reemplaza por dos
// funciones equivalentes basadas en md5. Nada de las migraciones depende de ella.
const base = readFileSync(path.join(raiz, "supabase", "test", "supabase_base.sql"), "utf8").replace(
  "create extension if not exists pgcrypto;",
  // función (no texto) como reemplazo: así "$'" no se interpreta como patrón
  () => `-- (modo prueba) reemplazo mínimo de pgcrypto para las contraseñas de demo
create or replace function public.gen_salt(text) returns text language sql immutable as $f$ select 'demo' $f$;
create or replace function public.crypt(clave text, sal text) returns text language sql immutable as $f$ select 'demo$' || md5(clave) $f$;`
);
if (!base.includes("modo prueba")) throw new Error("No se encontró la línea de pgcrypto en supabase_base.sql");
const carpetaMig = path.join(raiz, "supabase", "migrations");
const migraciones = readdirSync(carpetaMig).filter((f) => f.endsWith(".sql")).sort()
  .map((nombre) => ({ nombre, sql: readFileSync(path.join(carpetaMig, nombre), "utf8") }));
const datos = readFileSync(path.join(raiz, "demo", "datosDemo.js"), "utf8");
const huella = createHash("sha256").update(base + JSON.stringify(migraciones) + datos).digest("hex").slice(0, 12);
writeFileSync(
  path.join(jsDemo, "sql.js"),
  `// Generado por scripts/build-demo.mjs — no editar a mano.\n` +
    `export const HUELLA = ${JSON.stringify(huella)};\n` +
    `export const SQL_BASE = ${JSON.stringify(base)};\n` +
    `export const MIGRACIONES = ${JSON.stringify(migraciones, null, 1)};\n`
);

// 4) PGlite (Postgres en WebAssembly): solo los archivos que hacen falta.
const pglite = path.join(raiz, "node_modules", "@electric-sql", "pglite", "dist");
if (!existsSync(pglite)) {
  console.error("Falta @electric-sql/pglite — corre `npm install` primero.");
  process.exit(1);
}
const vendor = path.join(jsDemo, "vendor", "pglite");
mkdirSync(vendor, { recursive: true });
for (const f of readdirSync(pglite)) {
  if (/^(index\.js|chunk-[\w-]+\.js|pglite\.wasm|initdb\.wasm)$/.test(f)) {
    cpSync(path.join(pglite, f), path.join(vendor, f));
  }
}

// Los hostings de páginas no siempre sirven archivos .data: viaja como texto
// base64 y barraDemo.js lo decodifica en el navegador.
const aBase64 = (origen, destinoTxt) => writeFileSync(destinoTxt, readFileSync(origen).toString("base64"));
aBase64(path.join(pglite, "pglite.data"), path.join(vendor, "pglite.data.b64.txt"));

// 5) El export de Sytex de ejemplo lo arma barraDemo.js en el navegador con
//    los datos del momento (ver armarExportDeEjemplo).

// 6) Título distinguible.
const indice = path.join(destino, "index.html");
writeFileSync(indice, readFileSync(indice, "utf8").replace("<title>Tablero de Ingeniería</title>", "<title>Tablero de Ingeniería — Prueba</title>"));

console.log(`Entorno de prueba listo en ${destino} (huella ${huella})`);
