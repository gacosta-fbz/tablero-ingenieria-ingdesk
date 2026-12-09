-- Auditoría v2 — paquetes, asignación por formulario, validación por tarea.
--
-- Cómo aplicar: Supabase → SQL Editor → pega este archivo completo → Run,
-- DESPUÉS de 0001, 0002 y 0003.
--
-- Qué cambia frente al modelo de 0001/0002:
--   * La unidad de trabajo pasa a ser el FORMULARIO dentro de un PAQUETE.
--     Un paquete agrupa lo que se le asignó a un auditor de una vez; cada
--     formulario se puede reasignar (su tiempo de revisión vuelve a cero) o
--     devolver a la bandeja por separado.
--   * Una auditoría cuenta como hecha solo si: el formulario se cerró en Sytex
--     (Aprobado/Cancelado), quien lo cerró es el auditor asignado (correo de
--     Sytex) y el RE de su tarea, si existe, también está cerrado.
--   * La TAREA de Sytex es la unidad que se valida: un formulario principal,
--     a lo sumo una corrección (la que corresponde) y a lo sumo un RE (solo en
--     plantillas que lo admiten). Lo que rompa esa estructura genera una alerta.
--   * Cambios de resultado (Aprobado ↔ Cancelado) generan alertas de
--     corrección: Cancelado → Aprobado = eliminar la corrección;
--     Aprobado → Cancelado = generar la corrección.
--   * Revisión de auditoría: un formulario ya cerrado se asigna a un auditor
--     para que confirme si mantiene o cambia el resultado.
--   * "No auditable": el auditor lo marca y el coordinador confirma o responde.
--   * Rol nuevo: apoyo de asignaciones (asigna, reasigna y ve solo los
--     paquetes que él creó).
--
-- Las tablas de auditoría del modelo anterior (tareas_auditoria y afines) se
-- eliminan si están vacías (el tablero aún no se ha usado en producción); si
-- tienen datos se renombran con sufijo _obsoleta y no se borran.

-- =====================================================================
-- 0. Retirar el modelo anterior de auditoría
-- =====================================================================

drop trigger if exists formularios_auto_finaliza_tareas on public.formularios;
drop function if exists public.auto_finalizar_tareas_por_formulario() cascade;
drop function if exists public.crear_tarea_auditoria(uuid, text, text[], date);
drop function if exists public.pausar_tarea_auditoria(uuid, text);
drop function if exists public.reanudar_tarea_auditoria(uuid);
drop function if exists public.reasignar_tarea_auditoria(uuid, uuid, text);
drop function if exists public.marcar_tarea_auditoria_finalizada(uuid);
drop function if exists public.descartar_tarea_auditoria(uuid, text);
drop function if exists public.importar_sytex_lote(jsonb, int, int, uuid);
drop function if exists public.importar_sytex_lote(jsonb, int, int);

do $$
declare
  v_tiene_datos boolean;
begin
  if to_regclass('public.tareas_auditoria') is not null then
    select exists (select 1 from public.tareas_auditoria) into v_tiene_datos;
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'tareas_auditoria') then
      alter publication supabase_realtime drop table public.tareas_auditoria;
    end if;
    if v_tiene_datos then
      alter table public.eventos_tarea_auditoria rename to eventos_tarea_auditoria_obsoleta;
      alter table public.tarea_auditoria_codigos rename to tarea_auditoria_codigos_obsoleta;
      alter table public.tareas_auditoria rename to tareas_auditoria_obsoleta;
      raise notice 'Las tablas del modelo anterior tenían datos: se renombraron con sufijo _obsoleta.';
    else
      drop table public.eventos_tarea_auditoria;
      drop table public.tarea_auditoria_codigos;
      drop table public.tareas_auditoria;
    end if;
  end if;
end $$;
drop function if exists public.sincronizar_vivo_tarea_auditoria_codigos() cascade;

-- =====================================================================
-- 1. Colaboradores: rol de apoyo y correo de Sytex
-- =====================================================================

alter table public.colaboradores add column if not exists permiso_apoyo_auditoria boolean not null default false;
-- Si el correo con el que la persona cierra en Sytex es distinto al de su
-- cuenta del tablero, se guarda aquí. Vacío = se usa `correo`.
alter table public.colaboradores add column if not exists correo_sytex text null;

create or replace function public.es_apoyo_auditoria()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from colaboradores c where c.id = auth.uid() and c.activo and c.permiso_apoyo_auditoria);
$$;

-- Coordinador o apoyo: puede ver la bandeja y asignar.
create or replace function public.puede_asignar_auditoria()
returns boolean language sql stable security definer set search_path = public as $$
  select es_coordinador_auditoria() or es_apoyo_auditoria();
$$;

-- =====================================================================
-- 2. Plantillas de Sytex que maneja el equipo
-- =====================================================================

create table if not exists public.plantillas (
  plantilla             text primary key,
  tipo                  text not null check (tipo in ('principal', 'correccion', 're')),
  bloque                text null check (bloque in ('Instalaciones', 'Mantenimientos')),
  plantilla_correccion  text null,          -- solo principales: su corrección (null = no tiene)
  admite_re             boolean not null default false,
  sla_minutos           int null check (sla_minutos is null or sla_minutos between 1 and 600),
  activa                boolean not null default true,
  actualizado_en        timestamptz not null default now()
);

