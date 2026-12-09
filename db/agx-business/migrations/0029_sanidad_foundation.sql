-- FASE 6A.1 -- SANIDAD: estructura base (catálogo, diagnósticos, tratamientos y
-- aplicaciones). Solo estructura: ningún código la usa hasta 6A.2 (backend).
-- Aplicar en producción únicamente desde main, con backup previo y autorización
-- explícita (bundle --version 29 del runner).
--
--   sanidad_productos      catálogo por organización (editable salvo tipo; ACTIVO | ARCHIVADO).
--                          Un producto mal clasificado se archiva y se crea otro del tipo correcto.
--   sanidad_diagnosticos   lo observado en un animal; admite UN cierre.
--   sanidad_tratamientos   el plan; admite UN cierre (FINALIZADO | SUSPENDIDO).
--   sanidad_aplicaciones   lo que el animal realmente recibió (vacuna o medicamento).
--
-- Los tres últimos son HECHOS inmutables: un error se ANULA (quién, cuándo, por
-- qué, con qué operación) y se registra otro. Nunca DELETE. Un registro cerrado
-- puede anularse después y conserva su cierre.
--
-- RETIRO: no tiene tabla; se deriva de cada aplicación ACTIVA. NULL = DESCONOCIDO
-- (nunca equivale a cero); 0 = sin retiro declarado. Los valores *_producto son
-- el snapshot del catálogo al registrar: cambiar el catálogo no altera el pasado.
-- Nada de esto certifica aptitud de carne o leche.
--
-- PRODUCTO LIBRE: producto_id es opcional; producto_nombre es obligatorio. Sin
-- producto_id no hay snapshot de retiro ni origen PRODUCTO.
--
-- Solo integridad ESTRUCTURAL. Quedan en el backend (6A.2): rol, situación del
-- animal (SALIDO / MUERTO / ANULADO), fechas del animal y fecha no futura,
-- dependencias entre registros y reutilización de un operation id entre tablas.
--
-- Actores (registrado_por, anulado_por, ...): uuid de la cuenta de la sesión
-- (Postgres-AGX, otra base): sin FK. organizacion_id: sin FK por lo mismo.
-- Las operaciones masivas NO están aquí (6E, migración propia).
--
-- Los guards comparan la fila completa (jsonb) salvo las columnas de anulación y
-- cierre: una columna futura nace inmutable sin tocar el trigger.
--
-- Aditiva: no modifica tablas ni datos existentes. Sin backfill. Requiere 0000-0028.
-- FORWARD-ONLY EN PRODUCCIÓN con datos: el _rollback solo sirve con las cuatro
-- tablas vacías.
create table agx.sanidad_productos (
  producto_id bigserial primary key,
  organizacion_id uuid not null,

  tipo varchar(12) not null,
  nombre_comercial varchar(160) not null,
  principio_activo varchar(200),
  concentracion varchar(80),
  unidad varchar(12),
  unidad_otra varchar(40),
  presentacion varchar(120),
  fabricante varchar(120),
  enfermedad_objetivo varchar(160),
  retiro_leche_horas integer,
  retiro_carne_dias integer,

  estado varchar(10) not null default 'ACTIVO',
  creado_por uuid not null,
  actualizado_por uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  client_operation_id uuid not null,
  intent_hash varchar(80) not null,

  constraint sanidad_productos_id_org_unique unique (producto_id, organizacion_id),
  constraint sanidad_productos_org_client_operation_key unique (organizacion_id, client_operation_id),
  constraint sanidad_productos_intent_hash_check check (intent_hash ~ '^v1:[0-9a-f]{64}$'),
  constraint sanidad_productos_tipo_check check (tipo in ('VACUNA', 'MEDICAMENTO', 'OTRO')),
  constraint sanidad_productos_estado_check check (estado in ('ACTIVO', 'ARCHIVADO')),
  constraint sanidad_productos_unidad_check
    check (unidad is null or unidad in ('ML', 'MG', 'G', 'UI', 'DOSIS', 'TABLETA', 'BOLO', 'OTRA')),
  constraint sanidad_productos_unidad_otra_check
    check ((unidad is not distinct from 'OTRA') = (unidad_otra is not null)),
  constraint sanidad_productos_retiro_rango_check check (
    (retiro_leche_horas is null or retiro_leche_horas between 0 and 8760)
    and (retiro_carne_dias is null or retiro_carne_dias between 0 and 3650)
  ),
  constraint sanidad_productos_updated_at_check check (isfinite(updated_at)),
  constraint sanidad_productos_textos_check check (
    (nombre_comercial is null or nombre_comercial ~ '[^[:space:]]')
    and (principio_activo is null or principio_activo ~ '[^[:space:]]')
    and (concentracion is null or concentracion ~ '[^[:space:]]')
    and (unidad_otra is null or unidad_otra ~ '[^[:space:]]')
    and (presentacion is null or presentacion ~ '[^[:space:]]')
    and (fabricante is null or fabricante ~ '[^[:space:]]')
    and (enfermedad_objetivo is null or enfermedad_objetivo ~ '[^[:space:]]')
  )
);

