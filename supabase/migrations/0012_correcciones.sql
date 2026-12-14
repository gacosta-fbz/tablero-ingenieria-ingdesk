-- 0012: las correcciones también son tareas de auditoría.
--
-- * Los formularios de corrección (plantillas tipo 'correccion') se asignan
--   como cualquier auditoría: en su propia bandeja de Asignar, al auditor del
--   formulario principal o a otro disponible.
-- * Tienen su propio tiempo estándar (por defecto, el de su principal; se
--   ajusta en Configuración → Tiempos por plantilla).
-- * Se validan igual que el principal (cerradas en Sytex por el auditor
--   asignado), pero sin esperar el RE de la tarea.

update public.plantillas c
   set sla_minutos = coalesce((select min(p.sla_minutos) from public.plantillas p where p.plantilla_correccion = c.plantilla), 10),
       actualizado_en = now()
 where c.tipo = 'correccion' and c.sla_minutos is null;

create or replace function public.asignar_formularios(p_reparto jsonb, p_tipo text default 'auditoria', p_nota text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_paquete uuid;
  v_paquetes uuid[] := '{}';
  v_codigos text[];
  v_malos text;
  v_total int := 0;
begin
  if not puede_asignar_auditoria() then
    raise exception 'Solo un coordinador o el apoyo de asignaciones puede asignar.' using errcode = '42501';
  end if;
  if p_tipo not in ('auditoria', 'revision') then
    raise exception 'Tipo de asignación inválido.' using errcode = '22023';
  end if;

  for r in select (x ->> 'auditorId')::uuid as auditor_id, x -> 'codigos' as codigos
           from jsonb_array_elements(coalesce(p_reparto, '[]'::jsonb)) x
  loop
    select coalesce(array_agg(distinct btrim(c)), '{}') into v_codigos
    from jsonb_array_elements_text(r.codigos) c where btrim(c) <> '';
    if cardinality(v_codigos) = 0 then
      continue;
    end if;
    if not exists (select 1 from colaboradores where id = r.auditor_id and activo and permiso_auditor) then
      raise exception 'El auditor elegido no está activo o no tiene permiso de auditor.' using errcode = '22023';
    end if;

    -- Formularios principales o correcciones; para auditoría en "Enviado", para revisión ya cerrados.
    select string_agg(c, ', ') into v_malos
    from unnest(v_codigos) c
    where not exists (
      select 1 from formularios f join plantillas p on p.plantilla = f.plantilla and p.tipo in ('principal', 'correccion')
      where f.codigo = c
        and ((p_tipo = 'auditoria' and f.estado_sytex = 'Enviado')
          or (p_tipo = 'revision' and f.estado_sytex in ('Aprobado', 'Cancelado')))
    );
    if v_malos is not null then
      raise exception '%', case when p_tipo = 'auditoria'
        then 'Solo se asignan formularios principales o correcciones en estado Enviado. Revisa: ' || v_malos
        else 'La revisión de auditoría es para formularios principales o correcciones ya Aprobados o Cancelados. Revisa: ' || v_malos end
        using errcode = '22023';
    end if;

    select string_agg(a.codigo || ' (' || c.nombre || ')', ', ') into v_malos
    from asignaciones a join colaboradores c on c.id = a.auditor_id
    where a.codigo = any (v_codigos) and a.tipo = p_tipo
      and a.estado in ('pendiente', 'no_auditable_solicitada', 'esperando_sytex');
    if v_malos is not null then
      raise exception 'Ya están asignados: %', v_malos using errcode = '23505';
    end if;

    insert into paquetes (auditor_id, tipo, bloque, nota, creado_por)
    values (r.auditor_id, p_tipo,
      (select case when count(distinct f.familia) = 1 then min(f.familia) end from formularios f where f.codigo = any (v_codigos)),
      nullif(btrim(coalesce(p_nota, '')), ''), auth.uid())
    returning id into v_paquete;

    insert into asignaciones (paquete_id, codigo, auditor_id, tipo, asignado_por, estado_al_asignar)
    select v_paquete, f.codigo, r.auditor_id, p_tipo, auth.uid(),
           case when p_tipo = 'revision' then f.estado_sytex end
    from formularios f where f.codigo = any (v_codigos);

    v_paquetes := v_paquetes || v_paquete;
    v_total := v_total + cardinality(v_codigos);
  end loop;

  if cardinality(v_paquetes) = 0 then
    raise exception 'No hay formularios para asignar.' using errcode = '22023';
  end if;
  return jsonb_build_object('paquetes', to_jsonb(v_paquetes), 'formularios', v_total);
end;
$$;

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
  v_cerrador := lower(btrim(coalesce(nullif(f.revisado_por, ''), nullif(f.aprobado_por, ''), '')));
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

create or replace function public.actualizar_sla_plantilla(p_plantilla text, p_sla_minutos int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not es_coordinador_auditoria() then
    raise exception 'Solo un coordinador puede cambiar los tiempos por plantilla.' using errcode = '42501';
  end if;
  update plantillas set sla_minutos = p_sla_minutos, actualizado_en = now()
   where plantilla = p_plantilla and tipo in ('principal', 'correccion');
  if not found then
    raise exception 'Plantilla principal o de corrección no encontrada.' using errcode = '22023';
  end if;
end;
$$;
