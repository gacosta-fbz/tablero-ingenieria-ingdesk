// Única puerta de entrada al SDK de Supabase — el resto del código importa
// desde aquí, nunca directo del CDN, para no repetir la versión en varios
// archivos.
const VERSION = "2.45.4";

const { createClient } = await import(
  `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@${VERSION}/+esm`
);

import { supabaseConfig } from "./supabaseConfig.js";

// Entorno de prueba (solo en la copia que arma `npm run build:demo`): en vez
// de hablar con Supabase por red, el SDK usa un "fetch" que responde un
// Postgres dentro del navegador con las mismas migraciones. En producción
// `supabaseConfig.demo` no existe y la carpeta js/demo ni siquiera se publica.
let modoDemo = null;
let opciones = {};
if (supabaseConfig.demo) {
  modoDemo = await import("./demo/barraDemo.js");
  opciones = { global: { fetch: await modoDemo.iniciar() } };
}

export const supabase = createClient(supabaseConfig.url, supabaseConfig.anonKey, opciones);

if (modoDemo) modoDemo.conectar(supabase);