create table agx.sanidad_diagnosticos (
  diagnostico_id bigserial primary key,
  organizacion_id uuid not null,
  animal_id bigint not null,

  fecha_diagnostico date not null,
  diagnostico varchar(200) not null,
  sintomas text,
  severidad varchar(10),
  profesional varchar(120),
  profesional_registro varchar(60),

  responsable varchar(120) not null,
  observaciones text,

  registrado_por uuid not null,
  registrado_at timestamptz not null default now(),
  client_operation_id uuid not null,
  intent_hash varchar(80) not null,

  estado_registro varchar(10) not null default 'ACTIVO',
  anulado_por uuid,
  anulado_at timestamptz,
  motivo_anulacion text,
  anulacion_client_operation_id uuid,

  cierre_resultado varchar(12),
  cierre_fecha date,
  cierre_observaciones text,
  cierre_por uuid,
  cierre_at timestamptz,
  cierre_client_operation_id uuid,

  constraint sanidad_diagnosticos_animal_organizacion_fkey
    foreign key (animal_id, organizacion_id) references agx.animales (animal_id, organizacion_id),
  constraint sanidad_diagnosticos_id_animal_org_unique unique (diagnostico_id, animal_id, organizacion_id),
  constraint sanidad_diagnosticos_org_client_operation_key unique (organizacion_id, client_operation_id),
  constraint sanidad_diagnosticos_intent_hash_check check (intent_hash ~ '^v1:[0-9a-f]{64}$'),
  constraint sanidad_diagnosticos_observaciones_check check (observaciones is null or char_length(observaciones) <= 500),
  constraint sanidad_diagnosticos_estado_registro_check check (estado_registro in ('ACTIVO', 'ANULADO')),
  constraint sanidad_diagnosticos_anulacion_consistency_check check (
    (estado_registro = 'ACTIVO'
      and anulado_por is null and anulado_at is null and motivo_anulacion is null
      and anulacion_client_operation_id is null)
    or (estado_registro = 'ANULADO'
      and anulado_por is not null and anulado_at is not null
      and anulacion_client_operation_id is not null
      and motivo_anulacion is not null and motivo_anulacion ~ '[^[:space:]]'
      and char_length(motivo_anulacion) <= 500)
  ),
  constraint sanidad_diagnosticos_cierre_resultado_check
    check (cierre_resultado is null or cierre_resultado in ('RESUELTO', 'CRONICO', 'DESCARTADO', 'OTRO')),
  constraint sanidad_diagnosticos_cierre_consistency_check check (
    (cierre_resultado is null and cierre_fecha is null and cierre_observaciones is null
      and cierre_por is null and cierre_at is null and cierre_client_operation_id is null)
    or (cierre_resultado is not null and cierre_fecha is not null
      and cierre_por is not null and cierre_at is not null and cierre_client_operation_id is not null
      and (cierre_observaciones is null
        or (cierre_observaciones ~ '[^[:space:]]' and char_length(cierre_observaciones) <= 500)))
  ),
  constraint sanidad_diagnosticos_cierre_fecha_check
    check (cierre_fecha is null or (isfinite(cierre_fecha) and cierre_fecha >= fecha_diagnostico)),
  constraint sanidad_diagnosticos_fecha_check check (isfinite(fecha_diagnostico) and fecha_diagnostico >= date '1990-01-01'),
  constraint sanidad_diagnosticos_sintomas_check check (sintomas is null or char_length(sintomas) <= 1000),
  constraint sanidad_diagnosticos_severidad_check
    check (severidad is null or severidad in ('LEVE', 'MODERADA', 'GRAVE')),
  constraint sanidad_diagnosticos_textos_check check (
    (diagnostico is null or diagnostico ~ '[^[:space:]]')
    and (sintomas is null or sintomas ~ '[^[:space:]]')
    and (profesional is null or profesional ~ '[^[:space:]]')
    and (profesional_registro is null or profesional_registro ~ '[^[:space:]]')
    and (responsable is null or responsable ~ '[^[:space:]]')
    and (observaciones is null or observaciones ~ '[^[:space:]]')
  )
);

