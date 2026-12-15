# Modelo de datos — Postgres (Supabase)

Convenciones: todas las fechas son `timestamptz` de Postgres (Supabase las
devuelve como texto ISO 8601 al leerlas desde el navegador). `id` en
`colaboradores` es el mismo `uuid` que Supabase Auth le asigna al usuario
al crear la cuenta — así las políticas RLS y las funciones de servidor
pueden comparar directo contra `auth.uid()`, sin una búsqueda aparte.

El esquema completo, con comentarios, está en
`supabase/migrations/0001_init.sql` (tablas + RLS) y
`supabase/migrations/0002_funciones.sql` (funciones de servidor + el
trigger de cierre automático). Este documento es la guía de lectura; el
SQL es la fuente de verdad.

---

## 1. `colaboradores`

Ficha única del equipo. Una misma persona puede participar en Auditoría
y/o en Interventoría (como Analista o como Auditor-revisor) — el rol no es
un atributo fijo de la persona, sino del papel que cumple en cada
asignación puntual. Lo que sí es fijo aquí son los **permisos**.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | uuid, PK | = el mismo id de `auth.users` (Supabase Auth) |
| `nombre` | text | |
| `correo` | text | debe coincidir con el correo de la cuenta de Auth |
| `pais` | text | `"Colombia"` \| `"Argentina"` \| ... (abierto, no enum cerrado) |
| `ciudad_provincia` | text | |
| `activo` | boolean | un colaborador inactivo no puede recibir nuevas asignaciones |
| `permiso_coordinador_auditoria` | boolean | puede asignar/reasignar/pausar/descartar formularios, ver métricas de todos |
| `permiso_auditor` | boolean | puede recibir tareas de Auditoría |
| `permiso_interventoria` | boolean | participa en el pool de Analista/Auditor de Interventoría |
| `permiso_coordinador_interventoria` | boolean | crea proyectos, asigna responsables de etapas, descarta/reabre etapas (desde 0003) |
| `familia_auditoria` | text\|null | En desuso: un auditor recibe formularios de los dos bloques. Se conserva por compatibilidad. |
| `creado_en`, `actualizado_en` | timestamptz | |

**Cómo se crea:** la Edge Function `colaboradores` (único lugar del
proyecto que llama a la API de administración de Supabase Auth) crea la
cuenta con `admin.inviteUserByEmail(correo)` — esto crea el usuario **y**
le manda un correo de invitación en un solo paso — y después inserta esta
fila con el mismo `id`. La persona entra al enlace del correo y el
frontend le muestra una pantalla para definir su propia contraseña (ver
`frontend/public/js/main.js`).

---

## 2. Auditoría

### 2.1 `formularios`

Histórico completo, alimentado por la importación (upsert) del export de
Sytex. El `codigo` (`FO-26-XXXXXXX`) **es** la clave primaria — esto es lo
que permite que la importación actualice en vez de borrar y repegar.

| Columna | Tipo | Notas |
|---|---|---|
| `codigo` | text, PK | |
| `plantilla` | text | tal cual columna "Plantilla" del export |
| `familia` | text | derivada: `"Instalaciones"` si `plantilla` contiene esa palabra, `"Mantenimientos"` si contiene esa otra. Ver `domain/sytexImport.js` |
| `proyecto` | text | |
| `tarea` | text | columna "Tarea" (ticket) del export |
| `estado_sytex` | text | `"Enviado"` \| `"Aprobado"` \| `"Cancelado"` |
| `enviado_el` / `aprobado_el` / `cancelado_el` | timestamptz\|null | |
| `revisado_por` / `aprobado_por` | text\|null | informativo únicamente — **no** es la fuente de verdad de quién auditó (puede ser cualquiera con permiso en Sytex); la fuente de verdad es la tarea viva que lo contiene (ver §2.3) |
| `actualizado_en` | timestamptz | |

