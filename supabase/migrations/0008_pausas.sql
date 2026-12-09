-- 0008 — Pausas del colaborador y novedades de formulario.
--
-- * pausas: tres tipos.
--   - activa: la toma el auditor, una en la jornada AM y otra en la PM (hora
--     de su país). Se corrige sola: si aparece un cierre suyo en Sytex
--     durante la pausa, la pausa termina en (ese cierre − tiempo de su
--     plantilla) y se cierra si seguía abierta. Si dura menos de 10 minutos
--     no cuenta (en realidad no pausó) y puede tomar otra en esa jornada.
--   - falla: la activa cualquier coordinador (Sytex caído, sin internet…).
--     Mientras dure, el auditor no recibe asignaciones.
--   - ayuda: se abre sola al pedir ayuda sobre un formulario y se cierra
--     cuando la coordinación responde o la solicitud se cierra. Detiene el
--     reloj de ese formulario.
--   Las pausas que cuentan (activa ≥ 10 min, falla) detienen el reloj de
--   todos sus formularios; la de ayuda, solo el del formulario consultado.
-- * novedades: nuevo tipo "novedad" = hallazgo en un formulario (proceso
--   constructivo o SST, con subcategoría).
--
-- Se puede correr más de una vez.

-- ---------------------------------------------------------------------
-- Novedades de formulario
-- ---------------------------------------------------------------------
alter table public.novedades add column if not exists categoria text;
alter table public.novedades add column if not exists subcategoria text;
alter table public.novedades drop constraint if exists novedades_tipo_check;
alter table public.novedades add constraint novedades_tipo_check
  check (tipo in ('ayuda', 'novedad', 'bloqueo', 'ausencia'));
alter table public.novedades drop constraint if exists novedades_categoria_check;
alter table public.novedades add constraint novedades_categoria_check
  check (categoria is null or categoria in ('proceso_constructivo', 'sst'));

-- ---------------------------------------------------------------------
-- Pausas
-- ---------------------------------------------------------------------
create table if not exists public.pausas (
  id              uuid primary key default gen_random_uuid(),
  colaborador_id  uuid not null references public.colaboradores(id),
  tipo            text not null check (tipo in ('activa', 'falla', 'ayuda')),
  jornada         text check (jornada in ('AM', 'PM')),
  motivo          text,
  codigo          text,
  novedad_id      uuid references public.novedades(id) on delete cascade,
  inicio          timestamptz not null default now(),
  fin             timestamptz,
  fin_registrado  timestamptz,          -- cuando la detuvo la persona (antes de corregir)
  cuenta          boolean not null default true,
  correccion      text,
  creada_por      uuid references public.colaboradores(id),
  finalizada_por  uuid references public.colaboradores(id)
);
create index if not exists pausas_colaborador on public.pausas (colaborador_id, inicio desc);
create unique index if not exists pausas_una_abierta on public.pausas (colaborador_id, tipo, coalesce(codigo, '')) where fin is null;

alter table public.pausas enable row level security;
drop policy if exists "pausas_select" on public.pausas;
create policy "pausas_select" on public.pausas for select
  using (colaborador_id = auth.uid() or puede_asignar_auditoria());
drop policy if exists "pausas_sin_escritura_directa" on public.pausas;
create policy "pausas_sin_escritura_directa" on public.pausas for all using (false) with check (false);

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'pausas') then
    alter publication supabase_realtime add table public.pausas;
  end if;
end $$;

-- Zona horaria del colaborador (la de su país; Colombia si no hay).
create or replace function public._zona_de(p_colaborador uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select h.zona_horaria from horarios_pais h join colaboradores c on _pais_norm(c.pais) = _pais_norm(h.pais)
                   where c.id = p_colaborador), 'America/Bogota');
$$;