create table agx.sanidad_tratamientos (
  tratamiento_id bigserial primary key,
  organizacion_id uuid not null,
  animal_id bigint not null,

  diagnostico_id bigint,
  motivo varchar(200) not null,
  producto_id bigint,
  producto_nombre varchar(160) not null,
  principio_activo varchar(200),
  concentracion varchar(80),
  dosis numeric(12,4) not null,
  unidad varchar(12) not null,
  unidad_otra varchar(40),
  via varchar(16) not null,
  via_otra varchar(40),
  -- NULL = dosis única o no definida.
  frecuencia_horas integer,
  duracion_dias integer,
  fecha_inicio date not null,
  profesional varchar(120),
  profesional_registro varchar(60),

  responsable varchar(120) not null,
  observaciones text,

  registrado_por uuid not null,
  registrado_at timestamptz not null default now(),
  client_operation_id uuid not null,
  intent_hash varchar(80) not null,

  estado_registro varchar(10) not null default 'ACTIVO',
  anulado_por uuid,
  anulado_at timestamptz,
  motivo_anulacion text,
  anulacion_client_operation_id uuid,

  cierre_resultado varchar(12),
  cierre_fecha date,
  cierre_observaciones text,
  cierre_por uuid,
  cierre_at timestamptz,
  cierre_client_operation_id uuid,

  constraint sanidad_tratamientos_animal_organizacion_fkey
    foreign key (animal_id, organizacion_id) references agx.animales (animal_id, organizacion_id),
  constraint sanidad_tratamientos_id_animal_org_unique unique (tratamiento_id, animal_id, organizacion_id),
  constraint sanidad_tratamientos_org_client_operation_key unique (organizacion_id, client_operation_id),
  constraint sanidad_tratamientos_intent_hash_check check (intent_hash ~ '^v1:[0-9a-f]{64}$'),
  constraint sanidad_tratamientos_observaciones_check check (observaciones is null or char_length(observaciones) <= 500),
  constraint sanidad_tratamientos_estado_registro_check check (estado_registro in ('ACTIVO', 'ANULADO')),
  constraint sanidad_tratamientos_anulacion_consistency_check check (
    (estado_registro = 'ACTIVO'
      and anulado_por is null and anulado_at is null and motivo_anulacion is null
      and anulacion_client_operation_id is null)
    or (estado_registro = 'ANULADO'
      and anulado_por is not null and anulado_at is not null
      and anulacion_client_operation_id is not null
      and motivo_anulacion is not null and motivo_anulacion ~ '[^[:space:]]'
      and char_length(motivo_anulacion) <= 500)
  ),
  constraint sanidad_tratamientos_diagnostico_fkey
    foreign key (diagnostico_id, animal_id, organizacion_id)
    references agx.sanidad_diagnosticos (diagnostico_id, animal_id, organizacion_id),
  constraint sanidad_tratamientos_producto_fkey
    foreign key (producto_id, organizacion_id)
    references agx.sanidad_productos (producto_id, organizacion_id),
  constraint sanidad_tratamientos_cierre_resultado_check
    check (cierre_resultado is null or cierre_resultado in ('FINALIZADO', 'SUSPENDIDO')),
  constraint sanidad_tratamientos_cierre_consistency_check check (
    (cierre_resultado is null and cierre_fecha is null and cierre_observaciones is null
      and cierre_por is null and cierre_at is null and cierre_client_operation_id is null)
    or (cierre_resultado is not null and cierre_fecha is not null
      and cierre_por is not null and cierre_at is not null and cierre_client_operation_id is not null
      and (cierre_observaciones is null
        or (cierre_observaciones ~ '[^[:space:]]' and char_length(cierre_observaciones) <= 500)))
  ),
  constraint sanidad_tratamientos_cierre_fecha_check
    check (cierre_fecha is null or (isfinite(cierre_fecha) and cierre_fecha >= fecha_inicio)),
  constraint sanidad_tratamientos_suspendido_check
    check (cierre_resultado is distinct from 'SUSPENDIDO' or cierre_observaciones is not null),
  constraint sanidad_tratamientos_fecha_check check (isfinite(fecha_inicio) and fecha_inicio >= date '1990-01-01'),
  constraint sanidad_tratamientos_dosis_check check (dosis > 0 and dosis <> 'NaN'::numeric),
  constraint sanidad_tratamientos_unidad_check check (unidad in ('ML', 'MG', 'G', 'UI', 'DOSIS', 'TABLETA', 'BOLO', 'OTRA')),
  constraint sanidad_tratamientos_unidad_otra_check check ((unidad = 'OTRA') = (unidad_otra is not null)),
  constraint sanidad_tratamientos_via_check check (via in ('SUBCUTANEA', 'INTRAMUSCULAR', 'INTRAVENOSA', 'ORAL', 'TOPICA', 'INTRAMAMARIA',
      'INTRAUTERINA', 'INTRANASAL', 'OCULAR', 'OTRA')),
  constraint sanidad_tratamientos_via_otra_check check ((via = 'OTRA') = (via_otra is not null)),
  constraint sanidad_tratamientos_frecuencia_check
    check (frecuencia_horas is null or frecuencia_horas between 1 and 8760),
  constraint sanidad_tratamientos_duracion_check
    check (duracion_dias is null or duracion_dias between 1 and 3650),
  constraint sanidad_tratamientos_textos_check check (
    (motivo is null or motivo ~ '[^[:space:]]')
    and (producto_nombre is null or producto_nombre ~ '[^[:space:]]')
    and (principio_activo is null or principio_activo ~ '[^[:space:]]')
    and (concentracion is null or concentracion ~ '[^[:space:]]')
    and (unidad_otra is null or unidad_otra ~ '[^[:space:]]')
    and (via_otra is null or via_otra ~ '[^[:space:]]')
    and (profesional is null or profesional ~ '[^[:space:]]')
    and (profesional_registro is null or profesional_registro ~ '[^[:space:]]')
    and (responsable is null or responsable ~ '[^[:space:]]')
    and (observaciones is null or observaciones ~ '[^[:space:]]')
  )
);