-- Tabla entregada por el equipo (Plantillas.xlsx). Los SLA son provisionales:
-- el coordinador los ajusta desde el tablero.
insert into public.plantillas (plantilla, tipo, bloque, plantilla_correccion, admite_re, sla_minutos) values
  ('Ops - Instalaciones - Instalación de Cliente', 'principal', 'Instalaciones', 'Ops - Instalaciones - Correcion instalaciones', true, 15),
  ('Ops - Instalaciones - Traslados', 'principal', 'Instalaciones', 'Ops - Instalaciones - Correcion instalaciones', true, 20),
  ('Ops - Instalaciones - Instalacion de TV-Box', 'principal', 'Instalaciones', null, false, 10),
  ('Ops - Mantenimientos - Mantenimiento Correctivo', 'principal', 'Mantenimientos', 'Ops - Auditoria - Mantenimiento Correctivo Cambio de Equipo', true, 12),
  ('Ops - Mantenimientos - Mantenimiento preventivo', 'principal', 'Mantenimientos', 'Ops - Auditoria - Mantenimiento Preventivo', true, 20),
  ('Ops - Mantenimientos - Servicios Adicionales', 'principal', 'Mantenimientos', 'Ops - Auditoria - Mantenimiento Servicios Adicionales', false, 15),
  ('Ops - Mantenimientos - Garantias', 'principal', 'Mantenimientos', null, false, 15),
  ('Ops - Instalaciones - Correcion instalaciones', 'correccion', 'Instalaciones', null, false, null),
  ('Ops - Auditoria - Mantenimiento Correctivo Cambio de Equipo', 'correccion', 'Mantenimientos', null, false, null),
  ('Ops - Auditoria - Mantenimiento Preventivo', 'correccion', 'Mantenimientos', null, false, null),
  ('Ops - Auditoria - Mantenimiento Servicios Adicionales', 'correccion', 'Mantenimientos', null, false, null),
  ('Ops - Registro - Comprobación eléctrica', 're', null, null, false, null)
on conflict (plantilla) do nothing;

alter table public.plantillas enable row level security;
drop policy if exists "plantillas_select" on public.plantillas;
create policy "plantillas_select" on public.plantillas for select using (colaborador_activo());
drop policy if exists "plantillas_sin_escritura_directa" on public.plantillas;
create policy "plantillas_sin_escritura_directa" on public.plantillas for all using (false) with check (false);

-- =====================================================================
-- 3. Formularios: historial de cambios de estado e importaciones
-- =====================================================================

create index if not exists formularios_tarea_idx on public.formularios (tarea);
create index if not exists formularios_plantilla_estado_idx on public.formularios (plantilla, estado_sytex);

alter table public.importaciones add column if not exists omitidas int not null default 0;

create table if not exists public.formulario_cambios (
  id               uuid primary key default gen_random_uuid(),
  codigo           text not null references public.formularios (codigo),
  estado_anterior  text not null,
  estado_nuevo     text not null,
  cerrado_por      text null,
  importacion_id   uuid null references public.importaciones (id),
  detectado_en     timestamptz not null default now()
);
create index if not exists formulario_cambios_codigo_idx on public.formulario_cambios (codigo, detectado_en);

-- =====================================================================
-- 4. Paquetes y asignaciones
-- =====================================================================

create table if not exists public.paquetes (
  id           uuid primary key default gen_random_uuid(),
  auditor_id   uuid not null references public.colaboradores (id),
  tipo         text not null check (tipo in ('auditoria', 'revision')),
  bloque       text null,
  nota         text null,
  estado       text not null default 'abierto' check (estado in ('abierto', 'cerrado')),
  creado_por   uuid not null references public.colaboradores (id),
  creado_en    timestamptz not null default now(),
  cerrado_en   timestamptz null
);
create index if not exists paquetes_auditor_idx on public.paquetes (auditor_id, estado);
create index if not exists paquetes_creador_idx on public.paquetes (creado_por);

-- Estados de una asignación:
--   vivas:   pendiente | no_auditable_solicitada | esperando_sytex
--   cerradas: completada | cerrada_por_otro | no_auditable | reasignada | devuelta
create table if not exists public.asignaciones (
  id                      uuid primary key default gen_random_uuid(),
  paquete_id              uuid not null references public.paquetes (id) on delete cascade,
  codigo                  text not null references public.formularios (codigo),
  auditor_id              uuid not null references public.colaboradores (id),
  tipo                    text not null check (tipo in ('auditoria', 'revision')),
  estado                  text not null default 'pendiente' check (estado in (
                            'pendiente', 'no_auditable_solicitada', 'esperando_sytex',
                            'completada', 'cerrada_por_otro', 'no_auditable', 'reasignada', 'devuelta')),
  asignado_en             timestamptz not null default now(),
  asignado_por            uuid not null references public.colaboradores (id),
  estado_al_asignar       text null,          -- revisión: resultado que había cuando se pidió
  iniciado_en             timestamptz null,   -- revisión: cuándo la empezó el auditor
  cerrado_en              timestamptz null,
  cerrado_por_correo      text null,
  resultado_revision      text null check (resultado_revision in ('mantiene', 'cambia')),
  comentario              text null,          -- del auditor (revisión / no auditable)
  respuesta_coordinador   text null,          -- respuesta a un "no auditable"
  motivo                  text null,          -- de la reasignación / devolución
  reasignada_a            uuid null references public.asignaciones (id)
);
create index if not exists asignaciones_auditor_idx on public.asignaciones (auditor_id, estado);
create index if not exists asignaciones_codigo_idx on public.asignaciones (codigo);
create index if not exists asignaciones_paquete_idx on public.asignaciones (paquete_id);
-- Un formulario no puede estar vivo dos veces para el mismo tipo de trabajo.
create unique index if not exists asignaciones_viva_unica on public.asignaciones (codigo, tipo)
  where estado in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex');