**Regla de importación (upsert):** el navegador parsea el archivo
(`xlsxCliente.js` o `domain/sytexImport.js#parsearCSV`), decide con
`planearUpsert` (pura, probada) qué filas son nuevas, cuáles cambiaron y
cuáles no, y manda solo las que sí hay que escribir a la función de
Postgres `importar_sytex_lote`, que hace el `insert ... on conflict
(codigo) do update` de forma atómica y dentro de una transacción. Nunca se
borra ni se recrea una fila, así el historial de asignación sobrevive
aunque el formulario pase de `Enviado` a `Aprobado`/`Cancelado` entre una
importación y la siguiente.

### 2.2 `importaciones`

Bitácora de cada carga (quién, cuándo, cuántas filas nuevas vs.
actualizadas) — la escribe la propia función `importar_sytex_lote`, dentro
de la misma transacción que el upsert, así que siempre queda en el estado
correcto (nunca "la importación sí ocurrió pero la bitácora no se guardó").

| Columna | Tipo |
|---|---|
| `ejecutado_por` | uuid (FK a `colaboradores`) |
| `creado_en` | timestamptz |
| `total_filas`, `nuevos`, `actualizados`, `sin_cambios` | int |

### 2.3 Modelo por paquetes (0004_auditoria_paquetes.sql)

El modelo de tareas de auditoría de 0001/0002 se reemplazó. Ahora:

- **`plantillas`** — las plantillas de Sytex que maneja el equipo:
  `tipo` (`principal` | `correccion` | `re`), `bloque` (Instalaciones /
  Mantenimientos), `plantilla_correccion` (la corrección que corresponde a
  cada principal; vacía = no lleva), `admite_re`, `sla_minutos` (tiempo de
  revisión, editable por el coordinador). Sembrada con la tabla
  Plantillas.xlsx del equipo; RE = "Ops - Registro - Comprobación eléctrica".
  La importación solo guarda filas de estas plantillas (las demás se omiten
  y se cuentan).
- **`paquetes`** — lo que se le asignó a un auditor de una vez (`tipo`
  `auditoria` o `revision`, `nota`, `creado_por`). Se cierra solo cuando no
  le quedan asignaciones vivas.
- **`asignaciones`** — una fila por formulario asignado. Estados vivos:
  `pendiente`, `no_auditable_solicitada`, `esperando_sytex`; cerrados:
  `completada`, `cerrada_por_otro`, `no_auditable`, `reasignada`,
  `devuelta`. Reasignar cierra la fila como `reasignada` (con
  `reasignada_a`) y crea una nueva con `asignado_en` = ahora: el tiempo de
  revisión vuelve a cero y lo anterior queda en el historial. Un formulario
  no puede estar vivo dos veces para el mismo tipo de trabajo (índice único).
- **`formulario_cambios`** — cada cambio de estado detectado al importar.
- **`alertas`** — para el coordinador: `estructura_tarea`,
  `cerrado_por_otro`, `eliminar_correccion`, `generar_correccion`,
  `no_auditable`.

**Reglas que aplica el servidor al importar:**

1. **Estructura de la tarea:** un principal, a lo sumo la corrección que le
   corresponde y a lo sumo un RE (solo si la plantilla lo admite). Si no,
   alerta "revisar y escalar"; se cierra sola si se corrige en Sytex.
2. **Cierre de una auditoría:** el formulario está Aprobado/Cancelado, el
   correo de quien lo cerró (`Revisado por`, o `Aprobado por`) es el del
   auditor asignado (`colaboradores.correo_sytex`, o su correo si está
   vacío) y el RE de la tarea, si existe, ya no está en Enviado. Si lo cerró
   otra persona: `cerrada_por_otro` + alerta (no se le cuenta a nadie).
3. **Cambio de resultado** de un principal con corrección: Cancelado →
   Aprobado = alerta "eliminar corrección"; Aprobado → Cancelado = alerta
   "generar corrección". (Validar que la corrección exista de verdad queda
   pendiente: las correcciones quedan en estado "Abierto" y no vienen en el
   export de Enviado/Aprobado/Cancelado.)