create table agx.sanidad_aplicaciones (
  aplicacion_id bigserial primary key,
  organizacion_id uuid not null,
  animal_id bigint not null,

  tipo varchar(12) not null,
  tratamiento_id bigint,
  producto_id bigint,
  producto_nombre varchar(160) not null,
  principio_activo varchar(200),
  concentracion varchar(80),
  presentacion varchar(120),
  fabricante varchar(120),
  enfermedad_objetivo varchar(160),
  lote_producto varchar(80),
  fecha_vencimiento_producto date,
  dosis numeric(12,4) not null,
  unidad varchar(12) not null,
  unidad_otra varchar(40),
  via varchar(16) not null,
  via_otra varchar(40),
  fecha_aplicacion date not null,
  hora_aplicacion time(0),
  proxima_dosis date,

  -- NULL = DESCONOCIDO; 0 = sin retiro declarado.
  retiro_leche_horas integer,
  retiro_carne_dias integer,
  retiro_leche_horas_producto integer,
  retiro_carne_dias_producto integer,
  retiro_leche_origen varchar(12),
  retiro_carne_origen varchar(12),
  retiro_ajuste_motivo varchar(300),

  responsable varchar(120) not null,
  observaciones text,

  registrado_por uuid not null,
  registrado_at timestamptz not null default now(),
  client_operation_id uuid not null,
  intent_hash varchar(80) not null,

  estado_registro varchar(10) not null default 'ACTIVO',
  anulado_por uuid,
  anulado_at timestamptz,
  motivo_anulacion text,
  anulacion_client_operation_id uuid,

  constraint sanidad_aplicaciones_animal_organizacion_fkey
    foreign key (animal_id, organizacion_id) references agx.animales (animal_id, organizacion_id),
  constraint sanidad_aplicaciones_id_animal_org_unique unique (aplicacion_id, animal_id, organizacion_id),
  constraint sanidad_aplicaciones_org_client_operation_key unique (organizacion_id, client_operation_id),
  constraint sanidad_aplicaciones_intent_hash_check check (intent_hash ~ '^v1:[0-9a-f]{64}$'),
  constraint sanidad_aplicaciones_observaciones_check check (observaciones is null or char_length(observaciones) <= 500),
  constraint sanidad_aplicaciones_estado_registro_check check (estado_registro in ('ACTIVO', 'ANULADO')),
  constraint sanidad_aplicaciones_anulacion_consistency_check check (
    (estado_registro = 'ACTIVO'
      and anulado_por is null and anulado_at is null and motivo_anulacion is null
      and anulacion_client_operation_id is null)
    or (estado_registro = 'ANULADO'
      and anulado_por is not null and anulado_at is not null
      and anulacion_client_operation_id is not null
      and motivo_anulacion is not null and motivo_anulacion ~ '[^[:space:]]'
      and char_length(motivo_anulacion) <= 500)
  ),
  constraint sanidad_aplicaciones_tratamiento_fkey
    foreign key (tratamiento_id, animal_id, organizacion_id)
    references agx.sanidad_tratamientos (tratamiento_id, animal_id, organizacion_id),
  constraint sanidad_aplicaciones_producto_fkey
    foreign key (producto_id, organizacion_id)
    references agx.sanidad_productos (producto_id, organizacion_id),
  constraint sanidad_aplicaciones_tipo_check check (tipo in ('VACUNACION', 'MEDICAMENTO')),
  constraint sanidad_aplicaciones_vacunacion_check
    check (tipo <> 'VACUNACION' or (enfermedad_objetivo is not null and tratamiento_id is null)),
  constraint sanidad_aplicaciones_fecha_check check (isfinite(fecha_aplicacion) and fecha_aplicacion >= date '1990-01-01'),
  constraint sanidad_aplicaciones_proxima_dosis_check
    check (proxima_dosis is null or (isfinite(proxima_dosis) and proxima_dosis > fecha_aplicacion)),
  constraint sanidad_aplicaciones_vencimiento_check
    check (fecha_vencimiento_producto is null
      or (isfinite(fecha_vencimiento_producto) and fecha_vencimiento_producto >= date '1990-01-01')),
  constraint sanidad_aplicaciones_dosis_check check (dosis > 0 and dosis <> 'NaN'::numeric),
  constraint sanidad_aplicaciones_unidad_check check (unidad in ('ML', 'MG', 'G', 'UI', 'DOSIS', 'TABLETA', 'BOLO', 'OTRA')),
  constraint sanidad_aplicaciones_unidad_otra_check check ((unidad = 'OTRA') = (unidad_otra is not null)),
  constraint sanidad_aplicaciones_via_check check (via in ('SUBCUTANEA', 'INTRAMUSCULAR', 'INTRAVENOSA', 'ORAL', 'TOPICA', 'INTRAMAMARIA',
      'INTRAUTERINA', 'INTRANASAL', 'OCULAR', 'OTRA')),
  constraint sanidad_aplicaciones_via_otra_check check ((via = 'OTRA') = (via_otra is not null)),
  constraint sanidad_aplicaciones_retiro_rango_check check (
    (retiro_leche_horas is null or retiro_leche_horas between 0 and 8760)
    and (retiro_carne_dias is null or retiro_carne_dias between 0 and 3650)
    and (retiro_leche_horas_producto is null or retiro_leche_horas_producto between 0 and 8760)
    and (retiro_carne_dias_producto is null or retiro_carne_dias_producto between 0 and 3650)
  ),
  constraint sanidad_aplicaciones_retiro_snapshot_check check (
    producto_id is not null
    or (retiro_leche_horas_producto is null and retiro_carne_dias_producto is null)
  ),
  constraint sanidad_aplicaciones_retiro_leche_origen_check check (
    (retiro_leche_horas is null) = (retiro_leche_origen is null)
    and (retiro_leche_origen is null or retiro_leche_origen in ('PRODUCTO', 'PROFESIONAL', 'MANUAL'))
    and (retiro_leche_origen is distinct from 'PRODUCTO'
      or (producto_id is not null and retiro_leche_horas is not distinct from retiro_leche_horas_producto))
  ),
  constraint sanidad_aplicaciones_retiro_carne_origen_check check (
    (retiro_carne_dias is null) = (retiro_carne_origen is null)
    and (retiro_carne_origen is null or retiro_carne_origen in ('PRODUCTO', 'PROFESIONAL', 'MANUAL'))
    and (retiro_carne_origen is distinct from 'PRODUCTO'
      or (producto_id is not null and retiro_carne_dias is not distinct from retiro_carne_dias_producto))
  ),
  -- Apartarse de un retiro que el catálogo sí indicaba exige motivo.
  constraint sanidad_aplicaciones_retiro_ajuste_check check (
    retiro_ajuste_motivo is not null
    or ((retiro_leche_horas_producto is null
          or retiro_leche_horas is not distinct from retiro_leche_horas_producto)
      and (retiro_carne_dias_producto is null
          or retiro_carne_dias is not distinct from retiro_carne_dias_producto))
  ),
  constraint sanidad_aplicaciones_textos_check check (
    (producto_nombre is null or producto_nombre ~ '[^[:space:]]')
    and (principio_activo is null or principio_activo ~ '[^[:space:]]')
    and (concentracion is null or concentracion ~ '[^[:space:]]')
    and (presentacion is null or presentacion ~ '[^[:space:]]')
    and (fabricante is null or fabricante ~ '[^[:space:]]')
    and (enfermedad_objetivo is null or enfermedad_objetivo ~ '[^[:space:]]')
    and (lote_producto is null or lote_producto ~ '[^[:space:]]')
    and (unidad_otra is null or unidad_otra ~ '[^[:space:]]')
    and (via_otra is null or via_otra ~ '[^[:space:]]')
    and (retiro_ajuste_motivo is null or retiro_ajuste_motivo ~ '[^[:space:]]')
    and (responsable is null or responsable ~ '[^[:space:]]')
    and (observaciones is null or observaciones ~ '[^[:space:]]')
  )
);