-- Cerrar el paquete cuando ya no le quedan asignaciones vivas (y reabrirlo si vuelve una).
create or replace function public._recalcular_paquete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_vivas boolean;
begin
  select exists (
    select 1 from asignaciones
    where paquete_id = new.paquete_id and estado in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex')
  ) into v_vivas;
  update paquetes
     set estado = case when v_vivas then 'abierto' else 'cerrado' end,
         cerrado_en = case when v_vivas then null else coalesce(cerrado_en, now()) end
   where id = new.paquete_id
     and estado is distinct from case when v_vivas then 'abierto' else 'cerrado' end;
  return null;
end;
$$;
drop trigger if exists asignaciones_recalcular_paquete on public.asignaciones;
create trigger asignaciones_recalcular_paquete
  after insert or update of estado on public.asignaciones
  for each row execute function public._recalcular_paquete();

-- =====================================================================
-- 5. Alertas para el coordinador
-- =====================================================================

create table if not exists public.alertas (
  id              uuid primary key default gen_random_uuid(),
  tipo            text not null check (tipo in (
                    'estructura_tarea', 'cerrado_por_otro', 'eliminar_correccion',
                    'generar_correccion', 'no_auditable')),
  codigo          text null,
  tarea           text null,
  asignacion_id   uuid null references public.asignaciones (id) on delete set null,
  detalle         text not null,
  estado          text not null default 'abierta' check (estado in ('abierta', 'resuelta')),
  creada_en       timestamptz not null default now(),
  actualizada_en  timestamptz not null default now(),
  resuelta_en     timestamptz null,
  resuelta_por    uuid null references public.colaboradores (id),
  resolucion      text null
);
create index if not exists alertas_abiertas_idx on public.alertas (estado, tipo);

