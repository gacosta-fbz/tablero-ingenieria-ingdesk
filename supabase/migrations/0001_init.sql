-- Esquema inicial — migración de Firestore a Postgres (Supabase).
--
-- Cómo aplicar: pega este archivo completo en Supabase → SQL Editor → Run.
-- Ver docs/DEPLOYMENT.md para el paso a paso completo.
--
-- Diseño general (ver docs/DATA-MODEL.md para el detalle):
--   - `colaboradores.id` = el mismo id que Supabase Auth le da al usuario
--     (así RLS puede comparar contra auth.uid() sin una búsqueda aparte).
--   - Las escrituras sensibles (importar Sytex, crear colaboradores, crear/
--     pausar/reasignar/descartar/finalizar tareas) NO se permiten en RLS
--     para el rol `authenticated` — solo las hacen las Edge Functions
--     (supabase/functions/*), que usan la llave de servicio y corren la
--     validación real de domain/*.js del lado del servidor. Esto es una
--     mejora real sobre la versión de Firestore/Spark: ahí esas reglas
--     vivían solo en el cliente porque Cloud Functions requería el plan
--     Blaze; en Supabase las funciones de servidor sí son gratis.
--   - La anti-doble-asignación de códigos (que en Firestore era una
--     validación de cliente, nunca garantizada por la base de datos) aquí
--     SÍ se garantiza con un índice único parcial — ver la tabla
--     `tarea_auditoria_codigos` más abajo. Esto es algo que Firestore no
--     podía hacer y Postgres sí.

-- ---------------------------------------------------------------------
-- 1. Colaboradores
-- ---------------------------------------------------------------------

create table public.colaboradores (
  id                              uuid primary key references auth.users (id) on delete cascade,
  nombre                          text not null,
  correo                          text not null,
  pais                            text not null,
  ciudad_provincia                text not null,
  activo                          boolean not null default true,
  permiso_coordinador_auditoria   boolean not null default false,
  permiso_auditor                 boolean not null default false,
  permiso_interventoria           boolean not null default false,
  familia_auditoria               text null check (familia_auditoria in ('Instalaciones', 'Mantenimientos')),
  creado_en                       timestamptz not null default now(),
  actualizado_en                  timestamptz not null default now()
);

comment on table public.colaboradores is
  'Ficha única del equipo. El id es el mismo uuid que Supabase Auth asigna al usuario.';

-- ---------------------------------------------------------------------
-- 2. Auditoría: formularios (export de Sytex)
-- ---------------------------------------------------------------------

create table public.formularios (
  codigo          text primary key,
  plantilla       text,
  familia         text,
  proyecto        text,
  tarea           text,
  estado_sytex    text not null check (estado_sytex in ('Enviado', 'Aprobado', 'Cancelado')),
  enviado_el      timestamptz null,
  aprobado_el     timestamptz null,
  cancelado_el    timestamptz null,
  revisado_por    text null,
  aprobado_por    text null,
  actualizado_en  timestamptz not null default now()
);

comment on table public.formularios is
  'Histórico de formularios de Sytex. El código es la clave primaria: '
  'importar nunca borra, solo crea o actualiza (upsert) — ver Edge Function importar-sytex.';

create index formularios_estado_familia_idx on public.formularios (estado_sytex, familia);

-- ---------------------------------------------------------------------
-- 3. Auditoría: bitácora de importaciones
-- ---------------------------------------------------------------------

create table public.importaciones (
  id              uuid primary key default gen_random_uuid(),
  ejecutado_por   uuid references public.colaboradores (id),
  creado_en       timestamptz not null default now(),
  total_filas     int not null default 0,
  nuevos          int not null default 0,
  actualizados    int not null default 0,
  sin_cambios     int not null default 0
);

-- ---------------------------------------------------------------------
-- 4. Auditoría: tareas
-- ---------------------------------------------------------------------

create table public.tareas_auditoria (
  id                    uuid primary key default gen_random_uuid(),
  auditor_id            uuid not null references public.colaboradores (id),
  familia               text not null check (familia in ('Instalaciones', 'Mantenimientos')),
  fecha_asignacion      date not null,
  estado                text not null check (estado in ('activa', 'pausada', 'finalizada', 'descartada')),
  motivo_pausa_actual   text null,
  finalizacion_manual   boolean not null default false,
  creada_por            uuid not null references public.colaboradores (id),
  creada_en             timestamptz not null default now(),
  actualizado_en        timestamptz not null default now(),
  finalizada_en         timestamptz null
);

create index tareas_auditoria_auditor_estado_idx on public.tareas_auditoria (auditor_id, estado);

-- --- Códigos de cada tarea (reemplaza el array `codigos` de Firestore) ---
--
-- Se normaliza en una tabla propia (en vez de un array) precisamente para
-- poder declarar la restricción de abajo: ningún código puede estar en dos
-- filas "vivas" (`vivo = true`) a la vez. La columna `vivo` se mantiene
-- sincronizada por un trigger cuando cambia `tareas_auditoria.estado`
-- (ver más abajo) — así la propia base de datos impide la doble asignación,
-- algo que en Firestore solo se podía intentar validar desde el cliente.

create table public.tarea_auditoria_codigos (
  tarea_id  uuid not null references public.tareas_auditoria (id) on delete cascade,
  codigo    text not null references public.formularios (codigo),
  vivo      boolean not null,
  primary key (tarea_id, codigo)
);

create unique index tarea_auditoria_codigos_vivo_unico
  on public.tarea_auditoria_codigos (codigo)
  where vivo;

comment on index tarea_auditoria_codigos_vivo_unico is
  'Garantiza a nivel de base de datos que un código nunca esté en dos '
  'tareas activas/pausadas a la vez (anti-doble-asignación real).';

create or replace function public.sincronizar_vivo_tarea_auditoria_codigos()
returns trigger
language plpgsql
as $$
begin
  update public.tarea_auditoria_codigos
     set vivo = (new.estado in ('activa', 'pausada'))
   where tarea_id = new.id;
  return new;
end;
$$;

create trigger tareas_auditoria_sincroniza_codigos
  after update of estado on public.tareas_auditoria
  for each row
  execute function public.sincronizar_vivo_tarea_auditoria_codigos();

-- --- Bitácora de eventos de cada tarea ---

create table public.eventos_tarea_auditoria (
  id              uuid primary key default gen_random_uuid(),
  tarea_id        uuid not null references public.tareas_auditoria (id) on delete cascade,
  tipo            text not null check (tipo in
                    ('asignada', 'pausada', 'reanudada', 'reasignada', 'finalizada', 'descartada')),
  actor_id        uuid not null references public.colaboradores (id),
  de_auditor_id   uuid null references public.colaboradores (id),
  a_auditor_id    uuid null references public.colaboradores (id),
  motivo          text null,
  automatico      boolean not null default false,
  creado_en       timestamptz not null default now()
);

create index eventos_tarea_auditoria_tarea_idx on public.eventos_tarea_auditoria (tarea_id, creado_en);

-- ---------------------------------------------------------------------
-- 5. Interventoría (Fase 2 — esqueleto, igual que en la versión Firestore)
-- ---------------------------------------------------------------------

create table public.proyectos (
  id                  uuid primary key default gen_random_uuid(),
  nombre              text not null,
  zona_frente         text,
  estado_general      text not null default 'en_curso' check (estado_general in ('en_curso', 'pausado', 'finalizado')),
  etapa_actual_indice int not null default 0,
  creado_por          uuid not null references public.colaboradores (id),
  creado_en           timestamptz not null default now()
);

create table public.etapas (
  proyecto_id                     uuid not null references public.proyectos (id) on delete cascade,
  indice                          int not null check (indice between 0 and 12),
  nombre                          text not null,
  fase                            text not null,
  rol                             text not null check (rol in ('analista', 'auditor')),
  permite_multiples_responsables  boolean not null,
  estado                          text not null default 'pendiente'
                                    check (estado in ('pendiente', 'en_curso', 'pausada', 'finalizada', 'descartada')),
  fecha_inicio                    timestamptz null,
  fecha_fin                       timestamptz null,
  ubicacion_entregable            text null,
  comentarios                     text null,
  etapas_revisadas_indices        int[] null,
  primary key (proyecto_id, indice)
);

create table public.etapa_responsables (
  proyecto_id       uuid not null,
  indice            int not null,
  colaborador_id    uuid not null references public.colaboradores (id),
  primary key (proyecto_id, indice, colaborador_id),
  foreign key (proyecto_id, indice) references public.etapas (proyecto_id, indice) on delete cascade
);

create table public.eventos_etapa (
  id            uuid primary key default gen_random_uuid(),
  proyecto_id   uuid not null,
  indice        int not null,
  tipo          text not null,
  actor_id      uuid not null references public.colaboradores (id),
  motivo        text null,
  creado_en     timestamptz not null default now(),
  foreign key (proyecto_id, indice) references public.etapas (proyecto_id, indice) on delete cascade
);

-- ---------------------------------------------------------------------
-- 6. Funciones auxiliares para RLS
-- ---------------------------------------------------------------------
--
-- SECURITY DEFINER + dueño del esquema (postgres) ⇒ estas funciones leen
-- `colaboradores` sin pasar de nuevo por RLS (el dueño de una tabla está
-- exento de sus propias políticas salvo que se use FORCE ROW LEVEL
-- SECURITY, que no usamos aquí). Esto evita recursión infinita: la
-- política de `colaboradores` puede llamar a estas funciones sin que ellas
-- a su vez disparen esa misma política.

create or replace function public.colaborador_activo()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.colaboradores c
    where c.id = auth.uid() and c.activo
  );
$$;

create or replace function public.es_coordinador_auditoria()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.colaboradores c
    where c.id = auth.uid() and c.activo and c.permiso_coordinador_auditoria
  );
$$;

create or replace function public.es_auditor()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.colaboradores c
    where c.id = auth.uid() and c.activo and c.permiso_auditor
  );
$$;

create or replace function public.participa_interventoria()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.colaboradores c
    where c.id = auth.uid() and c.activo and c.permiso_interventoria
  );
$$;

-- ---------------------------------------------------------------------
-- 7. Row Level Security
-- ---------------------------------------------------------------------

alter table public.colaboradores enable row level security;
alter table public.formularios enable row level security;
alter table public.importaciones enable row level security;
alter table public.tareas_auditoria enable row level security;
alter table public.tarea_auditoria_codigos enable row level security;
alter table public.eventos_tarea_auditoria enable row level security;
alter table public.proyectos enable row level security;
alter table public.etapas enable row level security;
alter table public.etapa_responsables enable row level security;
alter table public.eventos_etapa enable row level security;

-- --- colaboradores: cualquiera activo puede leer el directorio completo
-- (lo necesitan para ver nombres de auditores, etc.); solo coordinador
-- escribe. La creación de la cuenta de Auth + esta fila las hace la Edge
-- Function `colaboradores` con la llave de servicio (bypassa RLS), así que
-- aquí no se permite insert/update al rol `authenticated` en absoluto.
create policy "colaboradores_select" on public.colaboradores
  for select using (auth.uid() = id or colaborador_activo());

create policy "colaboradores_sin_escritura_directa" on public.colaboradores
  for all using (false) with check (false);

-- --- formularios: lectura para el equipo de auditoría; la importación
-- (insert/update) la hace solo la Edge Function `importar-sytex`.
create policy "formularios_select" on public.formularios
  for select using (es_auditor() or es_coordinador_auditoria());

create policy "formularios_sin_escritura_directa" on public.formularios
  for all using (false) with check (false);

-- --- importaciones: bitácora, solo lectura para coordinador.
create policy "importaciones_select" on public.importaciones
  for select using (es_coordinador_auditoria());

create policy "importaciones_sin_escritura_directa" on public.importaciones
  for all using (false) with check (false);

-- --- tareas_auditoria: el coordinador ve todas; el auditor solo las suyas.
-- Todas las escrituras (crear/pausar/reanudar/reasignar/descartar/
-- finalizar) pasan por la Edge Function `tareas-auditoria`.
create policy "tareas_auditoria_select" on public.tareas_auditoria
  for select using (es_coordinador_auditoria() or auditor_id = auth.uid());

create policy "tareas_auditoria_sin_escritura_directa" on public.tareas_auditoria
  for all using (false) with check (false);

create policy "tarea_auditoria_codigos_select" on public.tarea_auditoria_codigos
  for select using (
    exists (
      select 1 from public.tareas_auditoria t
      where t.id = tarea_id and (es_coordinador_auditoria() or t.auditor_id = auth.uid())
    )
  );

create policy "tarea_auditoria_codigos_sin_escritura_directa" on public.tarea_auditoria_codigos
  for all using (false) with check (false);

create policy "eventos_tarea_auditoria_select" on public.eventos_tarea_auditoria
  for select using (
    exists (
      select 1 from public.tareas_auditoria t
      where t.id = tarea_id and (es_coordinador_auditoria() or t.auditor_id = auth.uid())
    )
  );

create policy "eventos_tarea_auditoria_sin_escritura_directa" on public.eventos_tarea_auditoria
  for all using (false) with check (false);

-- --- Interventoría: placeholder conservador (igual que la versión
-- Firestore) hasta definir los permisos finales en la Fase 2.
create policy "proyectos_select" on public.proyectos
  for select using (participa_interventoria() or es_coordinador_auditoria());

create policy "proyectos_sin_escritura_directa" on public.proyectos
  for all using (false) with check (false);

create policy "etapas_select" on public.etapas
  for select using (participa_interventoria() or es_coordinador_auditoria());

create policy "etapas_sin_escritura_directa" on public.etapas
  for all using (false) with check (false);

create policy "etapa_responsables_select" on public.etapa_responsables
  for select using (participa_interventoria() or es_coordinador_auditoria());

create policy "etapa_responsables_sin_escritura_directa" on public.etapa_responsables
  for all using (false) with check (false);

create policy "eventos_etapa_select" on public.eventos_etapa
  for select using (participa_interventoria() or es_coordinador_auditoria());

create policy "eventos_etapa_sin_escritura_directa" on public.eventos_etapa
  for all using (false) with check (false);