-- Catálogo: un solo ACTIVO por (organización, tipo, nombre, concentración,
-- presentación), sin distinguir mayúsculas ni espacios sobrantes. NULL equivale a
-- '' (los CHECK impiden textos vacíos, así que no choca con un valor real).
create unique index sanidad_productos_activo_normalizado_key
  on agx.sanidad_productos (
    organizacion_id,
    tipo,
    (lower(btrim(regexp_replace(nombre_comercial, '[[:space:]]+', ' ', 'g')))),
    (lower(btrim(regexp_replace(coalesce(concentracion, ''), '[[:space:]]+', ' ', 'g')))),
    (lower(btrim(regexp_replace(coalesce(presentacion, ''), '[[:space:]]+', ' ', 'g'))))
  )
  where estado = 'ACTIVO';
create index sanidad_productos_org_updated_idx
  on agx.sanidad_productos (organizacion_id, updated_at, producto_id);

create unique index sanidad_diagnosticos_org_anulacion_operation_key
  on agx.sanidad_diagnosticos (organizacion_id, anulacion_client_operation_id)
  where anulacion_client_operation_id is not null;
create unique index sanidad_diagnosticos_org_cierre_operation_key
  on agx.sanidad_diagnosticos (organizacion_id, cierre_client_operation_id)
  where cierre_client_operation_id is not null;
