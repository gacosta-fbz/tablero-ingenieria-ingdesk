-- Funciones de servidor (RPC) para Auditoría — la validación real de las
-- reglas de negocio vive aquí, no en el navegador.
--
-- Cómo aplicar: pega este archivo en Supabase → SQL Editor → Run, DESPUÉS
-- de 0001_init.sql.
--
-- Por qué funciones de Postgres y no Edge Functions: todas estas
-- operaciones son puramente de base de datos (no llaman a ninguna API
-- externa), así que una función `security definer` alcanza y evita tener
-- que crear/desplegar una función aparte por cada acción. `auth.uid()`
-- funciona igual dentro de estas funciones que en una política RLS, porque
-- Supabase lo resuelve a partir del token de quien hace la llamada
-- (`supabase.rpc(...)` desde el navegador), no de quién es el dueño de la
-- función.
--
-- Estas funciones son la traducción a SQL de la máquina de estados que ya
-- está escrita (y probada con 42 pruebas) en `domain/asignacion.js`. Si
-- alguna vez cambian las reglas de negocio, hay que actualizar ambos
-- lugares: este archivo (lo que de verdad se aplica) y `domain/asignacion.js`
-- (lo que el frontend usa para mostrar advertencias tempranas y para
-- reconstruir la línea de tiempo de cada tarea).

