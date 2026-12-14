-- 0015: hora en que el auditor respondió una revisión.
--
-- El reloj de las auditorías se detiene mientras el auditor atiende una
-- revisión (desde que la inicia hasta que la responde). "cerrado_en" no sirve
-- para eso: si el resultado cambia, la revisión queda esperando a Sytex y se
-- cierra en una importación posterior.

alter table public.asignaciones add column if not exists respondido_en timestamptz;

-- Las ya respondidas: lo mejor que se sabe es su cierre.
update public.asignaciones set respondido_en = cerrado_en
 where tipo = 'revision' and respondido_en is null and cerrado_en is not null;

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
  v_estado := case
    when p_resultado = 'mantiene' then 'completada'
    when v_actual <> a.estado_al_asignar then 'completada'
    else 'esperando_sytex' end;
  update asignaciones
     set estado = v_estado, resultado_revision = p_resultado, comentario = btrim(p_comentario),
         iniciado_en = coalesce(iniciado_en, now()),
         respondido_en = now(),
         cerrado_en = case when v_estado = 'completada' then now() end
   where id = p_asignacion;
  return v_estado;
end;
$$;