4. **Revisión de auditoría:** se asigna sobre formularios ya cerrados. El
   auditor responde `mantiene` (se cierra) o `cambia` (espera a que el
   siguiente import muestre el nuevo resultado en Sytex).
5. **No auditable:** el auditor lo marca con motivo; el coordinador confirma
   (sale de la meta) o responde con la solución (vuelve a pendiente).

**Funciones:** `importar_sytex_lote`, `asignar_formularios` (varios
paquetes en una operación: reparto entre auditores), `reasignar_asignaciones`,
`devolver_asignaciones`, `marcar_no_auditable`, `resolver_no_auditable`,
`iniciar_revision`, `responder_revision`, `resolver_alerta`,
`actualizar_sla_plantilla`, y dos lecturas agregadas para coordinador y apoyo:
`codigos_asignados` y `carga_auditores`.

**Fechas:** las del export de Sytex vienen sin zona horaria; se interpretan
como hora de Colombia (`domain/sytexImport.js#parsearFechaSytex`).

---

### 2.4 Configuración (0005_configuracion.sql, 0006_reparto.sql)

- **`ajustes`** — una sola fila: `pausa_activa_min` (5–60, se usa en la
  parte 2), `cola_objetivo_min` (10–480, para «Sugerir reparto»),
  `telegram_grupo_id`, `telegram_temas` (nombre del tema → ID).
- **`horarios_pais`** — `pais` (se compara sin mayúsculas ni espacios con
  `colaboradores.pais`), `zona_horaria` (IANA), `dias` (`{"1": {"inicio",
  "fin"} | null, … "7"}`, 1 = lunes, horas en la zona del país),
  `almuerzo_inicio/fin`. Sembrados Colombia y Argentina.
- **`telegram_chats`** — chat personal por colaborador; lo ve el
  coordinador y cada quien el suyo.

Funciones: `guardar_ajustes`, `guardar_horario_pais` (solo el coordinador
cuyo país es ese; puede crear el de su país si no existe),
`guardar_telegram_chat` (vacío = quitar). `carga_auditores` (0006) devuelve
además lo pendiente por bloque, para saber en qué bloque trabaja cada auditor.

**Reparto entre varios y sugerencia** (`domain/reparto.js`, en el navegador;
el servidor solo recibe el reparto final por `asignar_formularios`):
criterios «Nivelar carga» (por defecto), «Igual tiempo» e «Igual cantidad»,
con cantidades fijadas a mano. «Sugerir reparto» llena la cola de cada
auditor disponible (activo, en su horario, no en almuerzo, libre o en el mismo
bloque) hasta la cola objetivo o lo que le quede de jornada. Nada se asigna sin
que el coordinador confirme. **Ningún token** se guarda en
estas tablas (el navegador puede leerlas): el del bot de Telegram y el de la
API de Sytex van como secretos de las Edge Functions.

---

### 2.5 Solicitudes a la coordinación (0007_novedades.sql)

- **`novedades`** — lo que reporta un colaborador: `tipo` (`ayuda`,
  `bloqueo`, `ausencia`), `codigo` opcional, `detalle`, `regreso_estimado`
  (ausencias), `estado` (`abierta` → `en_atencion` → `cerrada`) y
  `ultima_actualizacion` (última noticia del colaborador).
- **`novedad_mensajes`** — la conversación de cada solicitud.

Las ve quien la creó y los coordinadores de Auditoría. Desde 0010, las
solicitudes de **ayuda** las ven y responden también todos los colaboradores
activos ("ayuda entre todos"): la primera respuesta de otra persona reanuda el
reloj del formulario. Novedades de formulario, bloqueos y ausencias siguen
siendo solo con la coordinación.
Funciones: `crear_novedad`, `comentar_novedad` (si escribe el colaborador
cuenta como actualización; si escribe la coordinación pasa a "en atención"),
`atender_novedad`, `cerrar_novedad`. Reglas de la política de novedades
(`domain/novedades.js`): un bloqueo abierto se actualiza cada 30 minutos; si
lleva más de 30 minutos, se propone reasignar sus pendientes. Un auditor con
un bloqueo o una ausencia abierta no se cuenta como disponible al repartir.

