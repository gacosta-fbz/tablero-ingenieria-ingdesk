# Entorno de prueba

Una copia del tablero que funciona **sin Supabase**: corre un Postgres real
dentro del navegador ([PGlite](https://pglite.dev), Postgres compilado a
WebAssembly) con las mismas migraciones de `supabase/migrations`, y responde
a las llamadas del SDK de Supabase desde ahí. RLS, las funciones de servidor
y el trigger de cierre automático se comportan igual que en producción,
porque son el mismo SQL.

## Armarlo y abrirlo

```bash
npm install
npm run build:demo        # genera dist/demo
npx serve dist/demo       # o cualquier servidor estático; también se puede subir a Netlify como sitio aparte
```

No se puede abrir con doble clic (`file://`): los navegadores bloquean los
módulos de JavaScript así. Hace falta un servidor, aunque sea local.

## Qué trae

- 10 usuarios de ejemplo (contraseña de todos: `demo1234`): coordinadoras de Colombia y Argentina,
  apoyo de asignaciones, auditores (con su correo de Sytex) y analistas de
  Interventoría; botones para entrar con un clic y un selector "Entrar como"
  en la barra inferior.
- Auditoría con las plantillas reales: ~300 formularios (8 días de cierres
  para medir el tiempo real por plantilla), bandeja pendiente, paquetes con
  auditorías validadas, una con el RE pendiente, una cerrada por otra
  persona, un "no auditable", una reasignación, revisiones de auditoría, un
  cambio de resultado y dos tareas que rompen el flujo.
- 4 proyectos de Interventoría en distintos puntos.
- "Usar export de ejemplo": arma en el momento un .xlsx con el formato de
  Sytex a partir de lo que hay asignado (cierres de auditorías pendientes con
  el correo de su auditor, formularios nuevos y dos filas que se omiten) y lo
  deja listo en el importador.
- "Reiniciar datos": vuelve al estado inicial.

Los cambios se guardan en el navegador (IndexedDB); si el navegador no lo
permite, viven en memoria hasta recargar.

## Qué no simula

- El correo de invitación: un colaborador creado en el entorno de prueba
  entra directamente con `demo1234`.
- Realtime por red: después de cada cambio se avisa a las vistas abiertas en
  la misma pestaña.
- La Edge Function `colaboradores` corre aquí como una copia en JavaScript de
  `supabase/functions/colaboradores/index.ts` (`demo/servidorDemo.js`): si
  cambias una, cambia la otra.

## Archivos

- `servidorDemo.js` — el "Supabase" simulado (auth, PostgREST mínimo, RPC, Edge Function).
- `datosDemo.js` — datos de ejemplo, creados llamando a las funciones reales como cada usuario.
- `barraDemo.js` — arranque en el navegador, barra inferior, Realtime local.
- `scripts/build-demo.mjs` — arma `dist/demo` a partir de `frontend/public` (que no se modifica).

Nada de esto se publica en producción: `frontend/public` solo carga el modo
prueba si `supabaseConfig.demo` es `true`, y eso solo lo escribe `build:demo`.