create unique index sanidad_tratamientos_org_anulacion_operation_key
  on agx.sanidad_tratamientos (organizacion_id, anulacion_client_operation_id)
  where anulacion_client_operation_id is not null;
create unique index sanidad_tratamientos_org_cierre_operation_key
  on agx.sanidad_tratamientos (organizacion_id, cierre_client_operation_id)
  where cierre_client_operation_id is not null;
create unique index sanidad_aplicaciones_org_anulacion_operation_key
  on agx.sanidad_aplicaciones (organizacion_id, anulacion_client_operation_id)
  where anulacion_client_operation_id is not null;

create index sanidad_diagnosticos_animal_fecha_idx
  on agx.sanidad_diagnosticos (animal_id, fecha_diagnostico, diagnostico_id);
create index sanidad_tratamientos_animal_fecha_idx
  on agx.sanidad_tratamientos (animal_id, fecha_inicio, tratamiento_id);
create index sanidad_tratamientos_en_curso_idx
  on agx.sanidad_tratamientos (organizacion_id, fecha_inicio)
  where estado_registro = 'ACTIVO' and cierre_resultado is null;
create index sanidad_tratamientos_diagnostico_idx
  on agx.sanidad_tratamientos (diagnostico_id) where diagnostico_id is not null;
create index sanidad_aplicaciones_animal_fecha_idx
  on agx.sanidad_aplicaciones (animal_id, fecha_aplicacion, aplicacion_id);
create index sanidad_aplicaciones_tratamiento_idx
  on agx.sanidad_aplicaciones (tratamiento_id) where tratamiento_id is not null;
create index sanidad_aplicaciones_proxima_dosis_idx
  on agx.sanidad_aplicaciones (organizacion_id, proxima_dosis)
  where estado_registro = 'ACTIVO' and proxima_dosis is not null;
create index sanidad_aplicaciones_retiro_idx
  on agx.sanidad_aplicaciones (organizacion_id, fecha_aplicacion)
  where estado_registro = 'ACTIVO'
    and (retiro_leche_horas is null or retiro_leche_horas > 0
      or retiro_carne_dias is null or retiro_carne_dias > 0);

-- Guards: rigen también para conexiones distintas de la app (superusuario incluido).
create function agx.fn_sanidad_productos_guard() returns trigger
  language plpgsql
  as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'sanidad_productos: el catálogo no admite DELETE (archivar)'
      using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' then
    if new.estado is distinct from 'ACTIVO' then
      raise exception 'sanidad_productos: un producto se registra ACTIVO'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if row(new.producto_id, new.organizacion_id, new.tipo, new.creado_por, new.created_at,
         new.client_operation_id, new.intent_hash)
     is distinct from
     row(old.producto_id, old.organizacion_id, old.tipo, old.creado_por, old.created_at,
         old.client_operation_id, old.intent_hash) then
    raise exception 'sanidad_productos: identidad, tipo y origen del producto son inmutables (archivar + crear otro)'
      using errcode = 'check_violation';
  end if;
  if new.updated_at <= old.updated_at then
    raise exception 'sanidad_productos: updated_at debe avanzar'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create function agx.fn_sanidad_aplicaciones_guard() returns trigger
  language plpgsql
  as $$
declare
  mutables constant text[] := array['estado_registro', 'anulado_por', 'anulado_at', 'motivo_anulacion',
    'anulacion_client_operation_id'];
begin
  if tg_op = 'DELETE' then
    raise exception 'sanidad_aplicaciones: el historial sanitario no admite DELETE'
      using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' then
    if new.estado_registro is distinct from 'ACTIVO' then
      raise exception 'sanidad_aplicaciones: un registro nace ACTIVO'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.estado_registro = 'ANULADO' then
    raise exception 'sanidad_aplicaciones: un registro ANULADO es inmutable'
      using errcode = 'check_violation';
  end if;
  if (to_jsonb(new) - mutables) is distinct from (to_jsonb(old) - mutables) then
    raise exception 'sanidad_aplicaciones: el contenido es inmutable (anular + registrar uno nuevo)'
      using errcode = 'check_violation';
  end if;
  if new.estado_registro is distinct from 'ANULADO' then
    raise exception 'sanidad_aplicaciones: solo se admite la transición ACTIVO -> ANULADO'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create function agx.fn_sanidad_diagnosticos_guard() returns trigger
  language plpgsql
  as $$
declare
  mutables constant text[] := array['estado_registro', 'anulado_por', 'anulado_at', 'motivo_anulacion',
    'anulacion_client_operation_id', 'cierre_resultado', 'cierre_fecha', 'cierre_observaciones',
    'cierre_por', 'cierre_at', 'cierre_client_operation_id'];
  cambia_cierre boolean;
