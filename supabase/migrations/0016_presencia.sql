-- 0016: última actividad de cada colaborador.
--
-- La presencia en línea ("conectado ahora") viaja por Supabase Realtime
-- (Presence) y no se guarda. Esta columna es el respaldo: el tablero la
-- marca cada pocos minutos mientras la persona lo tiene abierto, y sirve para
-- mostrar "visto hace 2 h" cuando ya no está conectada. Se ve a cualquier
-- hora, esté o no en su horario.

alter table public.colaboradores add column if not exists ultima_actividad timestamptz;

create or replace function public.marcar_actividad()
returns void language plpgsql security definer set search_path = public as $$
begin
  -- Como mucho una escritura por minuto por persona.
  update colaboradores set ultima_actividad = now()
   where id = auth.uid() and activo
     and (ultima_actividad is null or ultima_actividad < now() - interval '1 minute');
end;
$$;

revoke all on function public.marcar_actividad() from public, anon;
grant execute on function public.marcar_actividad() to authenticated;
