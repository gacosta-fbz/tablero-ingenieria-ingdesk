-- 0005 — Panel de configuración (coordinación de Auditoría).
--
-- * ajustes: una sola fila con los parámetros generales (pausa activa
--   sugerida, grupo y temas de Telegram).
-- * horarios_pais: la jornada de cada país con su zona horaria. Cada
--   coordinador edita la de SU país (la de colaboradores.pais); las demás
--   las ve.
-- * telegram_chats: el chat personal de Telegram de cada colaborador, para
--   los avisos directos del bot (parte 3).
--
-- El token del bot de Telegram y el de la API de Sytex NO se guardan aquí:
-- todo lo que está en estas tablas lo puede leer el navegador. Van como
-- secretos de las Edge Functions (Supabase → Edge Functions → Secrets).
--
-- Se puede correr más de una vez.

create or replace function public._pais_norm(p text)
returns text language sql immutable as $$ select lower(btrim(coalesce(p, ''))) $$;

-- --- Ajustes generales ---
create table if not exists public.ajustes (
  id boolean primary key default true check (id),
  pausa_activa_min int not null default 15 check (pausa_activa_min between 5 and 60),
  telegram_grupo_id text,
  telegram_temas jsonb not null default '{}'::jsonb,
  actualizado_en timestamptz not null default now(),
  actualizado_por uuid references public.colaboradores(id)
);
insert into public.ajustes (id) values (true) on conflict do nothing;

alter table public.ajustes enable row level security;
drop policy if exists "ajustes_select" on public.ajustes;
create policy "ajustes_select" on public.ajustes for select using (colaborador_activo());
drop policy if exists "ajustes_sin_escritura_directa" on public.ajustes;
create policy "ajustes_sin_escritura_directa" on public.ajustes for all using (false) with check (false);

-- --- Horarios por país ---
-- dias: {"1": {"inicio": "07:00", "fin": "16:30"}, ..., "6": null, "7": null}
-- (1 = lunes … 7 = domingo; null = no se trabaja ese día). Las horas están en
-- la zona horaria del país.
create table if not exists public.horarios_pais (
  pais text primary key,
  zona_horaria text not null,
  dias jsonb not null,
  almuerzo_inicio time,
  almuerzo_fin time,
  actualizado_en timestamptz not null default now(),
  actualizado_por uuid references public.colaboradores(id)
);
create unique index if not exists horarios_pais_norm on public.horarios_pais (_pais_norm(pais));

insert into public.horarios_pais (pais, zona_horaria, dias, almuerzo_inicio, almuerzo_fin) values
  ('Colombia', 'America/Bogota',
   '{"1":{"inicio":"07:00","fin":"16:30"},"2":{"inicio":"07:00","fin":"16:30"},"3":{"inicio":"07:00","fin":"16:30"},"4":{"inicio":"07:00","fin":"16:30"},"5":{"inicio":"07:00","fin":"16:00"},"6":null,"7":null}',
   '12:00', '13:00'),
  ('Argentina', 'America/Argentina/Buenos_Aires',
   '{"1":{"inicio":"07:00","fin":"16:30"},"2":{"inicio":"07:00","fin":"16:30"},"3":{"inicio":"07:00","fin":"16:30"},"4":{"inicio":"07:00","fin":"16:30"},"5":{"inicio":"07:00","fin":"16:00"},"6":null,"7":null}',
   '12:00', '13:00')
on conflict do nothing;

alter table public.horarios_pais enable row level security;
drop policy if exists "horarios_select" on public.horarios_pais;
create policy "horarios_select" on public.horarios_pais for select using (colaborador_activo());
drop policy if exists "horarios_sin_escritura_directa" on public.horarios_pais;
create policy "horarios_sin_escritura_directa" on public.horarios_pais for all using (false) with check (false);

-- --- Chats personales de Telegram ---
create table if not exists public.telegram_chats (
  colaborador_id uuid primary key references public.colaboradores(id) on delete cascade,
  chat_id text not null,
  actualizado_en timestamptz not null default now()
);
alter table public.telegram_chats enable row level security;
drop policy if exists "telegram_chats_select" on public.telegram_chats;
create policy "telegram_chats_select" on public.telegram_chats for select
  using (es_coordinador_auditoria() or colaborador_id = auth.uid());
drop policy if exists "telegram_chats_sin_escritura_directa" on public.telegram_chats;
create policy "telegram_chats_sin_escritura_directa" on public.telegram_chats for all using (false) with check (false);