begin
  if tg_op = 'DELETE' then
    raise exception 'sanidad_diagnosticos: el historial sanitario no admite DELETE'
      using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' then
    if new.estado_registro is distinct from 'ACTIVO' then
      raise exception 'sanidad_diagnosticos: un registro nace ACTIVO'
        using errcode = 'check_violation';
    end if;
    if new.cierre_resultado is not null then
      raise exception 'sanidad_diagnosticos: un registro nace sin cierre'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.estado_registro = 'ANULADO' then
    raise exception 'sanidad_diagnosticos: un registro ANULADO es inmutable'
      using errcode = 'check_violation';
  end if;
  if (to_jsonb(new) - mutables) is distinct from (to_jsonb(old) - mutables) then
    raise exception 'sanidad_diagnosticos: el contenido es inmutable (anular + registrar uno nuevo)'
      using errcode = 'check_violation';
  end if;
  cambia_cierre := row(new.cierre_resultado, new.cierre_fecha, new.cierre_observaciones,
                       new.cierre_por, new.cierre_at, new.cierre_client_operation_id)
    is distinct from
    row(old.cierre_resultado, old.cierre_fecha, old.cierre_observaciones,
        old.cierre_por, old.cierre_at, old.cierre_client_operation_id);
  if cambia_cierre and old.cierre_resultado is not null then
    raise exception 'sanidad_diagnosticos: el cierre es único e inmutable'
      using errcode = 'check_violation';
  end if;
  if new.estado_registro = 'ANULADO' then
    if cambia_cierre then
      raise exception 'sanidad_diagnosticos: cerrar y anular son operaciones distintas'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if not cambia_cierre then
    raise exception 'sanidad_diagnosticos: solo se admite cerrar una vez o anular'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create function agx.fn_sanidad_tratamientos_guard() returns trigger
  language plpgsql
  as $$
declare
  mutables constant text[] := array['estado_registro', 'anulado_por', 'anulado_at', 'motivo_anulacion',
    'anulacion_client_operation_id', 'cierre_resultado', 'cierre_fecha', 'cierre_observaciones',
    'cierre_por', 'cierre_at', 'cierre_client_operation_id'];
  cambia_cierre boolean;
begin
  if tg_op = 'DELETE' then
    raise exception 'sanidad_tratamientos: el historial sanitario no admite DELETE'
      using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' then
    if new.estado_registro is distinct from 'ACTIVO' then
      raise exception 'sanidad_tratamientos: un registro nace ACTIVO'
        using errcode = 'check_violation';
    end if;
    if new.cierre_resultado is not null then
      raise exception 'sanidad_tratamientos: un registro nace sin cierre'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.estado_registro = 'ANULADO' then
    raise exception 'sanidad_tratamientos: un registro ANULADO es inmutable'
      using errcode = 'check_violation';
  end if;
  if (to_jsonb(new) - mutables) is distinct from (to_jsonb(old) - mutables) then
    raise exception 'sanidad_tratamientos: el contenido es inmutable (anular + registrar uno nuevo)'
      using errcode = 'check_violation';
  end if;
  cambia_cierre := row(new.cierre_resultado, new.cierre_fecha, new.cierre_observaciones,
                       new.cierre_por, new.cierre_at, new.cierre_client_operation_id)
    is distinct from
    row(old.cierre_resultado, old.cierre_fecha, old.cierre_observaciones,
        old.cierre_por, old.cierre_at, old.cierre_client_operation_id);
  if cambia_cierre and old.cierre_resultado is not null then
    raise exception 'sanidad_tratamientos: el cierre es único e inmutable'
      using errcode = 'check_violation';
  end if;
  if new.estado_registro = 'ANULADO' then
    if cambia_cierre then
      raise exception 'sanidad_tratamientos: cerrar y anular son operaciones distintas'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if not cambia_cierre then
    raise exception 'sanidad_tratamientos: solo se admite cerrar una vez o anular'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

alter function agx.fn_sanidad_productos_guard() owner to agx_owner;
create trigger sanidad_productos_guard
  before insert or update or delete on agx.sanidad_productos
  for each row execute function agx.fn_sanidad_productos_guard();
