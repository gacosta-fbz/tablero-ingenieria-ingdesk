-- 0010 — Ayuda entre todos: cualquier colaborador activo ve las solicitudes de
-- ayuda de sus compañeros y puede responderlas. La primera respuesta de otra
-- persona (compañero o coordinación) detiene la espera y reanuda el reloj del
-- formulario. Las novedades de formulario, los bloqueos y las ausencias siguen
-- siendo solo entre el colaborador y la coordinación.
-- Cerrar la ayuda sigue siendo de quien la pidió o de la coordinación.
-- Se puede correr más de una vez.

drop policy if exists "novedades_select" on public.novedades;
create policy "novedades_select" on public.novedades for select
  using (colaborador_id = auth.uid() or es_coordinador_auditoria() or (tipo = 'ayuda' and colaborador_activo()));

drop policy if exists "novedad_mensajes_select" on public.novedad_mensajes;
create policy "novedad_mensajes_select" on public.novedad_mensajes for select
  using (exists (select 1 from public.novedades n
                 where n.id = novedad_id
                   and (n.colaborador_id = auth.uid() or es_coordinador_auditoria() or (n.tipo = 'ayuda' and colaborador_activo()))));

create or replace function public._puede_responder(n public.novedades)
returns boolean language sql stable security definer set search_path = public as $$
  select n.colaborador_id = auth.uid() or es_coordinador_auditoria() or (n.tipo = 'ayuda' and colaborador_activo());
$$;
revoke execute on function public._puede_responder(public.novedades) from public, anon;

create or replace function public.comentar_novedad(p_novedad uuid, p_texto text)
returns void language plpgsql security definer set search_path = public as $$
declare
  n novedades%rowtype;
begin
  select * into n from novedades where id = p_novedad for update;
  if not found then
    raise exception 'Solicitud no encontrada.' using errcode = '22023';
  end if;
  if not _puede_responder(n) then
    raise exception 'No puedes escribir en esta solicitud.' using errcode = '42501';
  end if;
  if n.estado = 'cerrada' then
    raise exception 'La solicitud ya está cerrada.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_texto, '')), '') is null then
    raise exception 'Escribe un mensaje.' using errcode = '22023';
  end if;
  insert into novedad_mensajes (novedad_id, autor_id, texto) values (p_novedad, auth.uid(), btrim(p_texto));
  if n.colaborador_id = auth.uid() then
    update novedades set ultima_actualizacion = now() where id = p_novedad;
  else
    -- Respondió otra persona (compañero o coordinación): queda en atención y termina la espera.
    update novedades set estado = 'en_atencion',
      atendida_por = coalesce(atendida_por, auth.uid()), atendida_en = coalesce(atendida_en, now())
    where id = p_novedad;
    perform _terminar_pausa_ayuda(p_novedad);
  end if;
end;
$$;

-- "Atender" = avisar que uno la toma. En una ayuda lo puede hacer cualquier
-- compañero (no quien la pidió); en lo demás, la coordinación.
create or replace function public.atender_novedad(p_novedad uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  n novedades%rowtype;
begin
  select * into n from novedades where id = p_novedad for update;
  if not found then
    raise exception 'Solicitud no encontrada.' using errcode = '22023';
  end if;
  if n.colaborador_id = auth.uid() then
    raise exception 'No puedes atender tu propia solicitud.' using errcode = '22023';
  end if;
  if not (es_coordinador_auditoria() or (n.tipo = 'ayuda' and colaborador_activo())) then
    raise exception 'Solo la coordinación atiende esta solicitud.' using errcode = '42501';
  end if;
  update novedades set estado = 'en_atencion',
    atendida_por = coalesce(atendida_por, auth.uid()), atendida_en = coalesce(atendida_en, now())
  where id = p_novedad and estado = 'abierta';
  perform _terminar_pausa_ayuda(p_novedad);
end;
$$;
