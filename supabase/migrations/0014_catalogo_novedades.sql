-- 0014: tipos de novedad editables y código obligatorio al pedir ayuda.
--
-- * categorias_novedad: la lista de tipos de novedad (categoría + subcategoría
--   + descripción) deja de estar fija en el código. La coordinación la
--   amplía o ajusta en Configuración → Novedades; una subcategoría que ya no
--   aplica se desactiva (no se borra, para no romper el histórico).
-- * crear_novedad valida contra esa lista y exige el código del formulario
--   también al pedir ayuda.

create table if not exists public.categorias_novedad (
  id uuid primary key default gen_random_uuid(),
  categoria text not null,          -- clave: proceso_constructivo, sst, …
  categoria_texto text not null,    -- como se muestra
  subcategoria text not null,
  descripcion text,
  activo boolean not null default true,
  orden int not null default 0,
  actualizado_en timestamptz not null default now(),
  actualizado_por uuid references auth.users (id),
  unique (categoria, subcategoria)
);

insert into public.categorias_novedad (categoria, categoria_texto, subcategoria, orden) values
  ('proceso_constructivo', 'Proceso constructivo', 'Incumplimiento de parámetros técnicos', 10),
  ('proceso_constructivo', 'Proceso constructivo', 'Falla o daño en Planta Externa', 20),
  ('proceso_constructivo', 'Proceso constructivo', 'Mala instalación / Reserva deficiente', 30),
  ('proceso_constructivo', 'Proceso constructivo', 'Evidencia fotográfica incompleta / borrosa', 40),
  ('proceso_constructivo', 'Proceso constructivo', 'Novedad de Simazo / Inventario', 50),
  ('sst', 'SST (Seguridad y Salud en el Trabajo)', 'Riesgo eléctrico sin mitigación', 10),
  ('sst', 'SST (Seguridad y Salud en el Trabajo)', 'Riesgo de caída / Trabajo en alturas', 20),
  ('sst', 'SST (Seguridad y Salud en el Trabajo)', 'EPP faltantes o en mal estado', 30),
  ('sst', 'SST (Seguridad y Salud en el Trabajo)', 'Falta de señalización / delimitación vial', 40),
  ('sst', 'SST (Seguridad y Salud en el Trabajo)', 'Condición insegura crítica en poste', 50)
on conflict (categoria, subcategoria) do nothing;

-- Las categorías ya no son una lista fija: se validan contra la tabla al crear.
alter table public.novedades drop constraint if exists novedades_categoria_check;

alter table public.categorias_novedad enable row level security;
drop policy if exists "categorias_novedad_select" on public.categorias_novedad;
create policy "categorias_novedad_select" on public.categorias_novedad for select using (colaborador_activo());
drop policy if exists "categorias_novedad_sin_escritura_directa" on public.categorias_novedad;
create policy "categorias_novedad_sin_escritura_directa" on public.categorias_novedad for all using (false) with check (false);