---

### 2.6 Pausas y novedades de formulario (0008_pausas.sql)

- **`novedades`** suma el tipo `novedad` (hallazgo en un formulario) con
  `categoria` (`proceso_constructivo` | `sst`) y `subcategoria`; ayuda y
  novedad llevan además `enlace` (0009) a la tarea o formulario en Sytex.
- **`pausas`** — `tipo` `activa` (la toma el auditor; una en la jornada AM y
  otra en la PM, en la hora de su país), `falla` (la activa y la termina la
  coordinación) o `ayuda` (se abre al pedir ayuda sobre un formulario y se
  cierra cuando la coordinación responde o se cierra la solicitud).
- Reglas de la pausa activa: si un formulario del auditor se cierra en Sytex
  durante la pausa, la pausa termina en (cierre − tiempo de su plantilla) y
  se cierra sola (disparador sobre `asignaciones`); si dura menos de 10 min no
  cuenta y puede tomar otra en esa jornada.
- Efecto en los tiempos (`domain/pausas.js#atrasoNeto`): las pausas activas
  que cuentan y las de falla detienen el reloj de todos sus formularios; la de
  ayuda, solo el del formulario consultado. Una pausa por falla saca al
  auditor del reparto. La capacidad del día descuenta las pausas activas que
  le faltan.

Funciones: `iniciar_pausa_activa`, `iniciar_pausa_falla`, `finalizar_pausa`;
`crear_novedad` acepta `p_categoria` y `p_subcategoria`. Las pausas las ve
la persona, la coordinación y el apoyo.

---

## 3. Interventoría

Esquema en `0001_init.sql`; lógica de servidor, permisos y columnas
adicionales (`motivo_pausa`, `finalizado_en`, `motivo_pausa_actual`,
`eventos_etapa.detalle`) en `0003_interventoria.sql`.

### 3.1 `proyectos`

| Columna | Tipo | Notas |
|---|---|---|
| `id` | uuid, PK | |
| `nombre` | text | |
| `zona_frente` | text | |
| `estado_general` | text | `"en_curso"` \| `"pausado"` \| `"finalizado"` |
| `etapa_actual_indice` | int | 0–12, qué etapa está activa ahora |
| `creado_por`, `creado_en` | | |

### 3.2 `etapas` (13 filas fijas por proyecto, índice 0 a 12)

| Índice | Nombre | Rol | Múltiples responsables | Revisa índices |
|---|---|---|---|---|
| 0 | Trazado de cartografía | analista | sí | — |
| 1 | Revisión de Inventario | analista | sí | — |
| 2 | Análisis de Inventario y Viabilidad | analista | no | — |
| 3 | Revisión de Análisis de Inventario | **auditor** | no | [2] |
| 4 | Trazado de Líneas Eléctricas | analista | sí | — |
| 5 | Despliegue de NAP y CE | analista | sí | — |
| 6 | Despliegue de Distribución y Troncal | analista | sí | — |
| 7 | Revisión de despliegue (NAP/CE/Distribución/Troncal) | **auditor** | no | [5, 6] |
| 8 | Alistamiento de Cartera e Inv. de Vanos | analista | no | — |
| 9 | Inventario de Plano | analista | no | — |
| 10 | Exportación QGIS a AutoCAD | analista | no | — |
| 11 | Verificación Final | **auditor** | no | [8, 9, 10] |
| 12 | Copia de información de capas (Geopackage) | analista | no | — |

(La etapa "Actualización de zonas_permisos" del documento original se
trata como parte del cierre de la etapa 12, no como etapa aparte — a
confirmar con el usuario en la Fase 2.)