-- --- Funciones ---
create or replace function public._validar_chat_telegram(p text, p_que text)
returns text language plpgsql immutable as $$
begin
  if nullif(btrim(coalesce(p, '')), '') is null then return null; end if;
  if btrim(p) !~ '^-?[0-9]{1,20}$' then
    raise exception '% debe ser un número (puede empezar con "-").', p_que using errcode = '22023';
  end if;
  return btrim(p);
end;
$$;

create or replace function public.guardar_ajustes(p_pausa_activa_min int, p_telegram_grupo_id text, p_telegram_temas jsonb)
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
    actualizado_en = now(), actualizado_por = auth.uid()
  where id;
end;
$$;

create or replace function public.guardar_horario_pais(
  p_pais text, p_zona_horaria text, p_dias jsonb, p_almuerzo_inicio time, p_almuerzo_fin time)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_mio text;
  v_dia text;
  v_valor jsonb;
  v_inicio time;
  v_fin time;
  v_dias jsonb := '{}'::jsonb;
  v_algun_dia boolean := false;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede cambiar los horarios.' using errcode = '42501';
  end if;
  select pais into v_mio from colaboradores where id = auth.uid();
  if _pais_norm(v_mio) <> _pais_norm(p_pais) then
    raise exception 'Solo puedes cambiar el horario de tu país (%). El de % lo ajusta su coordinador.', v_mio, p_pais
      using errcode = '42501';
  end if;
  if not exists (select 1 from pg_timezone_names where name = p_zona_horaria) then
    raise exception 'Zona horaria desconocida: %.', p_zona_horaria using errcode = '22023';
  end if;
  if p_dias is null or jsonb_typeof(p_dias) <> 'object' then
    raise exception 'Días con formato inválido.' using errcode = '22023';
  end if;
  for v_dia in select generate_series(1, 7)::text loop
    v_valor := p_dias -> v_dia;
    if v_valor is null or jsonb_typeof(v_valor) = 'null' then
      v_dias := v_dias || jsonb_build_object(v_dia, null);
      continue;
    end if;
    begin
      v_inicio := (v_valor ->> 'inicio')::time;
      v_fin := (v_valor ->> 'fin')::time;
    exception when others then
      raise exception 'Hora inválida en el día %.', v_dia using errcode = '22023';
    end;
    if v_inicio is null or v_fin is null or v_inicio >= v_fin then
      raise exception 'En el día % la hora de inicio debe ser anterior a la de fin.', v_dia using errcode = '22023';
    end if;
    v_algun_dia := true;
    v_dias := v_dias || jsonb_build_object(v_dia,
      jsonb_build_object('inicio', to_char(v_inicio, 'HH24:MI'), 'fin', to_char(v_fin, 'HH24:MI')));
  end loop;
  if not v_algun_dia then
    raise exception 'Marca al menos un día de trabajo.' using errcode = '22023';
  end if;
  if (p_almuerzo_inicio is null) <> (p_almuerzo_fin is null)
     or (p_almuerzo_inicio is not null and p_almuerzo_inicio >= p_almuerzo_fin) then
    raise exception 'El almuerzo necesita inicio y fin, y el inicio debe ser anterior.' using errcode = '22023';
  end if;

  insert into horarios_pais as h (pais, zona_horaria, dias, almuerzo_inicio, almuerzo_fin, actualizado_por)
  values (btrim(v_mio), p_zona_horaria, v_dias, p_almuerzo_inicio, p_almuerzo_fin, auth.uid())
  on conflict (_pais_norm(pais)) do update set
    zona_horaria = excluded.zona_horaria, dias = excluded.dias,
    almuerzo_inicio = excluded.almuerzo_inicio, almuerzo_fin = excluded.almuerzo_fin,
    actualizado_en = now(), actualizado_por = excluded.actualizado_por;
end;
$$;

create or replace function public.guardar_telegram_chat(p_colaborador uuid, p_chat_id text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_chat text;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede cambiar los chats de Telegram.' using errcode = '42501';
  end if;
  if not exists (select 1 from colaboradores where id = p_colaborador) then
    raise exception 'Colaborador no encontrado.' using errcode = '22023';
  end if;
  v_chat := _validar_chat_telegram(p_chat_id, 'El chat de Telegram');
  if v_chat is null then
    delete from telegram_chats where colaborador_id = p_colaborador;
  else
    insert into telegram_chats (colaborador_id, chat_id) values (p_colaborador, v_chat)
    on conflict (colaborador_id) do update set chat_id = excluded.chat_id, actualizado_en = now();
  end if;
end;
$$;

revoke execute on function public._validar_chat_telegram(text, text) from public, anon, authenticated;
