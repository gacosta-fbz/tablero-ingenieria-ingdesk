-- 0006 — Reparto entre varios auditores y sugerencia de reparto.
--
-- * carga_auditores devuelve además lo pendiente por bloque, para saber en
--   qué bloque está trabajando cada auditor (normalmente uno a la vez).
-- * ajustes.cola_objetivo_min: hasta cuántos minutos de trabajo pendiente
--   llena "Sugerir reparto" la cola de cada auditor.
--
-- Se puede correr más de una vez.

alter table public.ajustes add column if not exists cola_objetivo_min int not null default 60;
do $$ begin
  alter table public.ajustes add constraint ajustes_cola_objetivo_rango check (cola_objetivo_min between 10 and 480);
exception when duplicate_object then null; end $$;

drop function if exists public.carga_auditores(timestamptz);
create function public.carga_auditores(p_desde timestamptz)
returns table (auditor_id uuid, pendientes int, revisiones int, minutos_pendientes int, cerradas int, atrasadas int,
               pendientes_instalaciones int, pendientes_mantenimientos int)
language sql stable security definer set search_path = public as $$
  select c.id,
    count(*) filter (where a.tipo = 'auditoria' and a.estado in ('pendiente', 'no_auditable_solicitada'))::int,
    count(*) filter (where a.tipo = 'revision' and a.estado in ('pendiente', 'esperando_sytex'))::int,
    coalesce(sum(p.sla_minutos) filter (where a.tipo = 'auditoria' and a.estado in ('pendiente', 'no_auditable_solicitada')), 0)::int,
    count(*) filter (where a.estado = 'completada' and a.cerrado_en >= p_desde)::int,
    count(*) filter (where a.tipo = 'auditoria' and a.estado = 'pendiente' and p.sla_minutos is not null
                     and a.asignado_en < now() - make_interval(mins => p.sla_minutos))::int,
    count(*) filter (where a.tipo = 'auditoria' and a.estado in ('pendiente', 'no_auditable_solicitada') and p.bloque = 'Instalaciones')::int,
    count(*) filter (where a.tipo = 'auditoria' and a.estado in ('pendiente', 'no_auditable_solicitada') and p.bloque = 'Mantenimientos')::int
  from colaboradores c
  left join asignaciones a on a.auditor_id = c.id
  left join formularios f on f.codigo = a.codigo
  left join plantillas p on p.plantilla = f.plantilla
  where puede_asignar_auditoria() and c.activo and c.permiso_auditor
  group by c.id;
$$;

drop function if exists public.guardar_ajustes(int, text, jsonb);
drop function if exists public.guardar_ajustes(int, text, jsonb, int);
create function public.guardar_ajustes(p_pausa_activa_min int, p_telegram_grupo_id text, p_telegram_temas jsonb,
                                       p_cola_objetivo_min int default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_temas jsonb := '{}'::jsonb;
  r record;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede cambiar la configuración.' using errcode = '42501';
  end if;
  if p_pausa_activa_min is null or p_pausa_activa_min not between 5 and 60 then
    raise exception 'La pausa activa sugerida debe estar entre 5 y 60 minutos.' using errcode = '22023';
  end if;
  if p_cola_objetivo_min is not null and p_cola_objetivo_min not between 10 and 480 then
    raise exception 'La cola objetivo debe estar entre 10 y 480 minutos.' using errcode = '22023';
  end if;
  if p_telegram_temas is not null and jsonb_typeof(p_telegram_temas) <> 'object' then
    raise exception 'Temas de Telegram con formato inválido.' using errcode = '22023';
  end if;
  for r in select key, value from jsonb_each_text(coalesce(p_telegram_temas, '{}'::jsonb)) loop
    if _validar_chat_telegram(r.value, format('El ID del tema "%s"', r.key)) is not null then
      v_temas := v_temas || jsonb_build_object(r.key, btrim(r.value));
    end if;
  end loop;
  update ajustes set
    pausa_activa_min = p_pausa_activa_min,
    telegram_grupo_id = _validar_chat_telegram(p_telegram_grupo_id, 'El ID del grupo'),
    telegram_temas = v_temas,
    cola_objetivo_min = coalesce(p_cola_objetivo_min, cola_objetivo_min),
    actualizado_en = now(), actualizado_por = auth.uid()
  where id;
end;
$$;