| Columna | Tipo | Notas |
|---|---|---|
| `proyecto_id`, `indice` | PK compuesta | |
| `nombre`, `fase`, `rol` | text | fijos, copiados de la tabla de arriba al crear el proyecto |
| `permite_multiples_responsables` | boolean | |
| `estado` | text | `"pendiente"` \| `"en_curso"` \| `"pausada"` \| `"finalizada"` \| `"descartada"` |
| `fecha_inicio`, `fecha_fin` | timestamptz\|null | |
| `ubicacion_entregable` | text\|null | ruta o enlace — disponible en **cualquier** etapa, no solo en la de exportación |
| `comentarios` | text\|null | |
| `etapas_revisadas_indices` | int[]\|null | solo si `rol = "auditor"`: qué etapa(s) está revisando |

### 3.3 `etapa_responsables`

Join table: qué colaborador(es) están asignados a cada etapa (varias filas
si `permite_multiples_responsables`).

### 3.4 `eventos_etapa`

Misma idea que `eventos_tarea_auditoria`, para la bitácora de Interventoría.
Tipos: `responsables`, `iniciada`, `pausada`, `reanudada`, `entregable`,
`finalizada`, `descartada`, `reabierta`. `detalle` (jsonb) guarda, según el
tipo, la lista de responsables antes/después o la ubicación del entregable.

**Reglas de negocio** — aplicadas en el servidor por las funciones de
`supabase/migrations/0003_interventoria.sql`, y repetidas en
`domain/interventoria.js` (con pruebas) para que la interfaz avise antes:

1. **Secuencial estricta**: la etapa `N` solo puede iniciar si la `N-1`
   está cerrada (`finalizada`, o `descartada` = "no aplica" en este
   proyecto). Para iniciar hace falta al menos un responsable, y el
   proyecto no puede estar pausado.
2. **Un solo responsable** en las etapas que no permiten varios.
3. **Exclusión analista/revisor, en los dos sentidos**: nadie puede revisar
   una etapa en la que trabajó, y nadie puede trabajar en una etapa que ya
   revisa (p. ej. quien está en la 7 no puede entrar a la 5 o la 6).
4. **Entregable**: para finalizar una etapa de analista hay que indicar la
   ubicación del entregable (enlace, carpeta o ruta). En las de revisión
   es opcional. Se puede registrar antes de finalizar.
5. **Reabrir** (coordinador): solo si la etapa siguiente sigue pendiente,
   para no romper la secuencia. El tiempo sigue sumando.
6. El proyecto pasa solo a `finalizado` cuando las 13 etapas quedan
   cerradas; `etapa_actual_indice` = primera etapa no cerrada.

**Funciones de servidor** (todas `security definer`, llamadas con
`supabase.rpc`): `crear_proyecto`, `actualizar_proyecto`,
`cambiar_estado_proyecto`, `asignar_responsables_etapa`, `iniciar_etapa`,
`pausar_etapa`, `reanudar_etapa`, `registrar_entregable_etapa`,
`finalizar_etapa`, `descartar_etapa`, `reabrir_etapa`.

| Acción | Coordinador Interventoría | Responsable de la etapa |
|---|---|---|
| Crear/editar/pausar proyecto | sí | no |
| Asignar responsables | sí | no |
| Iniciar, pausar, reanudar, registrar entregable, finalizar | sí | sí (solo su etapa) |
| Marcar "no aplica" / reabrir etapa | sí | no |

**Métricas** (`domain/interventoria.js#metricasInterventoria`, a partir de
`eventos_etapa`): horas trabajadas (sin pausas) por etapa — promedio de las
etapas ya finalizadas —, por fase — promedio entre proyectos que cerraron
la fase completa — y por proyecto.

`plantilla_etapas` guarda la tabla de las 13 etapas en la base de datos
(misma que `PLANTILLA_ETAPAS` en `domain/interventoria.js`); `crear_proyecto`
la copia a `etapas`.

---

## 4. Modelo de permisos (resumen)