-- Aplica las reglas a una pausa activa: corrige el fin con el primer cierre
-- en Sytex dentro de la pausa y marca si cuenta (≥ 10 min).
create or replace function public._corregir_pausa_activa(p_pausa uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  p pausas%rowtype;
  v_cierre record;
  v_fin timestamptz;
begin
  select * into p from pausas where id = p_pausa for update;
  if not found or p.tipo <> 'activa' then return; end if;

  select a.codigo, a.cerrado_en, coalesce(pl.sla_minutos, 0) as sla into v_cierre
  from asignaciones a
  join formularios f on f.codigo = a.codigo
  left join plantillas pl on pl.plantilla = f.plantilla
  where a.auditor_id = p.colaborador_id and a.estado = 'completada' and a.tipo = 'auditoria'
    and a.cerrado_en > p.inicio and a.cerrado_en <= coalesce(p.fin, now())
  order by a.cerrado_en
  limit 1;

  v_fin := p.fin;
  if v_cierre.codigo is not null then
    -- Volvió a trabajar a más tardar en (cierre − tiempo de la plantilla).
    v_fin := greatest(p.inicio, v_cierre.cerrado_en - make_interval(mins => v_cierre.sla));
    if p.fin is not null and p.fin < v_fin then
      v_fin := p.fin;
    else
      update pausas set
        fin = v_fin,
        correccion = format('Termina a las %s: %s se cerró en Sytex a las %s y su plantilla toma %s min',
                            to_char(v_fin at time zone _zona_de(p.colaborador_id), 'HH24:MI'), v_cierre.codigo,
                            to_char(v_cierre.cerrado_en at time zone _zona_de(p.colaborador_id), 'HH24:MI'), v_cierre.sla)
      where id = p_pausa;
    end if;
  end if;

  if v_fin is not null then
    update pausas set cuenta = (v_fin - p.inicio) >= interval '10 minutes' where id = p_pausa;
  end if;
end;
$$;

-- Un cierre en Sytex corrige las pausas activas que lo contienen.
create or replace function public._pausas_por_cierre()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  if new.estado = 'completada' and new.tipo = 'auditoria' and new.cerrado_en is not null
     and (tg_op = 'INSERT' or old.estado is distinct from new.estado or old.cerrado_en is distinct from new.cerrado_en) then
    for r in select id from pausas
             where colaborador_id = new.auditor_id and tipo = 'activa'
               and inicio < new.cerrado_en and (fin is null or fin >= new.cerrado_en)
    loop
      perform _corregir_pausa_activa(r.id);
    end loop;
  end if;
  return new;
end;
$$;
drop trigger if exists asignaciones_corrigen_pausas on public.asignaciones;
create trigger asignaciones_corrigen_pausas after insert or update on public.asignaciones
  for each row execute function public._pausas_por_cierre();

revoke execute on function public._corregir_pausa_activa(uuid) from public, anon, authenticated;
revoke execute on function public._pausas_por_cierre() from public, anon, authenticated;

create or replace function public.iniciar_pausa_activa()
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_zona text := _zona_de(auth.uid());
  v_local timestamp := now() at time zone v_zona;
  v_jornada text := case when extract(hour from v_local) < 12 then 'AM' else 'PM' end;
  v_id uuid;
begin
  if not exists (select 1 from colaboradores where id = auth.uid() and activo and permiso_auditor) then
    raise exception 'Solo los auditores toman pausa activa.' using errcode = '42501';
  end if;
  if exists (select 1 from pausas where colaborador_id = auth.uid() and tipo = 'activa' and fin is null) then
    raise exception 'Ya tienes una pausa activa en curso.' using errcode = '22023';
  end if;
  if exists (select 1 from pausas where colaborador_id = auth.uid() and tipo = 'activa' and jornada = v_jornada and cuenta
             and (inicio at time zone v_zona)::date = v_local::date) then
    raise exception 'Ya tomaste tu pausa activa de la jornada %.', v_jornada using errcode = '22023';
  end if;
  insert into pausas (colaborador_id, tipo, jornada, creada_por) values (auth.uid(), 'activa', v_jornada, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.iniciar_pausa_falla(p_colaborador uuid, p_motivo text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo la coordinación pausa por falla.' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_motivo, '')), '') is null then
    raise exception 'Indica el motivo de la falla.' using errcode = '22023';
  end if;
  if exists (select 1 from pausas where colaborador_id = p_colaborador and tipo = 'falla' and fin is null) then
    raise exception 'Ya tiene una pausa por falla activa.' using errcode = '22023';
  end if;
  insert into pausas (colaborador_id, tipo, motivo, creada_por) values (p_colaborador, 'falla', btrim(p_motivo), auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- Termina una pausa: la activa la termina su dueño; la de falla, la coordinación.
create or replace function public.finalizar_pausa(p_pausa uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  p pausas%rowtype;
begin
  select * into p from pausas where id = p_pausa for update;
  if not found then
    raise exception 'Pausa no encontrada.' using errcode = '22023';
  end if;
  if p.fin is not null then return; end if;
  if p.tipo = 'activa' and p.colaborador_id <> auth.uid() and not es_coordinador_auditoria() then
    raise exception 'Solo quien tomó la pausa puede terminarla.' using errcode = '42501';
  end if;
  if p.tipo = 'falla' and not es_coordinador_auditoria() then
    raise exception 'La pausa por falla la termina la coordinación.' using errcode = '42501';
  end if;
  if p.tipo = 'ayuda' then
    raise exception 'La pausa de ayuda termina cuando la coordinación responde.' using errcode = '22023';
  end if;
  update pausas set fin = now(), fin_registrado = now(), finalizada_por = auth.uid() where id = p_pausa;
  if p.tipo = 'activa' then
    perform _corregir_pausa_activa(p_pausa);
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Solicitudes: novedad de formulario y pausa de ayuda
-- ---------------------------------------------------------------------
drop function if exists public.crear_novedad(text, text, text, timestamptz);
create or replace function public.crear_novedad(p_tipo text, p_detalle text, p_codigo text default null,
                                               p_regreso_estimado timestamptz default null,
                                               p_categoria text default null, p_subcategoria text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_codigo text := nullif(upper(btrim(coalesce(p_codigo, ''))), '');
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
  insert into novedades (colaborador_id, tipo, codigo, detalle, regreso_estimado, categoria, subcategoria)
  values (auth.uid(), p_tipo, v_codigo, btrim(p_detalle),
          case when p_tipo = 'ausencia' then p_regreso_estimado end,
          case when p_tipo = 'novedad' then p_categoria end,
          case when p_tipo = 'novedad' then btrim(p_subcategoria) end)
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

create or replace function public._terminar_pausa_ayuda(p_novedad uuid)
returns void language sql security definer set search_path = public as $$
  update pausas set fin = now(), finalizada_por = auth.uid() where novedad_id = p_novedad and fin is null;
$$;
revoke execute on function public._terminar_pausa_ayuda(uuid) from public, anon, authenticated;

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
    perform _terminar_pausa_ayuda(p_novedad);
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
  perform _terminar_pausa_ayuda(p_novedad);
end;
$$;

create or replace function public.atender_novedad(p_novedad uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo la coordinación atiende solicitudes.' using errcode = '42501';
  end if;
  if not exists (select 1 from novedades where id = p_novedad) then
    raise exception 'Solicitud no encontrada.' using errcode = '22023';
  end if;
  update novedades set estado = 'en_atencion',
    atendida_por = coalesce(atendida_por, auth.uid()), atendida_en = coalesce(atendida_en, now())
  where id = p_novedad and estado = 'abierta';
  perform _terminar_pausa_ayuda(p_novedad);
end;
$$;