-- ---------------------------------------------------------------------
-- Crear tarea de auditoría
-- ---------------------------------------------------------------------
create or replace function public.crear_tarea_auditoria(
  p_auditor_id uuid,
  p_familia text,
  p_codigos text[],
  p_fecha_asignacion date
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tarea_id uuid;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador de Auditoría puede crear tareas.' using errcode = '42501';
  end if;

  if p_familia not in ('Instalaciones', 'Mantenimientos') then
    raise exception 'Familia inválida: %', p_familia using errcode = '22023';
  end if;

  if p_codigos is null or array_length(p_codigos, 1) is null then
    raise exception 'Selecciona al menos un código.' using errcode = '22023';
  end if;

  if not exists (
    select 1 from colaboradores
    where id = p_auditor_id and activo and permiso_auditor
  ) then
    raise exception 'El auditor elegido no existe o no está activo.' using errcode = '22023';
  end if;

  insert into tareas_auditoria (auditor_id, familia, fecha_asignacion, estado, creada_por)
  values (p_auditor_id, p_familia, p_fecha_asignacion, 'activa', auth.uid())
  returning id into v_tarea_id;

  begin
    insert into tarea_auditoria_codigos (tarea_id, codigo, vivo)
    select v_tarea_id, codigo, true
    from unnest(p_codigos) as codigo;
  exception
    when unique_violation then
      raise exception 'Uno o más códigos ya están en otra tarea activa o pausada.' using errcode = '23505';
  end;

  insert into eventos_tarea_auditoria (tarea_id, tipo, actor_id, a_auditor_id)
  values (v_tarea_id, 'asignada', auth.uid(), p_auditor_id);

  return v_tarea_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Pausar
-- ---------------------------------------------------------------------
create or replace function public.pausar_tarea_auditoria(p_tarea_id uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tarea tareas_auditoria;
begin
  select * into v_tarea from tareas_auditoria where id = p_tarea_id for update;
  if not found then
    raise exception 'La tarea no existe.' using errcode = '22023';
  end if;
  if not (es_coordinador_auditoria() or (es_auditor() and v_tarea.auditor_id = auth.uid())) then
    raise exception 'No tienes permiso sobre esta tarea.' using errcode = '42501';
  end if;
  if v_tarea.estado != 'activa' then
    raise exception 'Solo se puede pausar una tarea activa.' using errcode = '22023';
  end if;
  if p_motivo is null or btrim(p_motivo) = '' then
    raise exception 'Indica el motivo de la pausa.' using errcode = '22023';
  end if;

  update tareas_auditoria
     set estado = 'pausada', motivo_pausa_actual = p_motivo, actualizado_en = now()
   where id = p_tarea_id;

  insert into eventos_tarea_auditoria (tarea_id, tipo, actor_id, motivo)
  values (p_tarea_id, 'pausada', auth.uid(), p_motivo);
end;
$$;

-- ---------------------------------------------------------------------
-- Reanudar
-- ---------------------------------------------------------------------
create or replace function public.reanudar_tarea_auditoria(p_tarea_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tarea tareas_auditoria;
begin
  select * into v_tarea from tareas_auditoria where id = p_tarea_id for update;
  if not found then
    raise exception 'La tarea no existe.' using errcode = '22023';
  end if;
  if not (es_coordinador_auditoria() or (es_auditor() and v_tarea.auditor_id = auth.uid())) then
    raise exception 'No tienes permiso sobre esta tarea.' using errcode = '42501';
  end if;
  if v_tarea.estado != 'pausada' then
    raise exception 'Solo se puede reanudar una tarea pausada.' using errcode = '22023';
  end if;

  update tareas_auditoria
     set estado = 'activa', motivo_pausa_actual = null, actualizado_en = now()
   where id = p_tarea_id;

  insert into eventos_tarea_auditoria (tarea_id, tipo, actor_id)
  values (p_tarea_id, 'reanudada', auth.uid());
end;
$$;

-- ---------------------------------------------------------------------
-- Reasignar (solo coordinador — cambia el auditor responsable)
-- ---------------------------------------------------------------------
create or replace function public.reasignar_tarea_auditoria(
  p_tarea_id uuid,
  p_nuevo_auditor_id uuid,
  p_motivo text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tarea tareas_auditoria;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador de Auditoría puede reasignar tareas.' using errcode = '42501';
  end if;

  select * into v_tarea from tareas_auditoria where id = p_tarea_id for update;
  if not found then
    raise exception 'La tarea no existe.' using errcode = '22023';
  end if;
  if v_tarea.estado not in ('activa', 'pausada') then
    raise exception 'Solo se puede reasignar una tarea activa o pausada.' using errcode = '22023';
  end if;
  if not exists (select 1 from colaboradores where id = p_nuevo_auditor_id and activo and permiso_auditor) then
    raise exception 'El nuevo auditor no existe o no está activo.' using errcode = '22023';
  end if;

  update tareas_auditoria
     set auditor_id = p_nuevo_auditor_id, actualizado_en = now()
   where id = p_tarea_id;

  insert into eventos_tarea_auditoria (tarea_id, tipo, actor_id, de_auditor_id, a_auditor_id, motivo)
  values (p_tarea_id, 'reasignada', auth.uid(), v_tarea.auditor_id, p_nuevo_auditor_id, p_motivo);
end;
$$;

-- ---------------------------------------------------------------------
-- Descartar (solo coordinador)
-- ---------------------------------------------------------------------
create or replace function public.descartar_tarea_auditoria(p_tarea_id uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tarea tareas_auditoria;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador de Auditoría puede descartar tareas.' using errcode = '42501';
  end if;

  select * into v_tarea from tareas_auditoria where id = p_tarea_id for update;
  if not found then
    raise exception 'La tarea no existe.' using errcode = '22023';
  end if;
  if v_tarea.estado in ('finalizada', 'descartada') then
    raise exception 'La tarea ya está %; no admite más cambios.', v_tarea.estado using errcode = '22023';
  end if;
  if p_motivo is null or btrim(p_motivo) = '' then
    raise exception 'Indica el motivo de descartar esta tarea.' using errcode = '22023';
  end if;

  update tareas_auditoria set estado = 'descartada', actualizado_en = now() where id = p_tarea_id;

  insert into eventos_tarea_auditoria (tarea_id, tipo, actor_id, motivo)
  values (p_tarea_id, 'descartada', auth.uid(), p_motivo);
end;
$$;

-- ---------------------------------------------------------------------
-- Marcar finalizada a mano (el auditor dueño, por si el cierre automático
-- —ver el trigger en 0001_init.sql— todavía no corrió)
-- ---------------------------------------------------------------------
create or replace function public.marcar_tarea_auditoria_finalizada(p_tarea_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tarea tareas_auditoria;
begin
  select * into v_tarea from tareas_auditoria where id = p_tarea_id for update;
  if not found then
    raise exception 'La tarea no existe.' using errcode = '22023';
  end if;
  if not (es_coordinador_auditoria() or (es_auditor() and v_tarea.auditor_id = auth.uid())) then
    raise exception 'No tienes permiso sobre esta tarea.' using errcode = '42501';
  end if;
  if v_tarea.estado not in ('activa', 'pausada') then
    raise exception 'Solo se puede finalizar una tarea activa o pausada.' using errcode = '22023';
  end if;

  update tareas_auditoria
     set estado = 'finalizada', finalizacion_manual = true, finalizada_en = now(), actualizado_en = now()
   where id = p_tarea_id;

  insert into eventos_tarea_auditoria (tarea_id, tipo, actor_id)
  values (p_tarea_id, 'finalizada', auth.uid());
end;
$$;

-- ---------------------------------------------------------------------
-- Importar un lote del export de Sytex.
--
-- El navegador ya hizo el trabajo de decidir qué filas son nuevas,
-- cuáles cambiaron y cuáles no (domain/sytexImport.js#planearUpsert, con
-- pruebas) — aquí solo llegan las filas que SÍ hay que escribir, ya
-- combinadas como fila completa (no un patch parcial: ver
-- frontend/public/js/api.js#importarSytex). Esta función solo necesita
-- escribirlas de forma atómica y dejar constancia en `importaciones`.
-- ---------------------------------------------------------------------
create or replace function public.importar_sytex_lote(
  p_filas jsonb,
  p_total_filas int,
  p_sin_cambios int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nuevos int;
  v_actualizados int;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador de Auditoría puede importar el export de Sytex.' using errcode = '42501';
  end if;

  with filas as (
    select *
    from jsonb_to_recordset(p_filas) as r(
      codigo text, plantilla text, familia text, proyecto text, tarea text,
      "estadoSytex" text, "enviadoEl" bigint, "aprobadoEl" bigint, "canceladoEl" bigint,
      "revisadoPor" text, "aprobadoPor" text
    )
  ),
  escritura as (
    insert into formularios (
      codigo, plantilla, familia, proyecto, tarea, estado_sytex,
      enviado_el, aprobado_el, cancelado_el, revisado_por, aprobado_por, actualizado_en
    )
    select
      codigo, plantilla, familia, proyecto, tarea, "estadoSytex",
      case when "enviadoEl" is null then null else to_timestamp("enviadoEl" / 1000.0) end,
      case when "aprobadoEl" is null then null else to_timestamp("aprobadoEl" / 1000.0) end,
      case when "canceladoEl" is null then null else to_timestamp("canceladoEl" / 1000.0) end,
      "revisadoPor", "aprobadoPor", now()
    from filas
    on conflict (codigo) do update set
      plantilla = excluded.plantilla,
      familia = excluded.familia,
      proyecto = excluded.proyecto,
      tarea = excluded.tarea,
      estado_sytex = excluded.estado_sytex,
      enviado_el = excluded.enviado_el,
      aprobado_el = excluded.aprobado_el,
      cancelado_el = excluded.cancelado_el,
      revisado_por = excluded.revisado_por,
      aprobado_por = excluded.aprobado_por,
      actualizado_en = now()
    returning (xmax = 0) as es_nuevo
  )
  select
    count(*) filter (where es_nuevo),
    count(*) filter (where not es_nuevo)
  into v_nuevos, v_actualizados
  from escritura;

  insert into importaciones (ejecutado_por, total_filas, nuevos, actualizados, sin_cambios)
  values (auth.uid(), p_total_filas, coalesce(v_nuevos, 0), coalesce(v_actualizados, 0), p_sin_cambios);

  return jsonb_build_object(
    'totalFilas', p_total_filas,
    'nuevos', coalesce(v_nuevos, 0),
    'actualizados', coalesce(v_actualizados, 0),
    'sinCambios', p_sin_cambios
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Cierre automático: cuando un formulario deja de estar "Enviado", revisa
-- si eso deja a alguna tarea viva con TODOS sus códigos resueltos, y la
-- finaliza sola — en el instante en que ocurre, no "la próxima vez que
-- alguien abra la pestaña" (que era la limitación de la versión Firestore;
-- ver docs/DATA-MODEL.md).
-- ---------------------------------------------------------------------
create or replace function public.auto_finalizar_tareas_por_formulario()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tarea record;
begin
  if new.estado_sytex = 'Enviado' or old.estado_sytex = new.estado_sytex then
    return new;
  end if;

  for v_tarea in
    select distinct ta.id, ta.auditor_id
    from tarea_auditoria_codigos tac
    join tareas_auditoria ta on ta.id = tac.tarea_id
    where tac.codigo = new.codigo
      and ta.estado in ('activa', 'pausada')
  loop
    if not exists (
      select 1
      from tarea_auditoria_codigos tac2
      join formularios f2 on f2.codigo = tac2.codigo
      where tac2.tarea_id = v_tarea.id
        and (f2.estado_sytex is null or f2.estado_sytex = 'Enviado')
    ) then
      update tareas_auditoria
         set estado = 'finalizada', finalizada_en = now(), actualizado_en = now()
       where id = v_tarea.id;

      insert into eventos_tarea_auditoria (tarea_id, tipo, actor_id, automatico)
      values (v_tarea.id, 'finalizada', v_tarea.auditor_id, true);
    end if;
  end loop;

  return new;
end;
$$;

create trigger formularios_auto_finaliza_tareas
  after update of estado_sytex on public.formularios
  for each row
  execute function public.auto_finalizar_tareas_por_formulario();

-- ---------------------------------------------------------------------
-- Tiempo real: la vista "Mi cola" del auditor (frontend/public/js/api.js
-- #suscribirseATareasDelAuditor) escucha cambios en `tareas_auditoria` con
-- Supabase Realtime. Esto requiere agregar la tabla a la publicación
-- `supabase_realtime` (viene creada por defecto en todo proyecto nuevo de
-- Supabase) — sin este paso, Realtime no envía nada y la cola del auditor
-- solo se actualizaría al recargar la página.
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table public.tareas_auditoria;