| Acción | Coordinador Auditoría | Apoyo de asignaciones | Auditor |
|---|---|---|---|
| CRUD `colaboradores` | sí (vía Edge Function) | no | no |
| Importar Sytex, alertas, Configuración (tiempos, pausas, Telegram) | sí | no | no |
| Horario de un país | solo el de su país | no | no |
| Ver la bandeja y asignar (incluida revisión de auditoría) | sí | sí | no |
| Reasignar / devolver | todo | solo lo de sus paquetes | no |
| Ver seguimiento | todo | solo sus paquetes | solo lo suyo |
| Marcar "no auditable", responder revisiones | — | — | solo lo suyo |
| Crear `proyectos`, asignar etapas | si además es coordinador de Interventoría | — | — |

El detalle real está en `supabase/migrations/0001_init.sql` (políticas
RLS — qué puede **leer** cada rol) y `0003_interventoria.sql` / `0004_auditoria_paquetes.sql`
(funciones de servidor — qué puede **escribir** cada rol, con la validación
real). Gestionar colaboradores lo puede hacer cualquier coordinador (de
Auditoría o de Interventoría). A
diferencia de una app que depende solo de reglas declarativas, aquí:

- Las políticas RLS para `insert`/`update`/`delete` del rol autenticado
  son `false` en todas las tablas sensibles — ningún cliente puede
  escribir directo, pase lo que pase en el navegador.
- Toda escritura pasa por una función (`security definer`, dueña de la
  base de datos) que valida el permiso explícitamente con `auth.uid()`
  antes de tocar nada, y lo hace dentro de una transacción.

## Prioridad al asignar y alertas por lote (0011)

- `ajustes.prioridad_proyectos` (text, por defecto `Sitoc`): textos separados
  por coma. Si el Proyecto de un formulario contiene alguno (sin distinguir
  mayúsculas), sale primero en Asignar, en «Tomar los N primeros» y en
  «Sugerir reparto»; después va lo más antiguo (`domain/reparto.js`,
  `ordenarParaAsignar`). Se cambia con `guardar_prioridad_reparto(texto)`.
- `resolver_alertas(ids uuid[], nota text) → int`: marca varias alertas como
  resueltas con la misma nota (máx. 2000 por llamada). Las de `no_auditable`
  se saltan: se confirman o se responden una por una.

## Correcciones como auditorías (0012)

- Los formularios de plantillas tipo `correccion` en Enviado se asignan como
  cualquier auditoría (`asignar_formularios` acepta principales y correcciones),
  en su propia bandeja de Asignar. Por defecto se sugieren a quien auditó el
  principal de la misma tarea (última asignación de auditoría o, si se auditó
  fuera del tablero, la persona cuyo correo de Sytex cerró el principal).
- Tienen tiempo estándar propio (al migrar: el menor de sus principales) y se
  cambia en Configuración → Tiempos por plantilla.
- Se validan igual que el principal (cerradas por el auditor asignado), sin
  esperar el RE de la tarea.

## Límites del plan gratuito de Supabase

- **Proyecto se "pausa" tras 1 semana sin actividad** — se reactiva solo
  (con un clic en el dashboard, o con la primera visita de alguien a la
  app, que puede tardar unos segundos en "despertar"). No debería ser un
  problema con uso diario del equipo.
- **Base de datos:** 500 MB — de sobra para el volumen de este proyecto
  (formularios + tareas + eventos de Auditoría, aunque se acumulen años).
- **Edge Functions:** 500 000 invocaciones/mes gratis — muy por encima de
  lo que una sola función (`colaboradores`, usada solo al dar de alta a
  alguien) va a consumir.
- **Wall-clock / CPU por función:** 150 s / 2 s — de sobra para crear un
  usuario o para las funciones de Postgres (que no tienen ese límite, al
  no ser Edge Functions).

## Corrección pendiente de confirmar y «Revisado por» (0013)

