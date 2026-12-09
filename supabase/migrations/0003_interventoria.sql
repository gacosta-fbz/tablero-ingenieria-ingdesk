-- Fase 2 — Interventoría, más ajustes a Auditoría.
--
-- Cómo aplicar: Supabase → SQL Editor → pega este archivo completo → Run,
-- DESPUÉS de 0001_init.sql y 0002_funciones.sql. Se puede correr sobre una
-- base que ya tiene datos: no borra nada.
--
-- Qué trae:
--   1. Auditoría: `importar_sytex_lote` deja UNA fila en `importaciones` por
--      archivo (antes dejaba una por cada lote de 500 filas, con conteos
--      parciales).
--   2. Permiso nuevo `permiso_coordinador_interventoria` (quien crea
--      proyectos y asigna responsables). Para no dejar a nadie fuera, los
--      coordinadores de Auditoría actuales lo reciben también; se puede
--      quitar después desde "Colaboradores".
--   3. Interventoría completa del lado servidor, igual que Auditoría: la
--      escritura pasa solo por funciones `security definer` que validan
--      permisos y reglas (secuencia estricta de etapas, un solo responsable
--      donde corresponde, exclusión analista/revisor). Ningún cliente
--      escribe directo en las tablas (RLS sigue en `false` para escritura).
--
-- Las reglas están escritas también en domain/interventoria.js (con
-- pruebas) para que la interfaz avise antes de mandar algo inválido. Si
-- cambian las reglas, hay que actualizar ambos lugares.

-- =====================================================================
-- 1. Auditoría: una fila de bitácora por importación
-- =====================================================================

drop function if exists public.importar_sytex_lote(jsonb, int, int);

create or replace function public.importar_sytex_lote(
  p_filas jsonb,
  p_total_filas int,
  p_sin_cambios int,
  p_importacion_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nuevos int;
  v_actualizados int;
  v_importacion_id uuid := p_importacion_id;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador de Auditoría puede importar el export de Sytex.' using errcode = '42501';
  end if;

  with filas as (
    select distinct on (codigo) *
    from jsonb_to_recordset(coalesce(p_filas, '[]'::jsonb)) as r(
      codigo text, plantilla text, familia text, proyecto text, tarea text,
      "estadoSytex" text, "enviadoEl" bigint, "aprobadoEl" bigint, "canceladoEl" bigint,
      "revisadoPor" text, "aprobadoPor" text
    )
    where codigo is not null and btrim(codigo) <> ''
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
    coalesce(count(*) filter (where es_nuevo), 0),
    coalesce(count(*) filter (where not es_nuevo), 0)
  into v_nuevos, v_actualizados
  from escritura;

  if v_importacion_id is null then
    insert into importaciones (ejecutado_por, total_filas, nuevos, actualizados, sin_cambios)
    values (auth.uid(), coalesce(p_total_filas, 0), v_nuevos, v_actualizados, coalesce(p_sin_cambios, 0))
    returning id into v_importacion_id;
  else
    update importaciones
       set nuevos = nuevos + v_nuevos,
           actualizados = actualizados + v_actualizados
     where id = v_importacion_id and ejecutado_por = auth.uid();
    if not found then
      raise exception 'La importación indicada no existe.' using errcode = '22023';
    end if;
  end if;

  return jsonb_build_object(
    'importacionId', v_importacion_id,
    'nuevos', v_nuevos,
    'actualizados', v_actualizados
  );
end;
$$;

-- Realtime para la vista "Mis etapas" (se refresca sola cuando el
-- coordinador asigna o alguien cambia el estado de una etapa). Idempotente.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'etapas'
  ) then
    alter publication supabase_realtime add table public.etapas;
  end if;
end $$;

-- =====================================================================
-- 2. Permiso de coordinador de Interventoría
-- =====================================================================

alter table public.colaboradores
  add column if not exists permiso_coordinador_interventoria boolean not null default false;

update public.colaboradores
   set permiso_coordinador_interventoria = true
 where permiso_coordinador_auditoria and not permiso_coordinador_interventoria;

create or replace function public.es_coordinador_interventoria()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.colaboradores c
    where c.id = auth.uid() and c.activo and c.permiso_coordinador_interventoria
  );
