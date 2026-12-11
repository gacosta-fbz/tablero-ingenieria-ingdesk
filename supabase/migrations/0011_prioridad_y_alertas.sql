-- 0011: prioridad de reparto por proyecto (p. ej. Sitoc) y resolución de
-- alertas por lote.
--
-- * ajustes.prioridad_proyectos: textos separados por coma. Un formulario
--   cuyo Proyecto contenga alguno de ellos (sin distinguir mayúsculas) se
--   asigna primero. Por defecto "Sitoc".
-- * resolver_alertas(ids, nota): marca varias alertas como resueltas en una
--   sola llamada. Las de "no auditable" se saltan: esas se confirman o se
--   responden al auditor una por una.

alter table public.ajustes
  add column if not exists prioridad_proyectos text not null default 'Sitoc';

create or replace function public.guardar_prioridad_reparto(p_prioridad_proyectos text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_limpio text;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede cambiar la configuración.' using errcode = '42501';
  end if;
  -- Normaliza: quita espacios sobrantes y entradas vacías.
  select coalesce(string_agg(t, ', '), '')
    into v_limpio
    from (select btrim(x) as t from unnest(string_to_array(coalesce(p_prioridad_proyectos, ''), ',')) as x) s
   where t <> '';
  if length(v_limpio) > 300 then
    raise exception 'La lista de prioridad es demasiado larga (máximo 300 caracteres).' using errcode = '22023';
  end if;
  update ajustes set prioridad_proyectos = v_limpio, actualizado_en = now(), actualizado_por = auth.uid() where id;
end;
$$;

create or replace function public.resolver_alertas(p_ids uuid[], p_resolucion text)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_n int;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede resolver alertas.' using errcode = '42501';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 then
    raise exception 'No se seleccionó ninguna alerta.' using errcode = '22023';
  end if;
  if cardinality(p_ids) > 2000 then
    raise exception 'Demasiadas alertas en una sola operación (máximo 2000).' using errcode = '22023';
  end if;
  update alertas
     set estado = 'resuelta', resuelta_en = now(), resuelta_por = auth.uid(),
         resolucion = coalesce(nullif(btrim(p_resolucion), ''), 'Resuelta')
   where id = any (p_ids) and estado = 'abierta' and tipo <> 'no_auditable';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke all on function public.guardar_prioridad_reparto(text) from public, anon;
revoke all on function public.resolver_alertas(uuid[], text) from public, anon;
grant execute on function public.guardar_prioridad_reparto(text) to authenticated;
grant execute on function public.resolver_alertas(uuid[], text) to authenticated;