- Quien auditó es siempre quien figura en «Revisado por»; «Aprobado por» ya no se usa de respaldo.
- En cada importación, `_revisar_tarea` aplica la regla completa: principal Cancelado sin su corrección →
  alerta `generar_correccion` (Sytex la crea; hay que confirmar que quedó creada), que se cierra sola cuando
  la corrección llega; principal Aprobado con corrección → `eliminar_correccion`. Una alerta cerrada a mano
  no se reabre hasta que el principal cambie de resultado.

## Tipos de novedad editables (0014)

- `categorias_novedad(categoria, categoria_texto, subcategoria, descripcion, activo, orden)`: la lista que
  ve el auditor al reportar una novedad. Se edita con `guardar_categoria_novedad` (solo coordinación); un tipo
  que ya no aplica se desactiva, no se borra.
- `crear_novedad` valida contra esa lista y exige el código del formulario también al pedir ayuda.

## Reloj de los formularios (0015 + domain/pausas.js)

El tiempo de un formulario corre desde su asignación y se detiene con:
pausas registradas (activa, por falla, espera de ayuda de ese formulario), fuera del horario del país
(noches, días sin trabajo), el almuerzo, una ausencia avisada (desde el aviso hasta que se cierra o hasta
la hora de regreso que dio) y mientras el auditor atiende una revisión (de `iniciado_en` a
`respondido_en`, columna nueva de 0015). Lo calcula el navegador (`tramosSinReloj`, `atrasoNeto`), que
además devuelve los minutos por motivo.

## Presencia en línea (0016 + js/presencia.js)

- "Conectado ahora" viaja por Supabase Realtime Presence (canal `presencia-equipo`, clave = uid) y no se
  guarda. Cada navegador publica `{uid, nombre, visible}`; con la pestaña oculta se ve "en segundo plano".
- Respaldo: `colaboradores.ultima_actividad`, que el tablero marca con `marcar_actividad()` cada 2 min
  mientras está visible (como mucho una escritura por minuto). Sirve para "visto hace 2 h".
- Se muestra a cualquier hora, dentro o fuera del horario. "Sugerir reparto" solo incluye a quien está
  conectado; a mano se puede asignar a cualquiera.

## Vista gráfica del rendimiento

- Coordinación: Auditoría → **Rendimiento** (`vistas/auditoria/rendimiento.js`): totales del equipo, validadas y
  ritmo por auditor (barras con la línea del estándar 100 %), validadas por día y la tabla de detalle. Con menos
  de `MUESTRA_MINIMA` (5) validadas el ritmo se pinta tenue.
- Auditor: su "Histórico y rendimiento" suma validadas por día y ritmo por plantilla.
- Gráficos hechos a mano en `js/graficos.js` (sin librerías), con los colores del tema.
- Si alguien cierra un formulario fuera de su horario o en el almuerzo, ese tramo cuenta como trabajo
  (`trabajoFueraDeHorario`); la noche o el almuerzo anteriores siguen sin contar.

## Fotos de ayudas y novedades (0017 + js/fotos.js)

- Bucket privado `evidencias` de Supabase Storage (400 KB por archivo, JPEG/PNG/WebP), rutas
  `<id de la novedad>/<archivo>`. Lo crea la migración (bloque que solo corre donde existe el esquema `storage`).
- `novedad_fotos(novedad_id, ruta, bytes, subida_por, creada_en, borrada_en)`: el registro de cada foto.
  `registrar_foto` (autor o coordinación, solicitud abierta, máx. 6 fotos).
- Son temporales: `fotos_por_borrar()` devuelve las de solicitudes cerradas o con más de 30 días; el tablero
  las borra de Storage (al cerrar una solicitud y al entrar un coordinador) y llama `marcar_fotos_borradas`.
  La solicitud, su conversación y la fila de cada foto (con `borrada_en`) se conservan.
- El tablero achica las fotos de más de ~380 KB (JPEG, lado máximo 1600 px) antes de subirlas; se pueden pegar
  capturas con Ctrl+V o arrastrarlas.
