-- 0017: fotos en novedades y solicitudes de ayuda.
--
-- Las fotos (capturas o fotos descargadas de Sytex, normalmente < 200 KB) se
-- guardan en Supabase Storage, en el bucket privado "evidencias", bajo
-- "<id de la novedad>/<archivo>". Son temporales: se borran cuando la
-- solicitud se cierra (descartada o escalada) o, a más tardar, al mes. El
-- registro de la solicitud y su conversación se conservan; de cada foto queda
-- la fila en novedad_fotos con su fecha de borrado.
--
-- Postgres no puede borrar archivos de Storage por su cuenta: el tablero los
-- borra (al cerrar la solicitud y con una limpieza que corre al abrir el
-- panel de la coordinación) y luego lo marca aquí con marcar_fotos_borradas.

create table if not exists public.novedad_fotos (
  id uuid primary key default gen_random_uuid(),
  novedad_id uuid not null references public.novedades (id) on delete cascade,
  ruta text not null unique,          -- dentro del bucket "evidencias"
  bytes int not null check (bytes > 0),
  subida_por uuid not null references auth.users (id),
  creada_en timestamptz not null default now(),
  borrada_en timestamptz
);
create index if not exists novedad_fotos_novedad on public.novedad_fotos (novedad_id);

alter table public.novedad_fotos enable row level security;
drop policy if exists "novedad_fotos_select" on public.novedad_fotos;
-- Las ve quien ve la solicitud (la subconsulta aplica los permisos de novedades).
create policy "novedad_fotos_select" on public.novedad_fotos for select
  using (exists (select 1 from public.novedades n where n.id = novedad_id));
drop policy if exists "novedad_fotos_sin_escritura_directa" on public.novedad_fotos;
create policy "novedad_fotos_sin_escritura_directa" on public.novedad_fotos for all using (false) with check (false);

-- Máximo de fotos por solicitud y tamaño máximo de cada una (el tablero las achica antes de subirlas).
create or replace function public._limite_fotos() returns int language sql immutable as $$ select 6 $$;
create or replace function public._max_bytes_foto() returns int language sql immutable as $$ select 400 * 1024 $$;

create or replace function public.registrar_foto(p_novedad uuid, p_ruta text, p_bytes int)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  n novedades%rowtype;
  v_id uuid;
begin
  select * into n from novedades where id = p_novedad;
  if not found then
    raise exception 'Solicitud no encontrada.' using errcode = '22023';
  end if;
  if not (n.colaborador_id = auth.uid() or es_coordinador_auditoria()) then
    raise exception 'Solo quien creó la solicitud o la coordinación pueden agregar fotos.' using errcode = '42501';
  end if;
  if n.estado = 'cerrada' then
    raise exception 'La solicitud ya está cerrada.' using errcode = '22023';
  end if;
  if n.tipo not in ('ayuda', 'novedad') then
    raise exception 'Solo las ayudas y las novedades llevan fotos.' using errcode = '22023';
  end if;
  if p_ruta is null or p_ruta not like p_novedad::text || '/%' or p_ruta like '%..%' then
    raise exception 'Ruta de foto inválida.' using errcode = '22023';
  end if;
  if p_bytes is null or p_bytes <= 0 or p_bytes > _max_bytes_foto() then
    raise exception 'La foto pesa demasiado (máximo % KB).', _max_bytes_foto() / 1024 using errcode = '22023';
  end if;
  if (select count(*) from novedad_fotos where novedad_id = p_novedad) >= _limite_fotos() then
    raise exception 'Máximo % fotos por solicitud.', _limite_fotos() using errcode = '22023';
  end if;
  insert into novedad_fotos (novedad_id, ruta, bytes, subida_por) values (p_novedad, p_ruta, p_bytes, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- Fotos que ya deben borrarse: de solicitudes cerradas, o con más de un mes.
-- La coordinación recibe todas; cada colaborador, las suyas.
create or replace function public.fotos_por_borrar()
returns table (ruta text) language sql stable security definer set search_path = public as $$
  select f.ruta
  from novedad_fotos f join novedades n on n.id = f.novedad_id
  where f.borrada_en is null
    and (n.estado = 'cerrada' or f.creada_en < now() - interval '30 days')
    and (es_coordinador_auditoria() or n.colaborador_id = auth.uid())
  order by f.creada_en
  limit 500;
$$;

create or replace function public.marcar_fotos_borradas(p_rutas text[])
returns int language plpgsql security definer set search_path = public as $$
declare
  v int;
begin
  update novedad_fotos f set borrada_en = now()
    from novedades n
   where n.id = f.novedad_id and f.ruta = any (coalesce(p_rutas, '{}')) and f.borrada_en is null
     and (n.estado = 'cerrada' or f.creada_en < now() - interval '30 days')
     and (es_coordinador_auditoria() or n.colaborador_id = auth.uid());
  get diagnostics v = row_count;
  return v;
end;
$$;

revoke all on function public.registrar_foto(uuid, text, int) from public, anon;
revoke all on function public.fotos_por_borrar() from public, anon;
revoke all on function public.marcar_fotos_borradas(text[]) from public, anon;
grant execute on function public.registrar_foto(uuid, text, int) to authenticated;
grant execute on function public.fotos_por_borrar() to authenticated;
grant execute on function public.marcar_fotos_borradas(text[]) to authenticated;

-- --- Storage (solo existe en Supabase; las pruebas locales y el entorno de prueba no lo tienen) ---
do $storage$
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('evidencias', 'evidencias', false, 409600, array['image/jpeg', 'image/png', 'image/webp'])
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

  execute 'drop policy if exists "evidencias_subir" on storage.objects';
  execute $p$create policy "evidencias_subir" on storage.objects for insert to authenticated
    with check (bucket_id = 'evidencias' and exists (
      select 1 from public.novedades n
       where n.id::text = (storage.foldername(name))[1] and n.estado <> 'cerrada' and n.tipo in ('ayuda', 'novedad')
         and (n.colaborador_id = auth.uid() or public.es_coordinador_auditoria())))$p$;

  execute 'drop policy if exists "evidencias_ver" on storage.objects';
  execute $p$create policy "evidencias_ver" on storage.objects for select to authenticated
    using (bucket_id = 'evidencias' and exists (
      select 1 from public.novedades n where n.id::text = (storage.foldername(name))[1]))$p$;

  execute 'drop policy if exists "evidencias_borrar" on storage.objects';
  execute $p$create policy "evidencias_borrar" on storage.objects for delete to authenticated
    using (bucket_id = 'evidencias' and exists (
      select 1 from public.novedades n
       where n.id::text = (storage.foldername(name))[1]
         and (n.colaborador_id = auth.uid() or public.es_coordinador_auditoria())))$p$;
end
$storage$;