-- Crea o edita una subcategoría. p_categoria es el nombre visible de la
-- categoría: si ya existe se reutiliza su clave; si es nueva, se crea.
create or replace function public.guardar_categoria_novedad(
  p_id uuid, p_categoria text, p_subcategoria text, p_descripcion text default null,
  p_activo boolean default true, p_orden int default null
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_texto text := nullif(btrim(coalesce(p_categoria, '')), '');
  v_sub text := nullif(btrim(coalesce(p_subcategoria, '')), '');
  v_clave text;
  v_id uuid;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede cambiar los tipos de novedad.' using errcode = '42501';
  end if;
  if v_texto is null or v_sub is null then
    raise exception 'Indica la categoría y el nombre del tipo de novedad.' using errcode = '22023';
  end if;
  if length(v_sub) > 120 or length(v_texto) > 80 or length(coalesce(p_descripcion, '')) > 500 then
    raise exception 'El texto es demasiado largo.' using errcode = '22023';
  end if;
  select categoria into v_clave from categorias_novedad where lower(categoria_texto) = lower(v_texto) limit 1;
  if v_clave is null then
    v_clave := trim(both '_' from regexp_replace(lower(translate(v_texto, 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunaeiouun')), '[^a-z0-9]+', '_', 'g'));
    if v_clave = '' then
      raise exception 'Nombre de categoría inválido.' using errcode = '22023';
    end if;
  end if;
  if p_id is null then
    insert into categorias_novedad (categoria, categoria_texto, subcategoria, descripcion, activo, orden, actualizado_por)
    values (v_clave, v_texto, v_sub, nullif(btrim(coalesce(p_descripcion, '')), ''), coalesce(p_activo, true),
            coalesce(p_orden, (select coalesce(max(orden), 0) + 10 from categorias_novedad where categoria = v_clave)), auth.uid())
    returning id into v_id;
  else
    update categorias_novedad
       set categoria = v_clave, categoria_texto = v_texto, subcategoria = v_sub,
           descripcion = nullif(btrim(coalesce(p_descripcion, '')), ''), activo = coalesce(p_activo, activo),
           orden = coalesce(p_orden, orden), actualizado_en = now(), actualizado_por = auth.uid()
     where id = p_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Tipo de novedad no encontrado.' using errcode = 'P0002';
    end if;
  end if;
  -- Mantiene el mismo texto de categoría en todas sus filas.
  update categorias_novedad set categoria_texto = v_texto where categoria = v_clave and categoria_texto <> v_texto;
  return v_id;
exception when unique_violation then
  raise exception 'Ya existe "%" en esa categoría.', v_sub using errcode = '23505';
end;
$$;

revoke all on function public.guardar_categoria_novedad(uuid, text, text, text, boolean, int) from public, anon;
grant execute on function public.guardar_categoria_novedad(uuid, text, text, text, boolean, int) to authenticated;

create or replace function public.crear_novedad(p_tipo text, p_detalle text, p_codigo text default null,
                                               p_regreso_estimado timestamptz default null,
                                               p_categoria text default null, p_subcategoria text default null,
                                               p_enlace text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_codigo text := nullif(upper(btrim(coalesce(p_codigo, ''))), '');
  v_enlace text := nullif(btrim(coalesce(p_enlace, '')), '');
begin
  if not colaborador_activo() then
    raise exception 'Tu usuario no está activo.' using errcode = '42501';
  end if;
  if p_tipo is null or p_tipo not in ('ayuda', 'novedad', 'bloqueo', 'ausencia') then
    raise exception 'Tipo de solicitud inválido.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_detalle, '')), '') is null then
    raise exception 'Cuéntale a la coordinación qué pasa.' using errcode = '22023';
  end if;
  if p_regreso_estimado is not null and p_regreso_estimado < now() then
    raise exception 'La hora de regreso ya pasó.' using errcode = '22023';
  end if;
  if v_enlace is not null and v_enlace !~* '^https?://\S+$' then
    raise exception 'El enlace debe empezar por http:// o https://.' using errcode = '22023';
  end if;
  if p_tipo = 'ayuda' and v_codigo is null then
    raise exception 'Indica el código del formulario sobre el que necesitas ayuda.' using errcode = '22023';
  end if;
  if p_tipo = 'novedad' then
    if v_codigo is null then
      raise exception 'Indica el formulario de la novedad.' using errcode = '22023';
    end if;
    if not exists (select 1 from categorias_novedad c
                    where c.categoria = p_categoria and c.subcategoria = btrim(coalesce(p_subcategoria, '')) and c.activo) then
      raise exception 'Elige un tipo de novedad de la lista.' using errcode = '22023';
    end if;
  end if;
  insert into novedades (colaborador_id, tipo, codigo, detalle, regreso_estimado, categoria, subcategoria, enlace)
  values (auth.uid(), p_tipo, v_codigo, btrim(p_detalle),
          case when p_tipo = 'ausencia' then p_regreso_estimado end,
          case when p_tipo = 'novedad' then p_categoria end,
          case when p_tipo = 'novedad' then btrim(p_subcategoria) end,
          case when p_tipo in ('ayuda', 'novedad') then v_enlace end)
  returning id into v_id;
  -- Pedir ayuda sobre un formulario detiene su reloj hasta la primera respuesta.
  if p_tipo = 'ayuda' then
    insert into pausas (colaborador_id, tipo, codigo, novedad_id, creada_por)
    values (auth.uid(), 'ayuda', v_codigo, v_id, auth.uid())
    on conflict do nothing;
  end if;
  return v_id;
end;
$$;