alter table agx.sanidad_productos owner to agx_owner;
alter table agx.sanidad_productos enable row level security;
alter table agx.sanidad_productos force row level security;
create policy sanidad_productos_tenant_isolation on agx.sanidad_productos
  for all
  using (organizacion_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
  with check (organizacion_id = nullif(current_setting('app.current_org_id', true), '')::uuid);

alter function agx.fn_sanidad_diagnosticos_guard() owner to agx_owner;
create trigger sanidad_diagnosticos_guard
  before insert or update or delete on agx.sanidad_diagnosticos
  for each row execute function agx.fn_sanidad_diagnosticos_guard();
alter table agx.sanidad_diagnosticos owner to agx_owner;
alter table agx.sanidad_diagnosticos enable row level security;
alter table agx.sanidad_diagnosticos force row level security;
create policy sanidad_diagnosticos_tenant_isolation on agx.sanidad_diagnosticos
  for all
  using (organizacion_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
  with check (organizacion_id = nullif(current_setting('app.current_org_id', true), '')::uuid);

alter function agx.fn_sanidad_tratamientos_guard() owner to agx_owner;
create trigger sanidad_tratamientos_guard
  before insert or update or delete on agx.sanidad_tratamientos
  for each row execute function agx.fn_sanidad_tratamientos_guard();
alter table agx.sanidad_tratamientos owner to agx_owner;
alter table agx.sanidad_tratamientos enable row level security;
alter table agx.sanidad_tratamientos force row level security;
create policy sanidad_tratamientos_tenant_isolation on agx.sanidad_tratamientos
  for all
  using (organizacion_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
  with check (organizacion_id = nullif(current_setting('app.current_org_id', true), '')::uuid);

alter function agx.fn_sanidad_aplicaciones_guard() owner to agx_owner;
create trigger sanidad_aplicaciones_guard
  before insert or update or delete on agx.sanidad_aplicaciones
  for each row execute function agx.fn_sanidad_aplicaciones_guard();
alter table agx.sanidad_aplicaciones owner to agx_owner;
alter table agx.sanidad_aplicaciones enable row level security;
alter table agx.sanidad_aplicaciones force row level security;
create policy sanidad_aplicaciones_tenant_isolation on agx.sanidad_aplicaciones
  for all
  using (organizacion_id = nullif(current_setting('app.current_org_id', true), '')::uuid)
  with check (organizacion_id = nullif(current_setting('app.current_org_id', true), '')::uuid);

-- Mínimo privilegio: sin DELETE ni TRUNCATE; UPDATE solo por columna.
grant select, insert on agx.sanidad_productos to agx_app;
grant select, insert on agx.sanidad_diagnosticos to agx_app;
grant select, insert on agx.sanidad_tratamientos to agx_app;
grant select, insert on agx.sanidad_aplicaciones to agx_app;
grant update (
  nombre_comercial, principio_activo, concentracion, unidad, unidad_otra, presentacion, fabricante,
  enfermedad_objetivo, retiro_leche_horas, retiro_carne_dias, estado, actualizado_por, updated_at
) on agx.sanidad_productos to agx_app;
grant update (
  estado_registro, anulado_por, anulado_at, motivo_anulacion, anulacion_client_operation_id,
  cierre_resultado, cierre_fecha, cierre_observaciones, cierre_por, cierre_at, cierre_client_operation_id
) on agx.sanidad_diagnosticos to agx_app;
grant update (
  estado_registro, anulado_por, anulado_at, motivo_anulacion, anulacion_client_operation_id,
  cierre_resultado, cierre_fecha, cierre_observaciones, cierre_por, cierre_at, cierre_client_operation_id
) on agx.sanidad_tratamientos to agx_app;
grant update (
  estado_registro, anulado_por, anulado_at, motivo_anulacion, anulacion_client_operation_id
) on agx.sanidad_aplicaciones to agx_app;
grant usage, select on sequence agx.sanidad_productos_producto_id_seq to agx_app;
grant usage, select on sequence agx.sanidad_diagnosticos_diagnostico_id_seq to agx_app;
grant usage, select on sequence agx.sanidad_tratamientos_tratamiento_id_seq to agx_app;
grant usage, select on sequence agx.sanidad_aplicaciones_aplicacion_id_seq to agx_app;

comment on table agx.sanidad_productos is
  'FASE 6A.1: catálogo sanitario por organización. Editable y archivable; nunca DELETE. Los registros guardan snapshot: editarlo no altera el historial.';
comment on table agx.sanidad_diagnosticos is
  'FASE 6A.1: diagnósticos por animal. Inmutable salvo UN cierre y ACTIVO -> ANULADO; nunca DELETE.';
comment on table agx.sanidad_tratamientos is
  'FASE 6A.1: plan de tratamiento por animal. Inmutable salvo UN cierre y ACTIVO -> ANULADO; nunca DELETE. Las dosis reales están en sanidad_aplicaciones; el fin previsto se deriva.';
comment on table agx.sanidad_aplicaciones is
  'FASE 6A.1: vacunas y medicamentos realmente aplicados -- única fuente del retiro. Inmutable salvo ACTIVO -> ANULADO; nunca DELETE.';
comment on column agx.sanidad_aplicaciones.producto_id is
  'Producto del catálogo de la misma organización. NULL = producto libre (solo producto_nombre).';
comment on column agx.sanidad_aplicaciones.retiro_leche_horas is
  'Retiro de leche usado, en horas desde la aplicación. NULL = DESCONOCIDO; 0 = sin retiro declarado.';
comment on column agx.sanidad_aplicaciones.retiro_carne_dias is
  'Retiro de carne usado, en días desde la aplicación. NULL = DESCONOCIDO; 0 = sin retiro declarado.';
comment on column agx.sanidad_aplicaciones.retiro_leche_horas_producto is
  'Snapshot del retiro de leche que indicaba el catálogo al registrar.';
comment on column agx.sanidad_aplicaciones.retiro_carne_dias_producto is
  'Snapshot del retiro de carne que indicaba el catálogo al registrar.';
