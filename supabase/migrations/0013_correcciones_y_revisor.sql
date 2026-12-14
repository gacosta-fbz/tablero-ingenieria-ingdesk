-- 0013: reglas de corrección y de quién auditó.
--
-- * Quien auditó un formulario es SIEMPRE quien figura en "Revisado por" del
--   export de Sytex. Ya no se usa "Aprobado por" como respaldo: si viene
--   vacío, la auditoría queda como "cerrada por otra persona" con su alerta.
-- * Regla de corrección revisada en cada importación (no solo al cambiar):
--   principal Cancelado sin su corrección → alerta "Generar corrección"
--   (Sytex la crea; hay que confirmar que quedó creada), que se cierra sola
--   cuando la corrección aparece en el export. Principal Aprobado con
--   corrección → "Eliminar corrección", que se cierra sola si deja de aplicar.

create or replace function public._evaluar_asignacion(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  a asignaciones;
  f formularios;
  v_esperado text;
  v_cerrador text;
  v_cierre timestamptz;
begin
  select * into a from asignaciones where id = p_id for update;
  if a.id is null or a.estado not in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex') then
    return;
  end if;
  select * into f from formularios where codigo = a.codigo;

  if a.tipo = 'revision' then
    if a.estado = 'esperando_sytex' and f.estado_sytex <> a.estado_al_asignar then
      update asignaciones set estado = 'completada', cerrado_en = now() where id = p_id;
    end if;
    return;
  end if;

  if f.estado_sytex = 'Enviado' then
    return;
  end if;

  select lower(btrim(coalesce(nullif(c.correo_sytex, ''), c.correo))) into v_esperado
  from colaboradores c where c.id = a.auditor_id;
  -- Quien auditó es siempre quien figura en "Revisado por" (no se usa "Aprobado por").
  v_cerrador := lower(btrim(coalesce(f.revisado_por, '')));
  v_cierre := case when f.estado_sytex = 'Aprobado' then f.aprobado_el else f.cancelado_el end;

  if v_cerrador <> '' and v_cerrador = v_esperado then
    -- Falta cerrar el RE de la misma tarea: sigue pendiente. Solo para formularios
    -- principales: la corrección se valida sola, sin depender del RE.
    if f.tarea is not null
       and exists (select 1 from plantillas pp where pp.plantilla = f.plantilla and pp.tipo = 'principal')
       and exists (
      select 1 from formularios r join plantillas p on p.plantilla = r.plantilla and p.tipo = 're'
      where r.tarea = f.tarea and r.estado_sytex = 'Enviado'
    ) then
      return;
    end if;
    update asignaciones
       set estado = 'completada', cerrado_en = coalesce(v_cierre, now()), cerrado_por_correo = v_cerrador
     where id = p_id;
    update alertas set estado = 'resuelta', resuelta_en = now(), resolucion = 'El auditor cerró el formulario en Sytex.'
     where estado = 'abierta' and tipo = 'no_auditable' and asignacion_id = p_id;
  else
    update asignaciones
       set estado = 'cerrada_por_otro', cerrado_en = coalesce(v_cierre, now()), cerrado_por_correo = nullif(v_cerrador, '')
     where id = p_id;
    perform _alertar('cerrado_por_otro', a.codigo, f.tarea, p_id,
      format('%s estaba asignado a %s pero lo cerró %s en Sytex (%s). No se le cuenta al auditor.',
        a.codigo, (select nombre from colaboradores where id = a.auditor_id),
        coalesce(nullif(v_cerrador, ''), 'alguien sin correo registrado'), f.estado_sytex));
  end if;
end;
$$;

create or replace function public._revisar_tarea(p_tarea text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_problemas text[] := '{}';
  v_principales int;
  v_principal record;
  v_correcciones text[];
  v_res int;
  v_estado text;
  v_cierre timestamptz;
  v_hay_correccion boolean;
begin
  if p_tarea is null or btrim(p_tarea) = '' then
    return;
  end if;

  select count(*) into v_principales
  from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'principal'
  where f.tarea = p_tarea;

  if v_principales > 1 then
    v_problemas := v_problemas || format('tiene %s formularios principales (%s)', v_principales,
      (select string_agg(f.codigo || ' ' || f.plantilla, ', ' order by f.codigo)
         from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'principal'
        where f.tarea = p_tarea));
  end if;

  select array_agg(f.plantilla || ' (' || f.codigo || ')' order by f.codigo) into v_correcciones
  from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'correccion'
  where f.tarea = p_tarea;
  if cardinality(v_correcciones) > 1 then
    v_problemas := v_problemas || ('tiene más de una corrección: ' || array_to_string(v_correcciones, ', '));
  end if;

  select count(*) into v_res
  from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 're'
  where f.tarea = p_tarea;
  if v_res > 1 then
    v_problemas := v_problemas || format('tiene %s formularios de comprobación eléctrica (RE)', v_res);
  end if;

  if v_principales = 1 then
    select f.codigo, p.* into v_principal
    from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'principal'
    where f.tarea = p_tarea;
    if v_res > 0 and not v_principal.admite_re then
      v_problemas := v_problemas || format('tiene RE pero "%s" no admite RE', v_principal.plantilla);
    end if;
    if exists (
      select 1 from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo = 'correccion'
      where f.tarea = p_tarea and f.plantilla is distinct from v_principal.plantilla_correccion
    ) then
      v_problemas := v_problemas || (
        case when v_principal.plantilla_correccion is null
          then format('tiene una corrección pero "%s" no lleva corrección', v_principal.plantilla)
          else format('la corrección no corresponde: "%s" lleva "%s"', v_principal.plantilla, v_principal.plantilla_correccion)
        end);
    end if;
  end if;

  -- Regla de corrección: si el principal está Cancelado, la tarea debe tener su
  -- corrección (Sytex la crea, pero hay que confirmar que se creó); si está
  -- Aprobado, no debe tenerla. La alerta se cierra sola cuando se cumple.
  -- Si alguien la cerró a mano después del último cambio de resultado, no se reabre.
  -- (v_principal solo existe cuando hay un único principal: se evalúa por separado.)
  if v_principales = 1 then
  if v_principal.plantilla_correccion is not null then
    select f.estado_sytex, coalesce(f.cancelado_el, f.aprobado_el) into v_estado, v_cierre
      from formularios f where f.codigo = v_principal.codigo;
    v_hay_correccion := exists (select 1 from formularios f where f.tarea = p_tarea and f.plantilla = v_principal.plantilla_correccion);

    if v_estado = 'Cancelado' and not v_hay_correccion then
      if not exists (select 1 from alertas a where a.tipo = 'generar_correccion' and a.tarea = p_tarea and a.estado = 'resuelta'
                      and a.resuelta_por is not null and a.resuelta_en >= coalesce(v_cierre, '-infinity'::timestamptz)) then
        perform _alertar('generar_correccion', v_principal.codigo, p_tarea, null,
          format('%s está Cancelado y la tarea %s aún no tiene su corrección "%s". Sytex la crea: confirmar que quedó creada.',
            v_principal.codigo, p_tarea, v_principal.plantilla_correccion));
      end if;
    else
      update alertas
         set estado = 'resuelta', resuelta_en = now(),
             resolucion = case when v_hay_correccion then 'La corrección ya aparece en Sytex (detectado al importar).'
                               else 'El formulario ya no está Cancelado (detectado al importar).' end
       where estado = 'abierta' and tipo = 'generar_correccion' and tarea = p_tarea;
    end if;

    if v_estado = 'Aprobado' and v_hay_correccion then
      if not exists (select 1 from alertas a where a.tipo = 'eliminar_correccion' and a.tarea = p_tarea and a.estado = 'resuelta'
                      and a.resuelta_por is not null and a.resuelta_en >= coalesce(v_cierre, '-infinity'::timestamptz)) then
        perform _alertar('eliminar_correccion', v_principal.codigo, p_tarea, null,
          format('%s está Aprobado pero la tarea %s tiene la corrección "%s": eliminarla en Sytex.',
            v_principal.codigo, p_tarea, v_principal.plantilla_correccion));
      end if;
    else
      update alertas
         set estado = 'resuelta', resuelta_en = now(), resolucion = 'Ya no aplica (detectado al importar).'
       where estado = 'abierta' and tipo = 'eliminar_correccion' and tarea = p_tarea;
    end if;
  end if;
  end if;

  if cardinality(v_problemas) > 0 then
    perform _alertar('estructura_tarea', null, p_tarea, null,
      'La tarea ' || p_tarea || ' ' || array_to_string(v_problemas, '; ') || '. Revisar y escalar.');
  else
    update alertas
       set estado = 'resuelta', resuelta_en = now(), resolucion = 'Se corrigió en Sytex (detectado al importar).'
     where estado = 'abierta' and tipo = 'estructura_tarea' and tarea = p_tarea;
  end if;
end;
$$;

revoke execute on function public._revisar_tarea(text) from public, anon, authenticated;

create or replace function public.importar_sytex_lote(
  p_filas jsonb, p_total_filas int, p_sin_cambios int, p_importacion_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := p_importacion_id;
  v_nuevos int := 0;
  v_actualizados int := 0;
  v_omitidas int := 0;
  v_codigos text[];
  c record;
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador de Auditoría puede importar el export de Sytex.' using errcode = '42501';
  end if;

  if v_id is null then
    insert into importaciones (ejecutado_por, total_filas, sin_cambios)
    values (auth.uid(), coalesce(p_total_filas, 0), coalesce(p_sin_cambios, 0))
    returning id into v_id;
  elsif not exists (select 1 from importaciones where id = v_id and ejecutado_por = auth.uid()) then
    raise exception 'La importación indicada no existe.' using errcode = '22023';
  end if;

  create temp table if not exists _lote (
    codigo text primary key, plantilla text, familia text, proyecto text, tarea text, estado text,
    enviado timestamptz, aprobado timestamptz, cancelado timestamptz, revisado_por text, aprobado_por text,
    estado_previo text, tarea_previa text, existia boolean
  ) on commit drop;
  truncate _lote;

  insert into _lote
  select distinct on (r.codigo)
    btrim(r.codigo), r.plantilla, pl.bloque, r.proyecto, nullif(btrim(r.tarea), ''), r."estadoSytex",
    case when r."enviadoEl" is null then null else to_timestamp(r."enviadoEl" / 1000.0) end,
    case when r."aprobadoEl" is null then null else to_timestamp(r."aprobadoEl" / 1000.0) end,
    case when r."canceladoEl" is null then null else to_timestamp(r."canceladoEl" / 1000.0) end,
    nullif(btrim(r."revisadoPor"), ''), nullif(btrim(r."aprobadoPor"), ''),
    f.estado_sytex, f.tarea, f.codigo is not null
  from jsonb_to_recordset(coalesce(p_filas, '[]'::jsonb)) as r(
    codigo text, plantilla text, familia text, proyecto text, tarea text,
    "estadoSytex" text, "enviadoEl" bigint, "aprobadoEl" bigint, "canceladoEl" bigint,
    "revisadoPor" text, "aprobadoPor" text
  )
  join plantillas pl on pl.plantilla = r.plantilla and pl.activa
  left join formularios f on f.codigo = btrim(r.codigo)
  where r.codigo is not null and btrim(r.codigo) <> ''
    and r."estadoSytex" in ('Enviado', 'Aprobado', 'Cancelado');

  v_omitidas := jsonb_array_length(coalesce(p_filas, '[]'::jsonb)) - (select count(*) from _lote);

  insert into formularios (codigo, plantilla, familia, proyecto, tarea, estado_sytex,
                           enviado_el, aprobado_el, cancelado_el, revisado_por, aprobado_por, actualizado_en)
  select codigo, plantilla, familia, proyecto, tarea, estado, enviado, aprobado, cancelado, revisado_por, aprobado_por, now()
  from _lote
  on conflict (codigo) do update set
    plantilla = excluded.plantilla, familia = excluded.familia, proyecto = excluded.proyecto,
    tarea = excluded.tarea, estado_sytex = excluded.estado_sytex, enviado_el = excluded.enviado_el,
    aprobado_el = excluded.aprobado_el, cancelado_el = excluded.cancelado_el,
    revisado_por = excluded.revisado_por, aprobado_por = excluded.aprobado_por, actualizado_en = now();

  select count(*) filter (where not existia), count(*) filter (where existia)
    into v_nuevos, v_actualizados from _lote;

  insert into formulario_cambios (codigo, estado_anterior, estado_nuevo, cerrado_por, importacion_id)
  select codigo, estado_previo, estado, coalesce(revisado_por, aprobado_por), v_id
  from _lote where existia and estado_previo is distinct from estado;

  -- Las alertas de corrección (generar / eliminar) ya no dependen del cambio
  -- entre importaciones: _revisar_tarea aplica la regla completa en cada tarea.

  select array_agg(codigo) into v_codigos from _lote;
  if v_codigos is not null then
    perform _procesar_codigos(v_codigos);
  end if;
  -- Si un formulario cambió de tarea en Sytex, la tarea donde estaba también
  -- se vuelve a revisar (su alerta de estructura puede haberse resuelto).
  for c in select distinct tarea_previa from _lote
           where existia and tarea_previa is not null and tarea_previa is distinct from tarea
  loop
    perform _revisar_tarea(c.tarea_previa);
  end loop;

  update importaciones
     set nuevos = nuevos + v_nuevos, actualizados = actualizados + v_actualizados, omitidas = omitidas + v_omitidas
   where id = v_id;

  return jsonb_build_object('importacionId', v_id, 'nuevos', v_nuevos, 'actualizados', v_actualizados, 'omitidas', v_omitidas);
end;
$$;
