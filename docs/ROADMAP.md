# Roadmap

## Fase 1 — Fundación + Auditoría (entregado)
- [x] Modelo de datos completo (Auditoría + Interventoría), en Postgres
- [x] Lógica de dominio con pruebas (asignación, upsert Sytex, métricas)
- [x] Esquema + políticas RLS de Supabase (`supabase/migrations/0001_init.sql`)
- [x] Funciones de servidor para las operaciones sensibles — crear/pausar/
      reanudar/reasignar/descartar/finalizar tareas e importar Sytex como
      funciones de Postgres; crear colaboradores como la única Edge
      Function del proyecto (`supabase/migrations/0002_funciones.sql`,
      `supabase/functions/colaboradores`)
- [x] Cierre automático de tareas en tiempo real (trigger de Postgres,
      no depende de que alguien abra la app)
- [x] Anti-doble-asignación garantizada por la base de datos (índice único
      parcial), no solo sugerida por el cliente
- [x] Auth + gestión de Colaboradores (invitación por correo)
- [x] Módulo Auditoría — vista Coordinador (importar, asignar, reasignar,
      pausar, descartar, métricas)
- [x] Módulo Auditoría — vista Auditor (cola propia en tiempo real,
      pausar/reanudar, marcar finalizada)

## Correcciones a la Fase 1 (diciembre 2026)
- [x] Edge Function `colaboradores`: respuesta CORS al preflight (sin esto,
      el navegador bloqueaba toda llamada desde Netlify)
- [x] Importación: el diff comparaba fechas ISO de Postgres contra ms, y
      marcaba TODO como "actualizado" en cada import; ahora "sin cambios"
      funciona. Códigos repetidos en el archivo y estados desconocidos ya
      no tumban el lote completo; una sola fila en `importaciones` por archivo
- [x] "Tiempo activo" de cada tarea salía en 0 (leía un campo inexistente)
- [x] Reasignar con selector de auditor (antes pedía pegar un uid)
- [x] Tiempos de respuesta con nombres (antes mostraba uids)
- [x] `onAuthStateChange` sin `await` dentro (podía colgar la app) y sin
      redibujar todo cada vez que se renueva el token
- [x] Todo texto de la base/Sytex se escapa antes de pintarse (HTML inyectado)
- [x] Editar permisos de colaboradores y reenviar invitación
- [x] Pruebas SQL de punta a punta contra Postgres real (`npm run test:sql`)

## Fase 2 — Interventoría (entregado)
- [x] Interfaz de Proyectos y Etapas (las 13 etapas, secuenciales)
- [x] Asignar varios analistas a una etapa (0, 1, 4, 5, 6)
- [x] Exclusión analista/revisor, en la interfaz y en el servidor (dos sentidos)
- [x] Registro de ubicación de entregables por etapa
- [x] Métricas de Interventoría (tiempo por etapa, por fase, por proyecto)
- [x] Escritura de Interventoría por funciones de Postgres propias (0003)
- [x] Vista "Mis etapas" para analistas/revisores (con Realtime)
- [x] Permiso nuevo: coordinador de Interventoría

### Pendiente de confirmar con el equipo
- [ ] ¿Qué pasa cuando un revisor rechaza? Hoy el coordinador puede
      "Reabrir" la etapa revisada solo si la siguiente no empezó. Si se
      necesita "devolver" trabajo después de iniciada la revisión, hay que
      definir la regla (¿se reabren las etapas revisadas y la revisión
      vuelve a pendiente?).
- [ ] "Actualización de zonas_permisos": hoy se trata como parte del
      cierre de la etapa 12.

## Auditoría v2 — Parte 1: núcleo (entregado, diciembre 2026)
- [x] Plantillas de Sytex con su corrección, si admiten RE y tiempo por plantilla
- [x] Importación: solo plantillas nuestras; validación de la estructura de cada tarea
- [x] Paquetes + asignación por formulario; reparto equitativo entre varios auditores
- [x] Reasignar (reinicia el tiempo, deja historial) y devolver a la bandeja por formulario
- [x] Cierre validado: correo de Sytex del auditor + RE cerrado; "cerrada por otro" = alerta
- [x] Alertas de corrección al cambiar el resultado (eliminar / generar)
- [x] Revisión de auditoría (mantiene / cambia + comentario)
- [x] "No auditable" con confirmación o respuesta del coordinador
- [x] Rol de apoyo de asignaciones; correo de Sytex por colaborador
- [x] Tiempo real por plantilla medido con el export (mediana entre cierres)
- [x] Fechas del export interpretadas en hora de Colombia (antes se corrían 5 h)

