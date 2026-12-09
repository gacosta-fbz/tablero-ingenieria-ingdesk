# Tablero de Ingeniería — Auditoría e Interventoría

Sistema interno para asignación, seguimiento y métricas de los equipos de
**Auditoría** (revisión de formularios Sytex) e **Interventoría** (proyectos
de diseño FTTH / permisos en infraestructura eléctrica).

Reemplaza el flujo manual basado en Google Sheets + Apps Script (frágil:
cada actualización borraba y re-pegaba toda la tabla, perdiendo el vínculo
entre asignación y resultado una vez el formulario se resolvía).

## Stack

- **Supabase** — Postgres (base de datos), Authentication (login) y Edge
  Functions, todo en el plan gratuito (no requiere tarjeta de pago).
- **Validación del lado servidor de verdad** — a diferencia de una
  solución basada solo en reglas declarativas, aquí la máquina de estados
  de una tarea, la anti-doble-asignación de códigos y el cierre automático
  cuando Sytex ya tiene resultado corren dentro de la base de datos
  (funciones de Postgres y un trigger — ver
  `supabase/migrations/0002_funciones.sql`), no en el navegador. Row Level
  Security (`supabase/migrations/0001_init.sql`) controla, aparte, quién
  puede leer/escribir cada fila.
- **Frontend** — app web estática (HTML/JS + el SDK de Supabase vía CDN,
  más SheetJS vía CDN para leer el .xlsx de Sytex en el navegador), sin
  build step, servida con **Netlify** (gratis, se publica arrastrando una
  carpeta).

## Estructura del repositorio

```
docs/                Documentación: modelo de datos, arquitectura, despliegue
domain/               Lógica de negocio pura (sin dependencias externas), con tests —
                       la usa el frontend para mostrar advertencias tempranas y
                       reconstruir la línea de tiempo de cada tarea
supabase/migrations/  Esquema de Postgres + políticas RLS + funciones de servidor
supabase/functions/   La única Edge Function del proyecto (crear colaboradores)
demo/                 Entorno de prueba sin Supabase (Postgres en el navegador) — npm run build:demo
supabase/test/        Pruebas SQL de punta a punta (RLS + funciones) — npm run test:sql
frontend/             App web (login, colaboradores, Auditoría, Interventoría)
```

## Por qué la lógica de negocio también vive en `domain/`

La máquina de estados de una tarea (`domain/asignacion.js`), el upsert del
export de Sytex (`domain/sytexImport.js`) y las reglas de Interventoría
(`domain/interventoria.js`) están escritas dos veces, a propósito:

- En `domain/*.js`, como funciones puras de JavaScript sin ninguna
  dependencia — así se pueden probar de verdad con el test runner nativo
  de Node (`domain/test`, 50 pruebas), y el frontend las reutiliza para
  decidir qué mostrar (tiempos, advertencias) sin tener que preguntarle a
  la base de datos.
- En `supabase/migrations/0002_funciones.sql`, como funciones de Postgres
  — esta es la copia que de verdad se aplica y protege los datos. Postgres
  no puede ejecutar JavaScript, así que es una traducción fiel, no una
  importación del mismo archivo. **Si alguna vez cambian las reglas de
  negocio, hay que actualizar ambos lugares** (está comentado en el propio
  SQL).

(`scripts/sync-domain.mjs`, vía `npm run sync:domain`, copia `domain/`
dentro de `frontend/public/js/` antes de publicar, porque Netlify solo
sirve archivos dentro de la carpeta publicada.)

## Estado del proyecto

Ver `docs/ROADMAP.md`. Construido: **Auditoría** por paquetes
(importación de Sytex con validación por tarea, bandeja por bloque,
reparto entre auditores, reasignación por formulario, cierre validado por
correo de Sytex + RE, revisión de auditoría, "no auditable", alertas, tiempo
por plantilla con tiempo real medido, rol de apoyo), un panel de **Configuración**
(tiempos por plantilla, horarios por país con zona horaria, pausa activa,
Telegram) e **Interventoría** (proyectos con sus 13 etapas, responsables,
exclusión analista/revisor, entregables, vista "Mis etapas", métricas por
etapa/fase/proyecto).

## Entorno de prueba (sin Supabase)

```bash
npm install && npm run build:demo && npx serve dist/demo
```

Abre el tablero completo con datos de ejemplo y un Postgres real dentro del
navegador, para revisar la interfaz y las reglas antes de publicar. Ver
`demo/README.md`.

## Pruebas

```bash
npm test          # lógica de negocio pura (domain/)
npm run test:sql  # RLS + funciones de Postgres contra un Postgres local (opcional)
```

## Cómo desplegar

Ver `docs/DEPLOYMENT.md` — se hace desde un navegador, sin instalar nada,
con una cuenta gratuita de Supabase y una de Netlify.