$$;

-- =====================================================================
-- 3. Interventoría: estructura
-- =====================================================================

-- Plantilla de las 13 etapas (misma que domain/interventoria.js#PLANTILLA_ETAPAS).
create table if not exists public.plantilla_etapas (
  indice                          int primary key check (indice between 0 and 12),
  nombre                          text not null,
  fase                            text not null,
  rol                             text not null check (rol in ('analista', 'auditor')),
  permite_multiples_responsables  boolean not null,
  revisa_indices                  int[] not null default '{}'
);

insert into public.plantilla_etapas (indice, nombre, fase, rol, permite_multiples_responsables, revisa_indices) values
  (0,  'Trazado de cartografía',                              '—',   'analista', true,  '{}'),
  (1,  'Revisión de Inventario',                              'I',   'analista', true,  '{}'),
  (2,  'Análisis de Inventario y Viabilidad',                 'I',   'analista', false, '{}'),
  (3,  'Revisión de Análisis de Inventario',                  'I',   'auditor',  false, '{2}'),
  (4,  'Trazado de Líneas Eléctricas',                        'II',  'analista', true,  '{}'),
  (5,  'Despliegue de NAP y CE',                              'III', 'analista', true,  '{}'),
  (6,  'Despliegue de Distribución y Troncal',                'III', 'analista', true,  '{}'),
  (7,  'Revisión de despliegue (NAP/CE/Distribución/Troncal)', 'III', 'auditor',  false, '{5,6}'),
  (8,  'Alistamiento de Cartera e Inventario de Vanos',       'IV',  'analista', false, '{}'),
  (9,  'Inventario de Plano',                                 'IV',  'analista', false, '{}'),
  (10, 'Exportación QGIS a AutoCAD',                          'IV',  'analista', false, '{}'),
  (11, 'Verificación Final',                                  'V',   'auditor',  false, '{8,9,10}'),
  (12, 'Copia de información de capas (Geopackage)',          'V',   'analista', false, '{}')
on conflict (indice) do update set
  nombre = excluded.nombre, fase = excluded.fase, rol = excluded.rol,
  permite_multiples_responsables = excluded.permite_multiples_responsables,
  revisa_indices = excluded.revisa_indices;

alter table public.plantilla_etapas enable row level security;
drop policy if exists "plantilla_etapas_select" on public.plantilla_etapas;
create policy "plantilla_etapas_select" on public.plantilla_etapas for select using (colaborador_activo());
drop policy if exists "plantilla_etapas_sin_escritura_directa" on public.plantilla_etapas;
create policy "plantilla_etapas_sin_escritura_directa" on public.plantilla_etapas for all using (false) with check (false);

alter table public.proyectos add column if not exists actualizado_en timestamptz not null default now();
alter table public.proyectos add column if not exists finalizado_en timestamptz null;
alter table public.proyectos add column if not exists motivo_pausa text null;
alter table public.etapas add column if not exists motivo_pausa_actual text null;

-- Bitácora de etapas: tipos permitidos y detalle de cada cambio.
alter table public.eventos_etapa add column if not exists detalle jsonb null;
alter table public.eventos_etapa drop constraint if exists eventos_etapa_tipo_check;
alter table public.eventos_etapa add constraint eventos_etapa_tipo_check check (tipo in (
  'responsables', 'iniciada', 'pausada', 'reanudada', 'finalizada', 'descartada', 'entregable', 'reabierta'
));
create index if not exists eventos_etapa_proyecto_idx on public.eventos_etapa (proyecto_id, indice, creado_en);
create index if not exists etapa_responsables_colaborador_idx on public.etapa_responsables (colaborador_id);

-- =====================================================================
-- 4. Interventoría: lectura (RLS)
-- =====================================================================
-- Coordinadores (de cualquiera de los dos equipos) y quien participa en
-- Interventoría ven todos los proyectos: los analistas necesitan ver en
-- qué va el proyecto completo, no solo su etapa.

drop policy if exists "proyectos_select" on public.proyectos;
create policy "proyectos_select" on public.proyectos
  for select using (participa_interventoria() or es_coordinador_interventoria() or es_coordinador_auditoria());

drop policy if exists "etapas_select" on public.etapas;
create policy "etapas_select" on public.etapas
  for select using (participa_interventoria() or es_coordinador_interventoria() or es_coordinador_auditoria());

drop policy if exists "etapa_responsables_select" on public.etapa_responsables;
create policy "etapa_responsables_select" on public.etapa_responsables
  for select using (participa_interventoria() or es_coordinador_interventoria() or es_coordinador_auditoria());

drop policy if exists "eventos_etapa_select" on public.eventos_etapa;
create policy "eventos_etapa_select" on public.eventos_etapa
  for select using (participa_interventoria() or es_coordinador_interventoria() or es_coordinador_auditoria());

-- =====================================================================
-- 5. Interventoría: funciones de servidor
-- =====================================================================

-- --- Auxiliares internas (no se llaman desde el navegador) ---

create or replace function public._etapa_para_actualizar(p_proyecto_id uuid, p_indice int)
returns public.etapas
language plpgsql
security definer
set search_path = public
as $$
declare
  v_etapa etapas;
  v_estado_proyecto text;
begin
  select estado_general into v_estado_proyecto from proyectos where id = p_proyecto_id for update;
  if not found then
    raise exception 'El proyecto no existe.' using errcode = '22023';
  end if;
  select * into v_etapa from etapas where proyecto_id = p_proyecto_id and indice = p_indice for update;
  if not found then
    raise exception 'La etapa % no existe en este proyecto.', p_indice using errcode = '22023';
  end if;
  return v_etapa;
end;
$$;

create or replace function public._es_responsable_etapa(p_proyecto_id uuid, p_indice int)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select participa_interventoria() and exists (
    select 1 from etapa_responsables
    where proyecto_id = p_proyecto_id and indice = p_indice and colaborador_id = auth.uid()
  );
$$;

-- Recalcula `etapa_actual_indice` (primera etapa no cerrada) y marca el
-- proyecto como finalizado cuando las 13 etapas quedan cerradas.
create or replace function public._recalcular_proyecto(p_proyecto_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_siguiente int;
begin
  select min(indice) into v_siguiente
  from etapas
  where proyecto_id = p_proyecto_id and estado not in ('finalizada', 'descartada');

  update proyectos
     set etapa_actual_indice = coalesce(v_siguiente, 12),
         estado_general = case
           when v_siguiente is null then 'finalizado'
           when estado_general = 'finalizado' then 'en_curso'
           else estado_general end,
         finalizado_en = case when v_siguiente is null then coalesce(finalizado_en, now()) else null end,
         actualizado_en = now()
   where id = p_proyecto_id;
end;
$$;

revoke execute on function public._etapa_para_actualizar(uuid, int) from public, anon, authenticated;
revoke execute on function public._recalcular_proyecto(uuid) from public, anon, authenticated;

-- --- Crear proyecto (con sus 13 etapas) ---
create or replace function public.crear_proyecto(p_nombre text, p_zona_frente text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if not es_coordinador_interventoria() then
    raise exception 'Solo un coordinador de Interventoría puede crear proyectos.' using errcode = '42501';
  end if;
  if p_nombre is null or btrim(p_nombre) = '' then
    raise exception 'Indica el nombre del proyecto.' using errcode = '22023';
  end if;
  if exists (select 1 from proyectos where lower(btrim(nombre)) = lower(btrim(p_nombre))) then
    raise exception 'Ya existe un proyecto con ese nombre.' using errcode = '23505';
  end if;

  insert into proyectos (nombre, zona_frente, creado_por)
  values (btrim(p_nombre), nullif(btrim(coalesce(p_zona_frente, '')), ''), auth.uid())
  returning id into v_id;

  insert into etapas (proyecto_id, indice, nombre, fase, rol, permite_multiples_responsables, etapas_revisadas_indices)
  select v_id, indice, nombre, fase, rol, permite_multiples_responsables, nullif(revisa_indices, '{}')
  from plantilla_etapas;

  return v_id;
end;
$$;

-- --- Editar datos del proyecto / pausarlo / reanudarlo ---
create or replace function public.actualizar_proyecto(
  p_proyecto_id uuid, p_nombre text, p_zona_frente text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not es_coordinador_interventoria() then
    raise exception 'Solo un coordinador de Interventoría puede editar proyectos.' using errcode = '42501';
  end if;
  if p_nombre is null or btrim(p_nombre) = '' then
    raise exception 'Indica el nombre del proyecto.' using errcode = '22023';
  end if;
  if exists (select 1 from proyectos where lower(btrim(nombre)) = lower(btrim(p_nombre)) and id <> p_proyecto_id) then
    raise exception 'Ya existe un proyecto con ese nombre.' using errcode = '23505';
  end if;
  update proyectos
     set nombre = btrim(p_nombre), zona_frente = nullif(btrim(coalesce(p_zona_frente, '')), ''), actualizado_en = now()
   where id = p_proyecto_id;
  if not found then
    raise exception 'El proyecto no existe.' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.cambiar_estado_proyecto(p_proyecto_id uuid, p_estado text, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actual text;
begin
  if not es_coordinador_interventoria() then
    raise exception 'Solo un coordinador de Interventoría puede pausar o reanudar proyectos.' using errcode = '42501';
  end if;
  select estado_general into v_actual from proyectos where id = p_proyecto_id for update;
  if not found then
    raise exception 'El proyecto no existe.' using errcode = '22023';
  end if;
  if v_actual = 'finalizado' then
    raise exception 'El proyecto ya está finalizado.' using errcode = '22023';
  end if;
  if p_estado = 'pausado' then
    if p_motivo is null or btrim(p_motivo) = '' then
      raise exception 'Indica el motivo de la pausa.' using errcode = '22023';
    end if;
    update proyectos set estado_general = 'pausado', motivo_pausa = p_motivo, actualizado_en = now() where id = p_proyecto_id;
  elsif p_estado = 'en_curso' then
    update proyectos set estado_general = 'en_curso', motivo_pausa = null, actualizado_en = now() where id = p_proyecto_id;
  else
    raise exception 'Estado inválido: %', p_estado using errcode = '22023';
  end if;
end;
$$;

-- --- Asignar responsables de una etapa (reemplaza la lista completa) ---
create or replace function public.asignar_responsables_etapa(
  p_proyecto_id uuid, p_indice int, p_colaboradores uuid[]
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_etapa etapas;
  v_lista uuid[] := coalesce((select array_agg(distinct x) from unnest(p_colaboradores) x where x is not null), '{}');
  v_conflictos text;
  v_antes uuid[];
begin
  if not es_coordinador_interventoria() then
    raise exception 'Solo un coordinador de Interventoría puede asignar responsables.' using errcode = '42501';
  end if;
  v_etapa := _etapa_para_actualizar(p_proyecto_id, p_indice);

  if v_etapa.estado in ('finalizada', 'descartada') then
    raise exception 'La etapa ya está %; no se pueden cambiar sus responsables.', v_etapa.estado using errcode = '22023';
  end if;
  if not v_etapa.permite_multiples_responsables and cardinality(v_lista) > 1 then
    raise exception 'La etapa "%" admite un solo responsable.', v_etapa.nombre using errcode = '22023';
  end if;
  if v_etapa.estado in ('en_curso', 'pausada') and cardinality(v_lista) = 0 then
    raise exception 'Una etapa en curso necesita al menos un responsable.' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_lista) x
    where not exists (select 1 from colaboradores c where c.id = x and c.activo and c.permiso_interventoria)
  ) then
    raise exception 'Todos los responsables deben estar activos y tener permiso de Interventoría.' using errcode = '22023';
  end if;

  -- Exclusión analista/revisor, en los dos sentidos:
  --   a) si esta etapa es de revisión, nadie que trabajó en las etapas que
  --      revisa puede ser su responsable;
  --   b) si esta etapa es revisada por otra, nadie que ya es revisor de
  --      esa otra puede trabajar aquí.
  select string_agg(distinct c.nombre, ', ') into v_conflictos
  from etapa_responsables r
  join colaboradores c on c.id = r.colaborador_id
  where r.proyecto_id = p_proyecto_id
    and r.colaborador_id = any (v_lista)
    and (
      r.indice = any (coalesce(v_etapa.etapas_revisadas_indices, '{}'))
      or r.indice in (
        select e.indice from etapas e
        where e.proyecto_id = p_proyecto_id and p_indice = any (coalesce(e.etapas_revisadas_indices, '{}'))
      )
    );
  if v_conflictos is not null then
    raise exception 'Quien trabaja en una etapa no puede revisarla (ni al revés). Conflicto con: %', v_conflictos
      using errcode = '22023';
  end if;

  select coalesce(array_agg(colaborador_id order by colaborador_id), '{}') into v_antes
  from etapa_responsables where proyecto_id = p_proyecto_id and indice = p_indice;

  delete from etapa_responsables
   where proyecto_id = p_proyecto_id and indice = p_indice and not (colaborador_id = any (v_lista));
  insert into etapa_responsables (proyecto_id, indice, colaborador_id)
  select p_proyecto_id, p_indice, x from unnest(v_lista) x
  on conflict do nothing;

  insert into eventos_etapa (proyecto_id, indice, tipo, actor_id, detalle)
  values (p_proyecto_id, p_indice, 'responsables', auth.uid(),
          jsonb_build_object('antes', to_jsonb(v_antes), 'despues', to_jsonb(v_lista)));
end;
$$;

-- --- Iniciar etapa ---
create or replace function public.iniciar_etapa(p_proyecto_id uuid, p_indice int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_etapa etapas;
  v_anterior etapas;
  v_estado_proyecto text;
begin
  v_etapa := _etapa_para_actualizar(p_proyecto_id, p_indice);
  if not (es_coordinador_interventoria() or _es_responsable_etapa(p_proyecto_id, p_indice)) then
    raise exception 'Solo el coordinador o un responsable de la etapa puede iniciarla.' using errcode = '42501';
  end if;
  select estado_general into v_estado_proyecto from proyectos where id = p_proyecto_id;
  if v_estado_proyecto = 'pausado' then
    raise exception 'El proyecto está pausado.' using errcode = '22023';
  end if;
  if v_etapa.estado <> 'pendiente' then
    raise exception 'Solo se puede iniciar una etapa pendiente (esta está %).', v_etapa.estado using errcode = '22023';
  end if;
  if p_indice > 0 then
    select * into v_anterior from etapas where proyecto_id = p_proyecto_id and indice = p_indice - 1;
    if v_anterior.estado not in ('finalizada', 'descartada') then
      raise exception 'La etapa % no puede iniciar: la etapa % (%) no está finalizada.',
        p_indice, p_indice - 1, v_anterior.nombre using errcode = '22023';
    end if;
  end if;
  if not exists (select 1 from etapa_responsables where proyecto_id = p_proyecto_id and indice = p_indice) then
    raise exception 'Asigna al menos un responsable antes de iniciar la etapa.' using errcode = '22023';
  end if;

  update etapas set estado = 'en_curso', fecha_inicio = now(), fecha_fin = null
   where proyecto_id = p_proyecto_id and indice = p_indice;
  insert into eventos_etapa (proyecto_id, indice, tipo, actor_id) values (p_proyecto_id, p_indice, 'iniciada', auth.uid());
  perform _recalcular_proyecto(p_proyecto_id);
end;
$$;

-- --- Pausar / reanudar etapa ---
create or replace function public.pausar_etapa(p_proyecto_id uuid, p_indice int, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_etapa etapas;
begin
  v_etapa := _etapa_para_actualizar(p_proyecto_id, p_indice);
  if not (es_coordinador_interventoria() or _es_responsable_etapa(p_proyecto_id, p_indice)) then
    raise exception 'Solo el coordinador o un responsable de la etapa puede pausarla.' using errcode = '42501';
  end if;
  if v_etapa.estado <> 'en_curso' then
    raise exception 'Solo se puede pausar una etapa en curso.' using errcode = '22023';
  end if;
  if p_motivo is null or btrim(p_motivo) = '' then
    raise exception 'Indica el motivo de la pausa.' using errcode = '22023';
  end if;
  update etapas set estado = 'pausada', motivo_pausa_actual = p_motivo
   where proyecto_id = p_proyecto_id and indice = p_indice;
  insert into eventos_etapa (proyecto_id, indice, tipo, actor_id, motivo)
  values (p_proyecto_id, p_indice, 'pausada', auth.uid(), p_motivo);
end;
$$;

create or replace function public.reanudar_etapa(p_proyecto_id uuid, p_indice int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_etapa etapas;
begin
  v_etapa := _etapa_para_actualizar(p_proyecto_id, p_indice);
  if not (es_coordinador_interventoria() or _es_responsable_etapa(p_proyecto_id, p_indice)) then
    raise exception 'Solo el coordinador o un responsable de la etapa puede reanudarla.' using errcode = '42501';
  end if;
  if v_etapa.estado <> 'pausada' then
    raise exception 'Solo se puede reanudar una etapa pausada.' using errcode = '22023';
  end if;
  update etapas set estado = 'en_curso', motivo_pausa_actual = null
   where proyecto_id = p_proyecto_id and indice = p_indice;
  insert into eventos_etapa (proyecto_id, indice, tipo, actor_id) values (p_proyecto_id, p_indice, 'reanudada', auth.uid());
end;
$$;

-- --- Registrar / actualizar la ubicación del entregable (sin cerrar) ---
create or replace function public.registrar_entregable_etapa(
  p_proyecto_id uuid, p_indice int, p_ubicacion text, p_comentarios text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_etapa etapas;
begin
  v_etapa := _etapa_para_actualizar(p_proyecto_id, p_indice);
  if not (es_coordinador_interventoria() or _es_responsable_etapa(p_proyecto_id, p_indice)) then
    raise exception 'Solo el coordinador o un responsable de la etapa puede registrar su entregable.' using errcode = '42501';
  end if;
  if v_etapa.estado = 'descartada' then
    raise exception 'La etapa está descartada.' using errcode = '22023';
  end if;
  update etapas
     set ubicacion_entregable = nullif(btrim(coalesce(p_ubicacion, '')), ''),
         comentarios = nullif(btrim(coalesce(p_comentarios, '')), '')
   where proyecto_id = p_proyecto_id and indice = p_indice;
  insert into eventos_etapa (proyecto_id, indice, tipo, actor_id, detalle)
  values (p_proyecto_id, p_indice, 'entregable', auth.uid(),
          jsonb_build_object('ubicacion', p_ubicacion, 'comentarios', p_comentarios));
end;
$$;

-- --- Finalizar etapa ---
-- En etapas de analista la ubicación del entregable es obligatoria (es lo
-- que el revisor siguiente necesita abrir); en las de revisión es opcional.
create or replace function public.finalizar_etapa(
  p_proyecto_id uuid, p_indice int, p_ubicacion text, p_comentarios text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_etapa etapas;
  v_ubicacion text;
begin
  v_etapa := _etapa_para_actualizar(p_proyecto_id, p_indice);
  if not (es_coordinador_interventoria() or _es_responsable_etapa(p_proyecto_id, p_indice)) then
    raise exception 'Solo el coordinador o un responsable de la etapa puede finalizarla.' using errcode = '42501';
  end if;
  if v_etapa.estado not in ('en_curso', 'pausada') then
    raise exception 'Solo se puede finalizar una etapa en curso o pausada.' using errcode = '22023';
  end if;
  v_ubicacion := coalesce(nullif(btrim(coalesce(p_ubicacion, '')), ''), v_etapa.ubicacion_entregable);
  if v_etapa.rol = 'analista' and v_ubicacion is null then
    raise exception 'Indica dónde quedó el entregable (carpeta, enlace o ruta) antes de finalizar.' using errcode = '22023';
  end if;

  update etapas
     set estado = 'finalizada', fecha_fin = now(), motivo_pausa_actual = null,
         ubicacion_entregable = v_ubicacion,
         comentarios = coalesce(nullif(btrim(coalesce(p_comentarios, '')), ''), comentarios)
   where proyecto_id = p_proyecto_id and indice = p_indice;
  insert into eventos_etapa (proyecto_id, indice, tipo, actor_id, detalle)
  values (p_proyecto_id, p_indice, 'finalizada', auth.uid(),
          jsonb_build_object('ubicacion', v_ubicacion, 'comentarios', p_comentarios));
  perform _recalcular_proyecto(p_proyecto_id);
end;
$$;

-- --- Descartar etapa ("no aplica" para este proyecto) — solo coordinador ---
-- Una etapa descartada cuenta como cerrada para la secuencia: la siguiente
-- puede iniciar.
create or replace function public.descartar_etapa(p_proyecto_id uuid, p_indice int, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_etapa etapas;
begin
  if not es_coordinador_interventoria() then
    raise exception 'Solo un coordinador de Interventoría puede descartar etapas.' using errcode = '42501';
  end if;
  v_etapa := _etapa_para_actualizar(p_proyecto_id, p_indice);
  if v_etapa.estado in ('finalizada', 'descartada') then
    raise exception 'La etapa ya está %.', v_etapa.estado using errcode = '22023';
  end if;
  if p_motivo is null or btrim(p_motivo) = '' then
    raise exception 'Indica por qué se descarta la etapa.' using errcode = '22023';
  end if;
  update etapas set estado = 'descartada', fecha_fin = now(), motivo_pausa_actual = null
   where proyecto_id = p_proyecto_id and indice = p_indice;
  insert into eventos_etapa (proyecto_id, indice, tipo, actor_id, motivo)
  values (p_proyecto_id, p_indice, 'descartada', auth.uid(), p_motivo);
  perform _recalcular_proyecto(p_proyecto_id);
end;
$$;

-- --- Reabrir etapa (corregir un cierre por error) — solo coordinador ---
-- Solo se permite si la etapa siguiente todavía no ha empezado, para no
-- romper la secuencia.
create or replace function public.reabrir_etapa(p_proyecto_id uuid, p_indice int, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_etapa etapas;
  v_siguiente_estado text;
begin
  if not es_coordinador_interventoria() then
    raise exception 'Solo un coordinador de Interventoría puede reabrir etapas.' using errcode = '42501';
  end if;
  v_etapa := _etapa_para_actualizar(p_proyecto_id, p_indice);
  if v_etapa.estado not in ('finalizada', 'descartada') then
    raise exception 'Solo se puede reabrir una etapa finalizada o descartada.' using errcode = '22023';
  end if;
  if p_motivo is null or btrim(p_motivo) = '' then
    raise exception 'Indica por qué se reabre la etapa.' using errcode = '22023';
  end if;
  select estado into v_siguiente_estado from etapas where proyecto_id = p_proyecto_id and indice = p_indice + 1;
  if v_siguiente_estado is not null and v_siguiente_estado <> 'pendiente' then
    raise exception 'No se puede reabrir: la etapa % ya empezó.', p_indice + 1 using errcode = '22023';
  end if;
  update etapas
     set estado = case when v_etapa.fecha_inicio is null then 'pendiente' else 'en_curso' end,
         fecha_fin = null
   where proyecto_id = p_proyecto_id and indice = p_indice;
  insert into eventos_etapa (proyecto_id, indice, tipo, actor_id, motivo)
  values (p_proyecto_id, p_indice, 'reabierta', auth.uid(), p_motivo);
  perform _recalcular_proyecto(p_proyecto_id);
end;
$$;
