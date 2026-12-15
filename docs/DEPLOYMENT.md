# Guía de despliegue

Esto se hace una sola vez (la primera vez), desde cualquier navegador — no
hace falta instalar nada en tu computador. Toma entre 20 y 30 minutos.
Necesitas dos cuentas gratuitas, ninguna pide tarjeta de pago:

- [Supabase](https://supabase.com) — base de datos, autenticación y la
  función de servidor.
- [Netlify](https://netlify.com) — donde vive la página del tablero.

> **Antes de publicar:** puedes revisar todo en el entorno de prueba, sin
> crear cuentas: `npm run build:demo` y abre `dist/demo` con un servidor
> estático (ver `demo/README.md`).

## 1. Crear el proyecto en Supabase

1. Entra a [supabase.com](https://supabase.com) → crea una cuenta (puedes
   usar tu correo de Google) → "New project".
2. Ponle un nombre (ej. `tablero-ingenieria`), una contraseña para la base
   de datos (guárdala en un lugar seguro — no la vuelves a necesitar para
   usar la app, solo si algún día necesitas conectarte directo a Postgres),
   y elige la región más cercana (p. ej. `South America (São Paulo)`).
   **No te va a pedir tarjeta.**
3. Espera 1-2 minutos a que termine de aprovisionarse el proyecto.
4. En el menú lateral, ve a **Project Settings → Data API**, y copia:
   - **Project URL** (algo como `https://xxxxx.supabase.co`)
   - La llave **`anon` `public`** (una cadena larga)

   Guarda estos dos valores — los necesitas en el paso 3.

## 2. Crear el esquema de la base de datos

1. En el menú lateral, ve a **SQL Editor** → "New query".
2. Abre el archivo `supabase/migrations/0001_init.sql` de este proyecto,
   copia **todo** su contenido, pégalo en el editor, y dale **Run**.
   Debería terminar sin errores (verás "Success. No rows returned").
3. Abre una nueva consulta, repite el mismo paso con
   `supabase/migrations/0002_funciones.sql`, luego
   `supabase/migrations/0003_interventoria.sql`,
   `supabase/migrations/0004_auditoria_paquetes.sql`,
   `supabase/migrations/0005_configuracion.sql`,
   `supabase/migrations/0006_reparto.sql`,
   `supabase/migrations/0007_novedades.sql`,
   `supabase/migrations/0008_pausas.sql`,
   `supabase/migrations/0009_enlace_solicitudes.sql`,
   `supabase/migrations/0010_ayuda_entre_todos.sql`,
   `supabase/migrations/0011_prioridad_y_alertas.sql`,
   `supabase/migrations/0012_correcciones.sql`,
   `supabase/migrations/0013_correcciones_y_revisor.sql`,
   `supabase/migrations/0014_catalogo_novedades.sql`,
   `supabase/migrations/0015_reloj_revisiones.sql`,
   `supabase/migrations/0016_presencia.sql` y por último
   `supabase/migrations/0017_fotos_novedades.sql` (en ese orden — cada
   archivo depende de lo que creó el anterior).

**¿Ya tenías aplicadas algunas?** Corre solo las que faltan, en orden. 0003
a 0017 se pueden correr más de una vez sin problema. 0004 reemplaza el
modelo de auditoría anterior: si sus tablas tenían datos, no los borra (las
renombra con sufijo `_obsoleta`).

Eso crea todas las tablas, los permisos (RLS) y las funciones de servidor
de una sola vez. No hay que tocar nada más en la base de datos.

## 3. Configurar el frontend con los datos de tu proyecto

Edita `frontend/public/js/supabaseConfig.js` con los dos valores que
copiaste en el paso 1:

```js
export const supabaseConfig = {
  url: "https://xxxxx.supabase.co",
  anonKey: "tu-llave-anon-aquí",
};
```

(No es un secreto — es público en cualquier app web de Supabase. Lo que
protege los datos son las políticas RLS que ya quedaron creadas, no este
archivo.)

La copia de `domain/` que usa el frontend (`frontend/public/js/domain/`)
ya viene incluida y sincronizada. Solo si cambias algo en `domain/*.js`
tienes que volver a copiarla con `npm run sync:domain` (necesita Node.js);
`npm test` avisa si quedó desactualizada.

## 4. Publicar el frontend en Netlify

1. Entra a [netlify.com](https://netlify.com) → crea una cuenta gratuita.
2. En el panel, busca la opción de **arrastrar una carpeta** ("Deploys" →
   hay una zona que dice algo como "Drag and drop your site output folder
   here").
3. Arrastra la carpeta **`frontend/public`** completa (la que ya tiene tu
   `supabaseConfig.js` editado).
4. En unos segundos Netlify te da una URL (algo como
   `https://nombre-al-azar.netlify.app`). Esa es la dirección del
   tablero — puedes cambiarle el nombre o conectarle un dominio propio
   desde "Site settings" más adelante.

Cada vez que cambies algo en `frontend/public/`, vuelve a arrastrar la
carpeta a la misma página de "Deploys" para publicar la actualización.

## 5. Conectar la URL de Netlify con Supabase (para los correos de invitación)

Esto es importante: sin este paso, el enlace de los correos de invitación
a nuevos colaboradores apuntará a un sitio de ejemplo de Supabase en vez
de a tu tablero.

1. En Supabase, ve a **Authentication → URL Configuration**.
2. En **Site URL**, pon la URL que te dio Netlify en el paso 4 (ej.
   `https://nombre-al-azar.netlify.app`).
3. Guarda.

## 6. Crear la Edge Function (crear colaboradores)

1. En Supabase, ve a **Edge Functions → Deploy a new function**.
2. Ponle el nombre exacto **`colaboradores`** (el frontend la llama por
   ese nombre).
3. Abre `supabase/functions/colaboradores/index.ts` de este proyecto,
   copia todo su contenido, y pégalo reemplazando el código de ejemplo que
   trae el editor.
4. Dale a **Deploy**. No hace falta configurar ninguna variable de
   entorno — `SUPABASE_URL`, la llave `anon` y la llave `service_role` ya
   están disponibles automáticamente dentro de toda función de este
   proyecto.

## 7. Crear el primer coordinador (arranque manual, una sola vez)

Crear un colaborador normalmente lo hace otro coordinador desde la
pestaña "Colaboradores" de la app — pero el primero no existe todavía, así
que se crea a mano, directo en Supabase:

1. Supabase → **Authentication → Users → Add user → Create new user**.
   Pon tu correo, una contraseña provisional, y marca **"Auto Confirm
   User"** (así no tienes que confirmar el correo).
2. Copia el **UID** que le asignó (columna en la tabla de usuarios).
3. Supabase → **Table Editor → colaboradores → Insert → Insert row**, y
   llena:
   - `id` → pega el UID del paso 2
   - `nombre`, `correo` (el mismo del paso 1), `pais`, `ciudad_provincia`
   - `activo` → `true`
   - `permiso_coordinador_auditoria` → `true`
   - `permiso_auditor` → `true` si tú mismo también vas a auditar, si no `false`
   - `permiso_interventoria` → `true` solo si también vas a trabajar etapas
   - `permiso_coordinador_interventoria` → `true` si vas a coordinar
     Interventoría (crear proyectos y asignar etapas)
   - `familia_auditoria` → déjalo vacío si `permiso_auditor` es `false`
4. Entra a la URL de tu tablero (la de Netlify), inicia sesión con ese
   correo/contraseña, y desde "Colaboradores" ya puedes crear a todo el
   resto del equipo normalmente — cada uno recibirá un correo de
   invitación para definir su propia contraseña.

## 8. Antes de usarlo en serio: correr las pruebas y verificar con datos reales

```bash
npm test          # lógica de negocio (domain/), 50 pruebas
npm run test:sql  # opcional: RLS + funciones de Postgres de punta a punta, 18 pruebas
```

`npm run test:sql` necesita un Postgres local (cualquier instalación;
usa las variables `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`) y recrea una
base `tablero_test` desde cero con las migraciones del repo. Ya se
corrió completo, así que RLS, la anti-doble-asignación, el cierre
automático y todas las reglas de Interventoría están verificados contra
un Postgres real. Lo que no se puede probar fuera de Supabase es el
correo de invitación y Realtime: confírmalos con dos cuentas de prueba (una
coordinadora y una auditora o analista).

Y con datos reales:

1. Sube el **.xlsx** tal cual lo descargas de Sytex (no hace falta pasarlo
   a CSV) desde "Auditoría (coordinación)" → "Importar export de Sytex".
   El parseo ocurre en tu propio navegador; solo las filas que cambiaron
   viajan a Supabase.
2. Revisa el resumen que devuelve (nuevos / actualizados / sin cambios) —
   en una segunda importación del mismo archivo todo debe salir como
   "sin cambios".
3. Confirma en "Tiempos de respuesta por auditor" que las horas calculadas
   tienen sentido frente a un par de casos reales que ya conozcas.
4. Crea una tarea de prueba con un código que sepas que Sytex ya va a
   resolver pronto, y confirma que al re-importar y que ese código salga
   con resultado, la tarea pasa sola a "finalizada" — sin que nadie tenga
   que abrir ninguna pestaña para que ocurra (ver "Cierre automático en
   tiempo real" en `docs/DATA-MODEL.md`).

### Por qué .xlsx y no .csv

El archivo que ya descargas de Sytex es más pequeño como .xlsx que si lo
exportas a .csv (el CSV es texto plano sin comprimir — por eso te sale al
doble de tamaño). Además, al subir el .xlsx directamente, las celdas de
fecha se leen como el valor de fecha real de Excel en vez de un texto ya
formateado según el locale de quien exportó, así que hay un supuesto menos
que confirmar. La vista de importación detecta la extensión `.xlsx` y la
parsea en el navegador con SheetJS (`frontend/public/js/xlsxCliente.js`);
el .csv sigue aceptado como alternativa
(`domain/sytexImport.js:parsearCSV`) por si alguna vez hace falta.

## 9. Si ya tenías el tablero publicado (actualizar)

1. SQL Editor → corre las migraciones que te falten, en orden
   (`0003_interventoria.sql`, `0004_auditoria_paquetes.sql`,
   `0005_configuracion.sql`, `0006_reparto.sql`, `0007_novedades.sql`, `0008_pausas.sql`, `0009_enlace_solicitudes.sql`, `0010_ayuda_entre_todos.sql`, `0011_prioridad_y_alertas.sql`, `0012_correcciones.sql`, `0013_correcciones_y_revisor.sql`, `0014_catalogo_novedades.sql`, `0015_reloj_revisiones.sql`, `0016_presencia.sql`, `0017_fotos_novedades.sql`).
2. Edge Functions → `colaboradores` → reemplaza el código por el nuevo
   `supabase/functions/colaboradores/index.ts` → Deploy. (El nuevo trae la
   respuesta CORS que faltaba, editar permisos, el rol de apoyo y el
   correo de Sytex.)
3. Netlify → arrastra de nuevo la carpeta `frontend/public` (conserva tu
   `supabaseConfig.js` con la URL y la llave).

Los coordinadores de Auditoría que ya existían reciben automáticamente el
permiso de coordinador de Interventoría; quítalo desde "Colaboradores" si
no corresponde.

**Antes de la primera importación con 0004:** en "Colaboradores", revisa que
cada auditor tenga el correo con el que cierra en Sytex (si es distinto al de
su cuenta del tablero, ponlo en "Correo en Sytex"). Revisa también el país de
cada persona: define su horario y qué coordinador lo ajusta (Configuración →
Horarios por país). Colombia y Argentina vienen creados con L-J 07:00–16:30,
V 07:00–16:00 y almuerzo 12:00–13:00; cada coordinador ajusta el suyo. Una auditoría solo se
le cuenta si ese correo coincide con el "Revisado por" del export.

## 10. Qué sigue

Ver `docs/ROADMAP.md`.