## Panel de configuración (entregado, diciembre 2026)
- [x] Pestaña "Configuración" para coordinadores: tiempos por plantilla (movidos desde Importar), horarios por país, pausa activa sugerida, Telegram
- [x] Horarios por país con zona horaria; cada coordinador edita el de su país; vista en cualquier zona (respeta horario de verano)
- [x] Telegram: grupo, temas y chats personales (sin token en el navegador)

## Reparto entre varios y sugerencia (entregado, diciembre 2026)
- [x] Panel de auditores con estado de jornada, bloque en curso y carga; atajos Disponibles / Todos / Ninguno
- [x] Criterios: Nivelar carga (por defecto), Igual tiempo, Igual cantidad; cantidades fijas a mano
- [x] «Sugerir reparto» hasta la cola objetivo (Configuración → Reparto), confirmado por el coordinador
- [ ] Parte 2: excluir también a los desconectados y en pausa

## Solicitudes a la coordinación (entregado, diciembre 2026)
- [x] El colaborador pide ayuda, reporta un bloqueo o falla y avisa una ausencia (también desde la fila de un formulario)
- [x] Conversación con la coordinación; atender y cerrar; aviso en tiempo real y contador en "Alertas y solicitudes"
- [x] Recordatorio de actualizar el bloqueo cada 30 min; propuesta de reasignar pasados 30 min
- [x] Un bloqueo o una ausencia abierta saca al auditor del reparto

## Pausas y novedades de formulario (entregado, diciembre 2026)
- [x] Pausa activa AM/PM con duración sugerida, aviso al pasarse, corrección por cierre en Sytex y regla de 10 min
- [x] Pausa por falla activada por la coordinación (saca al auditor del reparto)
- [x] "Solicitar ayuda" detiene el reloj del formulario hasta la respuesta
- [x] "Reportar novedad" de un formulario (proceso constructivo o SST, con subcategoría)
- [x] Tiempos netos en la cola del auditor y en Seguimiento; estado en vivo del equipo en Asignar
- [x] Ayuda entre todos: cualquier compañero ve y responde las solicitudes de ayuda; código pegado y enlace en ayuda y novedad

## Auditoría v2 — Parte 2: seguimiento (siguiente)
- [ ] El reloj normal se detiene durante una revisión de auditoría o un paso de interventoría
- [ ] Histórico de desempeño con ritmo neto (auditor y equipo)
- [ ] Presencia en línea / desconectado y registro de ingresos
- [ ] Desconexión: aviso al coordinador; > 30 min propone reasignar; al volver, reportar la novedad con el intervalo
- [ ] Novedades con recordatorio de actualización cada 30 min (política de novedades)

## Auditoría v2 — Parte 3: integraciones y métricas
- [ ] Bot de Telegram (avisos al asignar / terminar, ayuda y novedades a los temas del grupo "Auditoría")
- [ ] Usar los horarios: descontar almuerzo y fuera de jornada en los tiempos; disponibilidad del equipo en la hora de quien mira
- [ ] Sincronización con la API de Sytex (pendiente: token); validar correcciones en "Abierto"

### Pendiente de confirmar
- [ ] ¿En qué zona horaria exporta Sytex las fechas? (hoy se asume Colombia)
- [ ] Correcciones de mantenimiento: cómo obtenerlas (export aparte o API)

## Fase 3 — Ideas futuras (no confirmadas con el usuario todavía)
- [ ] Notificaciones (ej. formularios por vencer, auditor con pausa muy larga)
- [ ] Reporte exportable (PDF/Excel) de métricas
- [ ] Vista "Trazado de cartografía" como tarea compartida previa a Interventoría
