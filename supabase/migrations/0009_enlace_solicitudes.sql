-- 0009 — Enlace (tarea o formulario en Sytex) en las solicitudes de ayuda y
-- las novedades de formulario. Se puede correr más de una vez.

alter table public.novedades add column if not exists enlace text;

drop function if exists public.crear_novedad(text, text, text, timestamptz);
drop function if exists public.crear_novedad(text, text, text, timestamptz, text, text);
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
  if p_tipo = 'novedad' then
    if v_codigo is null then
      raise exception 'Indica el formulario de la novedad.' using errcode = '22023';
    end if;
    if p_categoria is null or p_categoria not in ('proceso_constructivo', 'sst') then
      raise exception 'Elige si la novedad es de proceso constructivo o de SST.' using errcode = '22023';
    end if;
    if nullif(btrim(coalesce(p_subcategoria, '')), '') is null then
      raise exception 'Elige el tipo de novedad.' using errcode = '22023';
    end if;
  end if;
  insert into novedades (colaborador_id, tipo, codigo, detalle, regreso_estimado, categoria, subcategoria, enlace)
  values (auth.uid(), p_tipo, v_codigo, btrim(p_detalle),
          case when p_tipo = 'ausencia' then p_regreso_estimado end,
          case when p_tipo = 'novedad' then p_categoria end,
          case when p_tipo = 'novedad' then btrim(p_subcategoria) end,
          case when p_tipo in ('ayuda', 'novedad') then v_enlace end)
  returning id into v_id;
  -- Pedir ayuda sobre un formulario detiene su reloj hasta que la coordinación responda.
  if p_tipo = 'ayuda' and v_codigo is not null then
    insert into pausas (colaborador_id, tipo, codigo, novedad_id, creada_por)
    values (auth.uid(), 'ayuda', v_codigo, v_id, auth.uid())
    on conflict do nothing;
  end if;
  return v_id;
end;
$$;

