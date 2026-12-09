-- 0007 — Solicitudes del colaborador a la coordinación: pedir ayuda,
-- reportar un bloqueo o falla y avisar una ausencia (política de novedades).
--
-- * novedades: una por solicitud. Estados: abierta → en_atencion → cerrada.
--   ultima_actualizacion = la última vez que el colaborador dio noticias: un
--   bloqueo abierto debe actualizarse cada 30 minutos.
-- * novedad_mensajes: la conversación de cada solicitud.
--
-- Las ve el colaborador que la creó y los coordinadores de Auditoría.
-- Se puede correr más de una vez.

create table if not exists public.novedades (
  id                   uuid primary key default gen_random_uuid(),
  colaborador_id       uuid not null references public.colaboradores(id),
  tipo                 text not null check (tipo in ('ayuda', 'bloqueo', 'ausencia')),
  codigo               text,
  detalle              text not null,
  regreso_estimado     timestamptz,
  estado               text not null default 'abierta' check (estado in ('abierta', 'en_atencion', 'cerrada')),
  creada_en            timestamptz not null default now(),
  ultima_actualizacion timestamptz not null default now(),
  atendida_por         uuid references public.colaboradores(id),
  atendida_en          timestamptz,
  cerrada_por          uuid references public.colaboradores(id),
  cerrada_en           timestamptz,
  cierre               text
);
create index if not exists novedades_abiertas on public.novedades (estado, creada_en) where estado <> 'cerrada';
create index if not exists novedades_colaborador on public.novedades (colaborador_id, creada_en desc);

create table if not exists public.novedad_mensajes (
  id          uuid primary key default gen_random_uuid(),
  novedad_id  uuid not null references public.novedades(id) on delete cascade,
  autor_id    uuid not null references public.colaboradores(id),
  texto       text not null,
  creado_en   timestamptz not null default now()
);
create index if not exists novedad_mensajes_novedad on public.novedad_mensajes (novedad_id, creado_en);

alter table public.novedades enable row level security;
alter table public.novedad_mensajes enable row level security;

drop policy if exists "novedades_select" on public.novedades;
create policy "novedades_select" on public.novedades for select
  using (colaborador_id = auth.uid() or es_coordinador_auditoria());
drop policy if exists "novedades_sin_escritura_directa" on public.novedades;
create policy "novedades_sin_escritura_directa" on public.novedades for all using (false) with check (false);

drop policy if exists "novedad_mensajes_select" on public.novedad_mensajes;
create policy "novedad_mensajes_select" on public.novedad_mensajes for select
  using (exists (select 1 from public.novedades n
                 where n.id = novedad_id and (n.colaborador_id = auth.uid() or es_coordinador_auditoria())));
drop policy if exists "novedad_mensajes_sin_escritura_directa" on public.novedad_mensajes;
create policy "novedad_mensajes_sin_escritura_directa" on public.novedad_mensajes for all using (false) with check (false);

do $$
declare
  t text;
begin
  foreach t in array array['novedades', 'novedad_mensajes'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- --- Funciones ---

create or replace function public.crear_novedad(p_tipo text, p_detalle text, p_codigo text default null,
                                               p_regreso_estimado timestamptz default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if not colaborador_activo() then
    raise exception 'Tu usuario no está activo.' using errcode = '42501';
  end if;
  if p_tipo is null or p_tipo not in ('ayuda', 'bloqueo', 'ausencia') then
    raise exception 'Tipo de solicitud inválido.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_detalle, '')), '') is null then
    raise exception 'Cuéntale a la coordinación qué pasa.' using errcode = '22023';
  end if;
  if p_regreso_estimado is not null and p_regreso_estimado < now() then
    raise exception 'La hora de regreso ya pasó.' using errcode = '22023';
  end if;
  insert into novedades (colaborador_id, tipo, codigo, detalle, regreso_estimado)
  values (auth.uid(), p_tipo, nullif(upper(btrim(coalesce(p_codigo, ''))), ''), btrim(p_detalle),
          case when p_tipo = 'ausencia' then p_regreso_estimado end)
  returning id into v_id;
  return v_id;
end;
$$;

-- Mensaje en la conversación. Si escribe el colaborador cuenta como
-- actualización; si escribe un coordinador, la solicitud pasa a "en atención".
create or replace function public.comentar_novedad(p_novedad uuid, p_texto text)
returns void language plpgsql security definer set search_path = public as $$
declare
  n novedades%rowtype;
  v_es_dueno boolean;
begin
  select * into n from novedades where id = p_novedad for update;
  if not found then
    raise exception 'Solicitud no encontrada.' using errcode = '22023';
  end if;
  v_es_dueno := n.colaborador_id = auth.uid();
  if not (v_es_dueno or es_coordinador_auditoria()) then
    raise exception 'No puedes escribir en esta solicitud.' using errcode = '42501';
  end if;
  if n.estado = 'cerrada' then
    raise exception 'La solicitud ya está cerrada.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_texto, '')), '') is null then
    raise exception 'Escribe un mensaje.' using errcode = '22023';
  end if;
  insert into novedad_mensajes (novedad_id, autor_id, texto) values (p_novedad, auth.uid(), btrim(p_texto));
  if v_es_dueno then
    update novedades set ultima_actualizacion = now() where id = p_novedad;
  else
    update novedades set estado = 'en_atencion',
      atendida_por = coalesce(atendida_por, auth.uid()), atendida_en = coalesce(atendida_en, now())
    where id = p_novedad;
  end if;
end;
$$;

create or replace function public.atender_novedad(p_novedad uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo la coordinación atiende solicitudes.' using errcode = '42501';
  end if;
  update novedades set estado = 'en_atencion',
    atendida_por = coalesce(atendida_por, auth.uid()), atendida_en = coalesce(atendida_en, now())
  where id = p_novedad and estado = 'abierta';
  if not found and not exists (select 1 from novedades where id = p_novedad) then
    raise exception 'Solicitud no encontrada.' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.cerrar_novedad(p_novedad uuid, p_cierre text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  n novedades%rowtype;
begin
  select * into n from novedades where id = p_novedad for update;
  if not found then
    raise exception 'Solicitud no encontrada.' using errcode = '22023';
  end if;
  if not (n.colaborador_id = auth.uid() or es_coordinador_auditoria()) then
    raise exception 'No puedes cerrar esta solicitud.' using errcode = '42501';
  end if;
  if n.estado = 'cerrada' then
    return;
  end if;
  update novedades set estado = 'cerrada', cerrada_por = auth.uid(), cerrada_en = now(),
    cierre = nullif(btrim(coalesce(p_cierre, '')), '')
  where id = p_novedad;
end;
$$;