-- Crea la alerta o actualiza el detalle de la que ya está abierta con la misma clave.
create or replace function public._alertar(p_tipo text, p_codigo text, p_tarea text, p_asignacion uuid, p_detalle text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update alertas
     set detalle = p_detalle, actualizada_en = now(), asignacion_id = coalesce(p_asignacion, asignacion_id)
   where estado = 'abierta' and tipo = p_tipo
     and codigo is not distinct from p_codigo and tarea is not distinct from p_tarea;
  if not found then
    insert into alertas (tipo, codigo, tarea, asignacion_id, detalle)
    values (p_tipo, p_codigo, p_tarea, p_asignacion, p_detalle);
  end if;
end;
$$;

-- =====================================================================
-- 6. Lectura (RLS)
-- =====================================================================

alter table public.formulario_cambios enable row level security;
alter table public.paquetes enable row level security;
alter table public.asignaciones enable row level security;
alter table public.alertas enable row level security;

-- Formularios: también los ve el apoyo (necesita la bandeja).
drop policy if exists "formularios_select" on public.formularios;
create policy "formularios_select" on public.formularios
  for select using (es_coordinador_auditoria() or es_apoyo_auditoria() or es_auditor());

drop policy if exists "importaciones_select" on public.importaciones;
create policy "importaciones_select" on public.importaciones
  for select using (es_coordinador_auditoria() or es_apoyo_auditoria());

drop policy if exists "formulario_cambios_select" on public.formulario_cambios;
create policy "formulario_cambios_select" on public.formulario_cambios
  for select using (es_coordinador_auditoria() or es_apoyo_auditoria());
drop policy if exists "formulario_cambios_sin_escritura_directa" on public.formulario_cambios;
create policy "formulario_cambios_sin_escritura_directa" on public.formulario_cambios for all using (false) with check (false);

drop policy if exists "paquetes_select" on public.paquetes;
create policy "paquetes_select" on public.paquetes
  for select using (es_coordinador_auditoria() or auditor_id = auth.uid() or (es_apoyo_auditoria() and creado_por = auth.uid()));
drop policy if exists "paquetes_sin_escritura_directa" on public.paquetes;
create policy "paquetes_sin_escritura_directa" on public.paquetes for all using (false) with check (false);

drop policy if exists "asignaciones_select" on public.asignaciones;
create policy "asignaciones_select" on public.asignaciones
  for select using (
    es_coordinador_auditoria()
    or auditor_id = auth.uid()
    or (es_apoyo_auditoria() and exists (select 1 from paquetes p where p.id = paquete_id and p.creado_por = auth.uid()))
  );
drop policy if exists "asignaciones_sin_escritura_directa" on public.asignaciones;
create policy "asignaciones_sin_escritura_directa" on public.asignaciones for all using (false) with check (false);

drop policy if exists "alertas_select" on public.alertas;
create policy "alertas_select" on public.alertas for select using (es_coordinador_auditoria());
drop policy if exists "alertas_sin_escritura_directa" on public.alertas;
create policy "alertas_sin_escritura_directa" on public.alertas for all using (false) with check (false);

do $$
declare
  t text;
begin
  foreach t in array array['asignaciones', 'paquetes', 'alertas'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- =====================================================================
-- 7. Reglas (internas)
-- =====================================================================

-- Revisa la estructura de una tarea de Sytex y abre / actualiza / cierra su alerta.
create or replace function public._revisar_tarea(p_tarea text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_problemas text[] := '{}';
  v_principales int;
  v_principal record;
  v_correcciones text[];
  v_res int;
begin
  if p_tarea is null or btrim(p_tarea) = '' then
    return;
  end if;

  select count(*) into v_principales
  from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'principal'
  where f.tarea = p_tarea;

  if v_principales > 1 then
    v_problemas := v_problemas || format('tiene %s formularios principales (%s)', v_principales,
      (select string_agg(f.codigo || ' ' || f.plantilla, ', ' order by f.codigo)
         from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'principal'
        where f.tarea = p_tarea));
  end if;

  select array_agg(f.plantilla || ' (' || f.codigo || ')' order by f.codigo) into v_correcciones
  from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'correccion'
  where f.tarea = p_tarea;
  if cardinality(v_correcciones) > 1 then
    v_problemas := v_problemas || ('tiene más de una corrección: ' || array_to_string(v_correcciones, ', '));
  end if;

  select count(*) into v_res
  from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 're'
  where f.tarea = p_tarea;
  if v_res > 1 then
    v_problemas := v_problemas || format('tiene %s formularios de comprobación eléctrica (RE)', v_res);
  end if;

  if v_principales = 1 then
    select f.codigo, p.* into v_principal
    from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'principal'
    where f.tarea = p_tarea;
    if v_res > 0 and not v_principal.admite_re then
      v_problemas := v_problemas || format('tiene RE pero "%s" no admite RE', v_principal.plantilla);
    end if;
    if exists (
      select 1 from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'correccion'
      where f.tarea = p_tarea and f.plantilla is distinct from v_principal.plantilla_correccion
    ) then
      v_problemas := v_problemas || (
        case when v_principal.plantilla_correccion is null
          then format('tiene una corrección pero "%s" no lleva corrección', v_principal.plantilla)
          else format('la corrección no corresponde: "%s" lleva "%s"', v_principal.plantilla, v_principal.plantilla_correccion)
        end);
    end if;
  end if;

  if cardinality(v_problemas) > 0 then
    perform _alertar('estructura_tarea', null, p_tarea, null,
      'La tarea ' || p_tarea || ' ' || array_to_string(v_problemas, '; ') || '. Revisar y escalar.');
  else
    update alertas
       set estado = 'resuelta', resuelta_en = now(), resolucion = 'Se corrigió en Sytex (detectado al importar).'
     where estado = 'abierta' and tipo = 'estructura_tarea' and tarea = p_tarea;
  end if;
end;
$$;

-- Evalúa si una asignación quedó cerrada según lo que hoy dice Sytex.
create or replace function public._evaluar_asignacion(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  a asignaciones;
  f formularios;
  v_esperado text;
  v_cerrador text;
  v_cierre timestamptz;
begin
  select * into a from asignaciones where id = p_id for update;
  if a.id is null or a.estado not in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex') then
    return;
  end if;
  select * into f from formularios where codigo = a.codigo;

  if a.tipo = 'revision' then
    if a.estado = 'esperando_sytex' and f.estado_sytex <> a.estado_al_asignar then
      update asignaciones set estado = 'completada', cerrado_en = now() where id = p_id;
    end if;
    return;
  end if;

  if f.estado_sytex = 'Enviado' then
    return;
  end if;

  select lower(btrim(coalesce(nullif(c.correo_sytex, ''), c.correo))) into v_esperado
  from colaboradores c where c.id = a.auditor_id;
  v_cerrador := lower(btrim(coalesce(nullif(f.revisado_por, ''), nullif(f.aprobado_por, ''), '')));
  v_cierre := case when f.estado_sytex = 'Aprobado' then f.aprobado_el else f.cancelado_el end;

  if v_cerrador <> '' and v_cerrador = v_esperado then
    -- Falta cerrar el RE de la misma tarea: sigue pendiente.
    if f.tarea is not null and exists (
      select 1 from formularios r join plantillas p on p.plantilla = r.plantilla and p.tipo = 're'
      where r.tarea = f.tarea and r.estado_sytex = 'Enviado'
    ) then
      return;
    end if;
    update asignaciones
       set estado = 'completada', cerrado_en = coalesce(v_cierre, now()), cerrado_por_correo = v_cerrador
     where id = p_id;
    update alertas set estado = 'resuelta', resuelta_en = now(), resolucion = 'El auditor cerró el formulario en Sytex.'
     where estado = 'abierta' and tipo = 'no_auditable' and asignacion_id = p_id;
  else
    update asignaciones
       set estado = 'cerrada_por_otro', cerrado_en = coalesce(v_cierre, now()), cerrado_por_correo = nullif(v_cerrador, '')
     where id = p_id;
    perform _alertar('cerrado_por_otro', a.codigo, f.tarea, p_id,
      format('%s estaba asignado a %s pero lo cerró %s en Sytex (%s). No se le cuenta al auditor.',
        a.codigo, (select nombre from colaboradores where id = a.auditor_id),
        coalesce(nullif(v_cerrador, ''), 'alguien sin correo registrado'), f.estado_sytex));
  end if;
end;
$$;

-- Después de importar: revisa tareas, cierra asignaciones y paquetes.
create or replace function public._procesar_codigos(p_codigos text[])
returns void language plpgsql security definer set search_path = public as $$
declare
  v_tareas text[];
  t text;
  v_id uuid;
begin
  select coalesce(array_agg(distinct tarea), '{}') into v_tareas
  from formularios where codigo = any (p_codigos) and tarea is not null and btrim(tarea) <> '';

  foreach t in array v_tareas loop
    perform _revisar_tarea(t);
  end loop;

  for v_id in
    select a.id from asignaciones a join formularios f on f.codigo = a.codigo
    where a.estado in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex')
      and (a.codigo = any (p_codigos) or f.tarea = any (v_tareas))
  loop
    perform _evaluar_asignacion(v_id);
  end loop;
end;
$$;

revoke execute on function public._alertar(text, text, text, uuid, text) from public, anon, authenticated;
revoke execute on function public._revisar_tarea(text) from public, anon, authenticated;
revoke execute on function public._evaluar_asignacion(uuid) from public, anon, authenticated;
revoke execute on function public._procesar_codigos(text[]) from public, anon, authenticated;

-- =====================================================================
-- 8. Funciones que llama el tablero
-- =====================================================================

-- --- Importar export de Sytex (por lotes; una fila de bitácora por archivo) ---
create or replace function public.importar_sytex_lote(
  p_filas jsonb, p_total_filas int, p_sin_cambios int, p_importacion_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := p_importacion_id;
  v_nuevos int := 0;
  v_actualizados int := 0;
  v_omitidas int := 0;
  v_codigos text[];
  c record;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador de Auditoría puede importar el export de Sytex.' using errcode = '42501';
  end if;

  if v_id is null then
    insert into importaciones (ejecutado_por, total_filas, sin_cambios)
    values (auth.uid(), coalesce(p_total_filas, 0), coalesce(p_sin_cambios, 0))
    returning id into v_id;
  elsif not exists (select 1 from importaciones where id = v_id and ejecutado_por = auth.uid()) then
    raise exception 'La importación indicada no existe.' using errcode = '22023';
  end if;

  create temp table if not exists _lote (
    codigo text primary key, plantilla text, familia text, proyecto text, tarea text, estado text,
    enviado timestamptz, aprobado timestamptz, cancelado timestamptz, revisado_por text, aprobado_por text,
    estado_previo text, tarea_previa text, existia boolean
  ) on commit drop;
  truncate _lote;

  insert into _lote
  select distinct on (r.codigo)
    btrim(r.codigo), r.plantilla, pl.bloque, r.proyecto, nullif(btrim(r.tarea), ''), r."estadoSytex",
    case when r."enviadoEl" is null then null else to_timestamp(r."enviadoEl" / 1000.0) end,
    case when r."aprobadoEl" is null then null else to_timestamp(r."aprobadoEl" / 1000.0) end,
    case when r."canceladoEl" is null then null else to_timestamp(r."canceladoEl" / 1000.0) end,
    nullif(btrim(r."revisadoPor"), ''), nullif(btrim(r."aprobadoPor"), ''),
    f.estado_sytex, f.tarea, f.codigo is not null
  from jsonb_to_recordset(coalesce(p_filas, '[]'::jsonb)) as r(
    codigo text, plantilla text, familia text, proyecto text, tarea text,
    "estadoSytex" text, "enviadoEl" bigint, "aprobadoEl" bigint, "canceladoEl" bigint,
    "revisadoPor" text, "aprobadoPor" text
  )
  join plantillas pl on pl.plantilla = r.plantilla and pl.activa
  left join formularios f on f.codigo = btrim(r.codigo)
  where r.codigo is not null and btrim(r.codigo) <> ''
    and r."estadoSytex" in ('Enviado', 'Aprobado', 'Cancelado');

  v_omitidas := jsonb_array_length(coalesce(p_filas, '[]'::jsonb)) - (select count(*) from _lote);

  insert into formularios (codigo, plantilla, familia, proyecto, tarea, estado_sytex,
                           enviado_el, aprobado_el, cancelado_el, revisado_por, aprobado_por, actualizado_en)
  select codigo, plantilla, familia, proyecto, tarea, estado, enviado, aprobado, cancelado, revisado_por, aprobado_por, now()
  from _lote
  on conflict (codigo) do update set
    plantilla = excluded.plantilla, familia = excluded.familia, proyecto = excluded.proyecto,
    tarea = excluded.tarea, estado_sytex = excluded.estado_sytex, enviado_el = excluded.enviado_el,
    aprobado_el = excluded.aprobado_el, cancelado_el = excluded.cancelado_el,
    revisado_por = excluded.revisado_por, aprobado_por = excluded.aprobado_por, actualizado_en = now();

  select count(*) filter (where not existia), count(*) filter (where existia)
    into v_nuevos, v_actualizados from _lote;

  insert into formulario_cambios (codigo, estado_anterior, estado_nuevo, cerrado_por, importacion_id)
  select codigo, estado_previo, estado, coalesce(revisado_por, aprobado_por), v_id
  from _lote where existia and estado_previo is distinct from estado;

  -- Cambio de resultado de un formulario principal con corrección.
  for c in
    select l.codigo, l.tarea, l.estado_previo, l.estado, p.plantilla_correccion
    from _lote l join plantillas p on p.plantilla = l.plantilla and p.tipo = 'principal'
    where l.existia and l.estado_previo in ('Aprobado', 'Cancelado') and l.estado in ('Aprobado', 'Cancelado')
      and l.estado_previo <> l.estado and p.plantilla_correccion is not null
  loop
    if c.estado = 'Aprobado' then
      perform _alertar('eliminar_correccion', c.codigo, c.tarea, null,
        format('%s pasó de Cancelado a Aprobado: hay que eliminar la corrección "%s" de la tarea %s.',
          c.codigo, c.plantilla_correccion, coalesce(c.tarea, '(sin tarea)')));
    else
      perform _alertar('generar_correccion', c.codigo, c.tarea, null,
        format('%s pasó de Aprobado a Cancelado: hay que generar la corrección "%s" en la tarea %s.',
          c.codigo, c.plantilla_correccion, coalesce(c.tarea, '(sin tarea)')));
    end if;
  end loop;

  select array_agg(codigo) into v_codigos from _lote;
  if v_codigos is not null then
    perform _procesar_codigos(v_codigos);
  end if;
  -- Si un formulario cambió de tarea en Sytex, la tarea donde estaba también
  -- se vuelve a revisar (su alerta de estructura puede haberse resuelto).
  for c in select distinct tarea_previa from _lote
           where existia and tarea_previa is not null and tarea_previa is distinct from tarea
  loop
    perform _revisar_tarea(c.tarea_previa);
  end loop;

  update importaciones
     set nuevos = nuevos + v_nuevos, actualizados = actualizados + v_actualizados, omitidas = omitidas + v_omitidas
   where id = v_id;

  return jsonb_build_object('importacionId', v_id, 'nuevos', v_nuevos, 'actualizados', v_actualizados, 'omitidas', v_omitidas);
end;
$$;

-- --- Asignar formularios (uno o varios paquetes en una sola operación) ---
-- p_reparto: [{"auditorId": "...", "codigos": ["FO-..."]}, ...]
create or replace function public.asignar_formularios(p_reparto jsonb, p_tipo text default 'auditoria', p_nota text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_paquete uuid;
  v_paquetes uuid[] := '{}';
  v_codigos text[];
  v_malos text;
  v_total int := 0;
begin
  if not puede_asignar_auditoria() then
    raise exception 'Solo un coordinador o el apoyo de asignaciones puede asignar.' using errcode = '42501';
  end if;
  if p_tipo not in ('auditoria', 'revision') then
    raise exception 'Tipo de asignación inválido.' using errcode = '22023';
  end if;

  for r in select (x ->> 'auditorId')::uuid as auditor_id, x -> 'codigos' as codigos
           from jsonb_array_elements(coalesce(p_reparto, '[]'::jsonb)) x
  loop
    select coalesce(array_agg(distinct btrim(c)), '{}') into v_codigos
    from jsonb_array_elements_text(r.codigos) c where btrim(c) <> '';
    if cardinality(v_codigos) = 0 then
      continue;
    end if;
    if not exists (select 1 from colaboradores where id = r.auditor_id and activo and permiso_auditor) then
      raise exception 'El auditor elegido no está activo o no tiene permiso de auditor.' using errcode = '22023';
    end if;

    -- Solo formularios principales; para auditoría en "Enviado", para revisión ya cerrados.
    select string_agg(c, ', ') into v_malos
    from unnest(v_codigos) c
    where not exists (
      select 1 from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'principal'
      where f.codigo = c
        and ((p_tipo = 'auditoria' and f.estado_sytex = 'Enviado')
          or (p_tipo = 'revision' and f.estado_sytex in ('Aprobado', 'Cancelado')))
    );
    if v_malos is not null then
      raise exception '%', case when p_tipo = 'auditoria'
        then 'Solo se asignan formularios principales en estado Enviado. Revisa: ' || v_malos
        else 'La revisión de auditoría es para formularios principales ya Aprobados o Cancelados. Revisa: ' || v_malos end
        using errcode = '22023';
    end if;

    select string_agg(a.codigo || ' (' || c.nombre || ')', ', ') into v_malos
    from asignaciones a join colaboradores c on c.id = a.auditor_id
    where a.codigo = any (v_codigos) and a.tipo = p_tipo
      and a.estado in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex');
    if v_malos is not null then
      raise exception 'Ya están asignados: %', v_malos using errcode = '23505';
    end if;

    insert into paquetes (auditor_id, tipo, bloque, nota, creado_por)
    values (r.auditor_id, p_tipo,
      (select case when count(distinct f.familia) = 1 then min(f.familia) end from formularios f where f.codigo = any (v_codigos)),
      nullif(btrim(coalesce(p_nota, '')), ''), auth.uid())
    returning id into v_paquete;

    insert into asignaciones (paquete_id, codigo, auditor_id, tipo, asignado_por, estado_al_asignar)
    select v_paquete, f.codigo, r.auditor_id, p_tipo, auth.uid(),
           case when p_tipo = 'revision' then f.estado_sytex end
    from formularios f where f.codigo = any (v_codigos);

    v_paquetes := v_paquetes || v_paquete;
    v_total := v_total + cardinality(v_codigos);
  end loop;

  if cardinality(v_paquetes) = 0 then
    raise exception 'No hay formularios para asignar.' using errcode = '22023';
  end if;
  return jsonb_build_object('paquetes', to_jsonb(v_paquetes), 'formularios', v_total);
end;
$$;

-- --- Reasignar (el tiempo de revisión vuelve a cero) ---
create or replace function public.reasignar_asignaciones(p_ids uuid[], p_nuevo_auditor uuid, p_motivo text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  a record;
  v_paquete uuid;
  v_nueva uuid;
  v_tipo text;
begin
  if not puede_asignar_auditoria() then
    raise exception 'Solo un coordinador o el apoyo de asignaciones puede reasignar.' using errcode = '42501';
  end if;
  if not exists (select 1 from colaboradores where id = p_nuevo_auditor and activo and permiso_auditor) then
    raise exception 'El auditor elegido no está activo o no tiene permiso de auditor.' using errcode = '22023';
  end if;
  if (select count(distinct tipo) from asignaciones where id = any (p_ids)) > 1 then
    raise exception 'Reasigna auditorías y revisiones por separado.' using errcode = '22023';
  end if;

  for a in
    select x.*, p.creado_por from asignaciones x join paquetes p on p.id = x.paquete_id
    where x.id = any (p_ids) order by x.codigo for update of x
  loop
    if a.estado not in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex') then
      raise exception 'El formulario % ya no está pendiente.', a.codigo using errcode = '22023';
    end if;
    if not es_coordinador_auditoria() and a.creado_por <> auth.uid() then
      raise exception 'Solo puedes reasignar formularios de paquetes que tú creaste (%).', a.codigo using errcode = '42501';
    end if;
    if a.auditor_id = p_nuevo_auditor then
      raise exception '% ya está asignado a esa persona.', a.codigo using errcode = '22023';
    end if;
    if v_paquete is null then
      v_tipo := a.tipo;
      insert into paquetes (auditor_id, tipo, bloque, nota, creado_por)
      values (p_nuevo_auditor, a.tipo, (select familia from formularios where codigo = a.codigo),
              'Reasignación' || coalesce(': ' || nullif(btrim(p_motivo), ''), ''), auth.uid())
      returning id into v_paquete;
    end if;
    update asignaciones set estado = 'reasignada', cerrado_en = now(), motivo = nullif(btrim(coalesce(p_motivo, '')), '')
     where id = a.id;
    insert into asignaciones (paquete_id, codigo, auditor_id, tipo, asignado_por, estado_al_asignar, comentario)
    values (v_paquete, a.codigo, p_nuevo_auditor, a.tipo, auth.uid(), a.estado_al_asignar,
            case when a.tipo = 'revision' then a.comentario end)
    returning id into v_nueva;
    update asignaciones set reasignada_a = v_nueva where id = a.id;
    update alertas set estado = 'resuelta', resuelta_en = now(), resuelta_por = auth.uid(), resolucion = 'Se reasignó el formulario.'
     where estado = 'abierta' and tipo = 'no_auditable' and asignacion_id = a.id;
  end loop;

  if v_paquete is null then
    raise exception 'No hay formularios para reasignar.' using errcode = '22023';
  end if;
  return v_paquete;
end;
$$;

-- --- Devolver a la bandeja ---
create or replace function public.devolver_asignaciones(p_ids uuid[], p_motivo text default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  a record;
  n int := 0;
begin
  if not puede_asignar_auditoria() then
    raise exception 'Solo un coordinador o el apoyo de asignaciones puede devolver formularios.' using errcode = '42501';
  end if;
  for a in
    select x.*, p.creado_por from asignaciones x join paquetes p on p.id = x.paquete_id
    where x.id = any (p_ids) for update of x
  loop
    if a.estado not in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex') then
      raise exception 'El formulario % ya no está pendiente.', a.codigo using errcode = '22023';
    end if;
    if not es_coordinador_auditoria() and a.creado_por <> auth.uid() then
      raise exception 'Solo puedes devolver formularios de paquetes que tú creaste (%).', a.codigo using errcode = '42501';
    end if;
    update asignaciones set estado = 'devuelta', cerrado_en = now(), motivo = nullif(btrim(coalesce(p_motivo, '')), '')
     where id = a.id;
    update alertas set estado = 'resuelta', resuelta_en = now(), resuelta_por = auth.uid(), resolucion = 'Se devolvió a la bandeja.'
     where estado = 'abierta' and tipo = 'no_auditable' and asignacion_id = a.id;
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- --- "No auditable" (auditor) y su resolución (coordinador) ---
create or replace function public.marcar_no_auditable(p_asignacion uuid, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare
  a asignaciones;
begin
  select * into a from asignaciones where id = p_asignacion for update;
  if a.id is null or a.auditor_id <> auth.uid() or not es_auditor() then
    raise exception 'Solo el auditor asignado puede marcarlo como no auditable.' using errcode = '42501';
  end if;
  if a.tipo <> 'auditoria' or a.estado <> 'pendiente' then
    raise exception 'Solo se puede marcar una auditoría pendiente.' using errcode = '22023';
  end if;
  if p_motivo is null or btrim(p_motivo) = '' then
    raise exception 'Explica por qué no es auditable.' using errcode = '22023';
  end if;
  update asignaciones set estado = 'no_auditable_solicitada', comentario = btrim(p_motivo), respuesta_coordinador = null
   where id = p_asignacion;
  perform _alertar('no_auditable', a.codigo, (select tarea from formularios where codigo = a.codigo), a.id,
    format('%s marcó %s como no auditable: %s', (select nombre from colaboradores where id = a.auditor_id), a.codigo, btrim(p_motivo)));
end;
$$;

create or replace function public.resolver_no_auditable(p_asignacion uuid, p_confirmar boolean, p_respuesta text)
returns void language plpgsql security definer set search_path = public as $$
declare
  a asignaciones;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede resolver un "no auditable".' using errcode = '42501';
  end if;
  select * into a from asignaciones where id = p_asignacion for update;
  if a.id is null or a.estado <> 'no_auditable_solicitada' then
    raise exception 'Ese formulario no tiene una solicitud de "no auditable" pendiente.' using errcode = '22023';
  end if;
  if not p_confirmar and (p_respuesta is null or btrim(p_respuesta) = '') then
    raise exception 'Indica la solución para que el auditor pueda cerrar la auditoría.' using errcode = '22023';
  end if;
  update asignaciones
     set estado = case when p_confirmar then 'no_auditable' else 'pendiente' end,
         cerrado_en = case when p_confirmar then now() end,
         respuesta_coordinador = nullif(btrim(coalesce(p_respuesta, '')), '')
   where id = p_asignacion;
  update alertas
     set estado = 'resuelta', resuelta_en = now(), resuelta_por = auth.uid(),
         resolucion = case when p_confirmar then 'Confirmado como no auditable.' else 'Solución enviada al auditor.' end
           || coalesce(' ' || nullif(btrim(p_respuesta), ''), '')
   where estado = 'abierta' and tipo = 'no_auditable' and asignacion_id = p_asignacion;
end;
$$;

-- --- Revisión de auditoría (auditor) ---
create or replace function public.iniciar_revision(p_asignacion uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  a asignaciones;
begin
  select * into a from asignaciones where id = p_asignacion for update;
  if a.id is null or a.auditor_id <> auth.uid() then
    raise exception 'Solo el auditor asignado puede iniciar la revisión.' using errcode = '42501';
  end if;
  if a.tipo <> 'revision' or a.estado <> 'pendiente' then
    raise exception 'Esa revisión no está pendiente.' using errcode = '22023';
  end if;
  if a.iniciado_en is null then
    update asignaciones set iniciado_en = now() where id = p_asignacion;
  end if;
end;
$$;

create or replace function public.responder_revision(p_asignacion uuid, p_resultado text, p_comentario text)
returns text language plpgsql security definer set search_path = public as $$
declare
  a asignaciones;
  v_actual text;
  v_estado text;
begin
  select * into a from asignaciones where id = p_asignacion for update;
  if a.id is null or a.auditor_id <> auth.uid() then
    raise exception 'Solo el auditor asignado puede responder la revisión.' using errcode = '42501';
  end if;
  if a.tipo <> 'revision' or a.estado <> 'pendiente' then
    raise exception 'Esa revisión no está pendiente.' using errcode = '22023';
  end if;
  if p_resultado not in ('mantiene', 'cambia') then
    raise exception 'Indica si el resultado se mantiene o cambia.' using errcode = '22023';
  end if;
  if p_comentario is null or btrim(p_comentario) = '' then
    raise exception 'Deja un comentario con lo que encontraste.' using errcode = '22023';
  end if;
  select estado_sytex into v_actual from formularios where codigo = a.codigo;
  -- "Cambia": queda esperando que el próximo import confirme el nuevo
  -- resultado en Sytex (salvo que ya se vea cambiado).
  v_estado := case
    when p_resultado = 'mantiene' then 'completada'
    when v_actual <> a.estado_al_asignar then 'completada'
    else 'esperando_sytex' end;
  update asignaciones
     set estado = v_estado, resultado_revision = p_resultado, comentario = btrim(p_comentario),
         iniciado_en = coalesce(iniciado_en, now()),
         cerrado_en = case when v_estado = 'completada' then now() end
   where id = p_asignacion;
  return v_estado;
end;
$$;

-- --- Alertas y plantillas (coordinador) ---
create or replace function public.resolver_alerta(p_alerta uuid, p_resolucion text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede resolver alertas.' using errcode = '42501';
  end if;
  if exists (select 1 from alertas where id = p_alerta and tipo = 'no_auditable' and estado = 'abierta') then
    raise exception 'Los "no auditable" se resuelven confirmando o respondiendo al auditor.' using errcode = '22023';
  end if;
  update alertas
     set estado = 'resuelta', resuelta_en = now(), resuelta_por = auth.uid(),
         resolucion = coalesce(nullif(btrim(p_resolucion), ''), 'Resuelta')
   where id = p_alerta and estado = 'abierta';
  if not found then
    raise exception 'La alerta no existe o ya estaba resuelta.' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.actualizar_sla_plantilla(p_plantilla text, p_sla_minutos int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede cambiar los tiempos por plantilla.' using errcode = '42501';
  end if;
  update plantillas set sla_minutos = p_sla_minutos, actualizado_en = now()
   where plantilla = p_plantilla and tipo = 'principal';
  if not found then
    raise exception 'Plantilla principal no encontrada.' using errcode = '22023';
  end if;
end;
$$;

-- --- Lecturas agregadas para coordinador y apoyo ---
-- El apoyo solo ve el detalle de sus paquetes (RLS), pero para asignar bien
-- necesita saber qué formularios ya están tomados y cuánta carga tiene cada
-- auditor. Estas dos funciones exponen solo eso.
create or replace function public.codigos_asignados()
returns setof text language sql stable security definer set search_path = public as $$
  select a.codigo from asignaciones a
  where puede_asignar_auditoria() and a.tipo = 'auditoria'
    and a.estado in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex');
$$;

create or replace function public.carga_auditores(p_desde timestamptz)
returns table (auditor_id uuid, pendientes int, revisiones int, minutos_pendientes int, cerradas int, atrasadas int)
language sql stable security definer set search_path = public as $$
  select c.id,
    count(*) filter (where a.tipo = 'auditoria' and a.estado in ('pendiente', 'no_auditable_solicitada'))::int,
    count(*) filter (where a.tipo = 'revision' and a.estado in ('pendiente', 'esperando_sytex'))::int,
    coalesce(sum(p.sla_minutos) filter (where a.tipo = 'auditoria' and a.estado in ('pendiente', 'no_auditable_solicitada')), 0)::int,
    count(*) filter (where a.estado = 'completada' and a.cerrado_en >= p_desde)::int,
    count(*) filter (where a.tipo = 'auditoria' and a.estado = 'pendiente' and p.sla_minutos is not null
                     and a.asignado_en < now() - make_interval(mins => p.sla_minutos))::int
  from colaboradores c
  left join asignaciones a on a.auditor_id = c.id
  left join formularios f on f.codigo = a.codigo
  left join plantillas p on p.plantilla = f.plantilla
  where puede_asignar_auditoria() and c.activo and c.permiso_auditor
  group by c.id;
$$;
