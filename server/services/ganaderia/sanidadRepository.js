// FASE 6A.2 -- Sanidad individual contra Postgres-AGX-Business (0029):
// catálogo (agx.sanidad_productos) y hechos por animal (agx.sanidad_diagnosticos,
// agx.sanidad_tratamientos, agx.sanidad_aplicaciones). Mismo contrato que
// pesajes / reproducción: `organizacionId`, `actorCuentaId` y `rol` llegan YA
// resueltos por la sesión (req.ganaderiaAuth, nunca del cliente) y todo corre
// en withOrganizacionTransaction; RLS+FORCE aísla y un animal o registro de
// otra organización es indistinguible de uno inexistente (404).
//
// Las reglas de dominio son las del motor compartido
// (engine/sanidadRegistro.js); aquí solo se cargan y bloquean los datos.
//
// IDEMPOTENCIA: un clientOperationId identifica UNA operación sanitaria entre
// las cuatro tablas y sus tres columnas de operación (alta, cierre,
// anulación). La base solo impide duplicados dentro de cada columna; la
// reutilización ENTRE tablas/columnas se comprueba aquí (buscarOperacion),
// bajo el bloqueo de operación. Mismo id + misma intención -> yaExistia;
// distinta -> 409 CLIENT_OPERATION_ID_REUSED. El conflicto de transporte se
// evalúa antes que el de negocio.
//
// BLOQUEOS (orden FIJO en toda escritura -> sin interbloqueos):
//   1. pg_advisory_xact_lock('ganaderia_sanidad:<org>:<op>')   operación;
//   2. pg_advisory_xact_lock('ganaderia_sanidad_animal:<org>:<animal>') +
//      animal FOR SHARE (salida/muerte/anulación del animal usan FOR UPDATE:
//      esperan al COMMIT y ven este hecho);
//   3. diagnóstico; 4. tratamiento; 5. aplicación (FOR UPDATE si se cierra o
//      anula, FOR SHARE si solo se referencia); el producto del catálogo, al
//      final y FOR SHARE (su edición solo bloquea su propia fila).
//
// SNAPSHOT DEL PRODUCTO (registros con productoId): resolverSnapshot separa la
// fuente. CATALOGO_ACTUAL (por defecto y ÚNICA de la ruta HTTP, que solo pasa
// { actorCuentaId, rol }) lee el producto vigente y valida estado/tipo.
// SNAPSHOT_PREVALIDADO (opción interna `snapshot`, reservada a la
// infraestructura futura de sync offline) persiste el snapshot recibido TAL
// CUAL, sin leer ni sustituir sus valores por el catálogo vigente; el tenant
// del productoId lo garantiza la FK compuesta (producto_id, organizacion_id).
// Nunca toca el Postgres legacy (server/db.js).
import { withOrganizacionTransaction } from '../../db/agxBusinessPool.js';
import {
  ACCIONES_SANIDAD,
  FUENTES_SNAPSHOT,
  clasificarRetiro,
  estadoTratamiento,
  finPrevistoTratamiento,
  reglaAnulacion,
  reglaAplicacionContraTratamiento,
  reglaCierre,
  reglaFechaContraAnimal,
  reglaProductoUsable,
  reglaRetiros,
  reglaSituacionAnimal,
  reglaSnapshotPrevalidado,
  reglaTipoAplicacion,
  reglaTratamientoContraDiagnostico,
  snapshotDesdePrevalidado,
  snapshotProducto,
} from './engine/sanidadRegistro.js';
import { computeSanidadIntentHash } from './sanidadIntentHash.js';
import { assertProductoConsistente } from './sanidadValidation.js';

const PRODUCTO_NORMALIZADO_UNIQUE_INDEX = 'sanidad_productos_activo_normalizado_key';
const OPERATION_CONSTRAINTS = new Set([
  'sanidad_productos_org_client_operation_key',
  'sanidad_diagnosticos_org_client_operation_key',
  'sanidad_tratamientos_org_client_operation_key',
  'sanidad_aplicaciones_org_client_operation_key',
  'sanidad_diagnosticos_org_anulacion_operation_key',
  'sanidad_diagnosticos_org_cierre_operation_key',
  'sanidad_tratamientos_org_anulacion_operation_key',
  'sanidad_tratamientos_org_cierre_operation_key',
  'sanidad_aplicaciones_org_anulacion_operation_key',
]);

function semanticError(code, status, message) {
  return Object.assign(new Error(message || code), { status, code });
}

function lanzar(regla) {
  if (regla) throw semanticError(regla.code, regla.status, regla.message);
}

const errorReused = () => semanticError(
  'CLIENT_OPERATION_ID_REUSED',
  409,
  'Esta operación ya fue registrada con datos distintos. Revisa la sanidad del animal.',
);

const PRODUCTO_FKEYS = new Set(['sanidad_tratamientos_producto_fkey', 'sanidad_aplicaciones_producto_fkey']);

/**
 * 23505 de una columna de operación -> 409; del catálogo normalizado -> 409
 * PRODUCTO_DUPLICADO; 23503 del producto (snapshot prevalidado con un
 * productoId de otra organización o inexistente) -> 404 PRODUCTO_NOT_FOUND.
 */
function traducirUnique(error) {
  if (error?.code === '23503' && PRODUCTO_FKEYS.has(error.constraint)) {
    return semanticError('PRODUCTO_NOT_FOUND', 404, 'Producto no encontrado en el catálogo.');
  }
  if (error?.code === '23505' && OPERATION_CONSTRAINTS.has(error.constraint)) return errorReused();
  if (error?.code === '23505' && error.constraint === PRODUCTO_NORMALIZADO_UNIQUE_INDEX) {
    return semanticError('PRODUCTO_DUPLICADO', 409, 'Ya existe un producto activo con ese tipo, nombre, concentración y presentación.');
  }
  return error;
}

async function ejecutar(client, sql, params) {
  try {
    return await client.query(sql, params);
  } catch (error) {
    throw traducirUnique(error);
  }
}

const TS = (col) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const D = (col) => `to_char(${col}, 'YYYY-MM-DD')`;
const num = (v) => (v === null || v === undefined ? null : Number(v));

// ---------------------------------------------------------------------------
// Serialización pública: nunca expone actores (registrado_por, anulado_por,
// cierre_por, creado_por, actualizado_por), client_operation_id de ningún
// tipo ni intent_hash.
// ---------------------------------------------------------------------------
const PRODUCTO_COLUMNS = `
  p.producto_id::text as producto_id, p.tipo, p.nombre_comercial, p.principio_activo, p.concentracion,
  p.unidad, p.unidad_otra, p.presentacion, p.fabricante, p.enfermedad_objetivo,
  p.retiro_leche_horas, p.retiro_carne_dias, p.estado,
  ${TS('p.created_at')} as created_at, ${TS('p.updated_at')} as updated_at`;

export function serializeProducto(row) {
  return {
    productoId: row.producto_id,
    tipo: row.tipo,
    nombreComercial: row.nombre_comercial,
    principioActivo: row.principio_activo ?? null,
    concentracion: row.concentracion ?? null,
    unidad: row.unidad ?? null,
    unidadOtra: row.unidad_otra ?? null,
    presentacion: row.presentacion ?? null,
    fabricante: row.fabricante ?? null,
    enfermedadObjetivo: row.enfermedad_objetivo ?? null,
    retiroLecheHoras: row.retiro_leche_horas ?? null,
    retiroCarneDias: row.retiro_carne_dias ?? null,
    estado: row.estado,
    creadoEn: row.created_at,
    actualizadoEn: row.updated_at,
  };
}

const ANULACION_COLUMNS = (t) => `${t}.estado_registro, ${t}.motivo_anulacion, ${TS(`${t}.anulado_at`)} as anulado_at,
  ${TS(`${t}.registrado_at`)} as registrado_at`;
const CIERRE_COLUMNS = (t) => `${t}.cierre_resultado, ${D(`${t}.cierre_fecha`)} as cierre_fecha, ${t}.cierre_observaciones,
  ${TS(`${t}.cierre_at`)} as cierre_at`;

function anulacionPublica(row) {
  return row.estado_registro === 'ANULADO' ? { anuladoEn: row.anulado_at, motivo: row.motivo_anulacion } : null;
}

function cierrePublico(row) {
  return row.cierre_resultado
    ? { resultado: row.cierre_resultado, fecha: row.cierre_fecha, observaciones: row.cierre_observaciones ?? null, cerradoEn: row.cierre_at }
    : null;
}

const DIAGNOSTICO_COLUMNS = `
  d.diagnostico_id::text as diagnostico_id, d.animal_id::text as animal_id, ${D('d.fecha_diagnostico')} as fecha_diagnostico,
  d.diagnostico, d.sintomas, d.severidad, d.profesional, d.profesional_registro, d.responsable, d.observaciones,
  ${ANULACION_COLUMNS('d')}, ${CIERRE_COLUMNS('d')}`;

export function serializeDiagnostico(row) {
  return {
    diagnosticoId: row.diagnostico_id,
    animalId: row.animal_id,
    fechaDiagnostico: row.fecha_diagnostico,
    diagnostico: row.diagnostico,
    sintomas: row.sintomas ?? null,
    severidad: row.severidad ?? null,
    profesional: row.profesional ?? null,
    profesionalRegistro: row.profesional_registro ?? null,
    responsable: row.responsable,
    observaciones: row.observaciones ?? null,
    estadoRegistro: row.estado_registro,
    cierre: cierrePublico(row),
    anulacion: anulacionPublica(row),
    registradoEn: row.registrado_at,
  };
}

const TRATAMIENTO_COLUMNS = `
  t.tratamiento_id::text as tratamiento_id, t.animal_id::text as animal_id, t.diagnostico_id::text as diagnostico_id,
  t.motivo, t.producto_id::text as producto_id, t.producto_nombre, t.principio_activo, t.concentracion,
  t.dosis::text as dosis, t.unidad, t.unidad_otra, t.via, t.via_otra, t.frecuencia_horas, t.duracion_dias,
  ${D('t.fecha_inicio')} as fecha_inicio, t.profesional, t.profesional_registro, t.responsable, t.observaciones,
  ${ANULACION_COLUMNS('t')}, ${CIERRE_COLUMNS('t')}`;

export function serializeTratamiento(row) {
  const t = {
    tratamientoId: row.tratamiento_id,
    animalId: row.animal_id,
    diagnosticoId: row.diagnostico_id ?? null,
    motivo: row.motivo,
    productoId: row.producto_id ?? null,
    productoNombre: row.producto_nombre,
    principioActivo: row.principio_activo ?? null,
    concentracion: row.concentracion ?? null,
    dosis: num(row.dosis),
    unidad: row.unidad,
    unidadOtra: row.unidad_otra ?? null,
    via: row.via,
    viaOtra: row.via_otra ?? null,
    frecuenciaHoras: row.frecuencia_horas ?? null,
    duracionDias: row.duracion_dias ?? null,
    fechaInicio: row.fecha_inicio,
    profesional: row.profesional ?? null,
    profesionalRegistro: row.profesional_registro ?? null,
    responsable: row.responsable,
    observaciones: row.observaciones ?? null,
    estadoRegistro: row.estado_registro,
    cierre: cierrePublico(row),
    anulacion: anulacionPublica(row),
    registradoEn: row.registrado_at,
  };
  t.estado = estadoTratamiento(t);
  t.finPrevisto = finPrevistoTratamiento(t);
  return t;
}

const APLICACION_COLUMNS = `
  a.aplicacion_id::text as aplicacion_id, a.animal_id::text as animal_id, a.tipo, a.tratamiento_id::text as tratamiento_id,
  a.producto_id::text as producto_id, a.producto_nombre, a.principio_activo, a.concentracion, a.presentacion, a.fabricante,
  a.enfermedad_objetivo, a.lote_producto, ${D('a.fecha_vencimiento_producto')} as fecha_vencimiento_producto,
  a.dosis::text as dosis, a.unidad, a.unidad_otra, a.via, a.via_otra, ${D('a.fecha_aplicacion')} as fecha_aplicacion,
  to_char(a.hora_aplicacion, 'HH24:MI') as hora_aplicacion, ${D('a.proxima_dosis')} as proxima_dosis,
  a.retiro_leche_horas, a.retiro_carne_dias, a.retiro_leche_horas_producto, a.retiro_carne_dias_producto,
  a.retiro_leche_origen, a.retiro_carne_origen, a.retiro_ajuste_motivo, a.responsable, a.observaciones,
  ${ANULACION_COLUMNS('a')}`;

export function serializeAplicacion(row) {
  return {
    aplicacionId: row.aplicacion_id,
    animalId: row.animal_id,
    tipo: row.tipo,
    tratamientoId: row.tratamiento_id ?? null,
    productoId: row.producto_id ?? null,
    productoNombre: row.producto_nombre,
    principioActivo: row.principio_activo ?? null,
    concentracion: row.concentracion ?? null,
    presentacion: row.presentacion ?? null,
    fabricante: row.fabricante ?? null,
    enfermedadObjetivo: row.enfermedad_objetivo ?? null,
    loteProducto: row.lote_producto ?? null,
    fechaVencimientoProducto: row.fecha_vencimiento_producto ?? null,
    dosis: num(row.dosis),
    unidad: row.unidad,
    unidadOtra: row.unidad_otra ?? null,
    via: row.via,
    viaOtra: row.via_otra ?? null,
    fechaAplicacion: row.fecha_aplicacion,
    horaAplicacion: row.hora_aplicacion ?? null,
    proximaDosis: row.proxima_dosis ?? null,
    retiro: {
      leche: {
        horas: row.retiro_leche_horas ?? null,
        estado: clasificarRetiro(row.retiro_leche_horas),
        origen: row.retiro_leche_origen ?? null,
        horasProducto: row.retiro_leche_horas_producto ?? null,
      },
      carne: {
        dias: row.retiro_carne_dias ?? null,
        estado: clasificarRetiro(row.retiro_carne_dias),
        origen: row.retiro_carne_origen ?? null,
        diasProducto: row.retiro_carne_dias_producto ?? null,
      },
      ajusteMotivo: row.retiro_ajuste_motivo ?? null,
    },
    responsable: row.responsable,
    observaciones: row.observaciones ?? null,
    estadoRegistro: row.estado_registro,
    anulacion: anulacionPublica(row),
    registradoEn: row.registrado_at,
  };
}

// ---------------------------------------------------------------------------
// Lecturas puntuales (transacción YA abierta)
// ---------------------------------------------------------------------------
async function fetchProducto(client, productoId, { lock = '' } = {}) {
  const r = await client.query(`select ${PRODUCTO_COLUMNS} from agx.sanidad_productos p where p.producto_id = $1 ${lock}`, [productoId]);
  return r.rows[0] ? serializeProducto(r.rows[0]) : null;
}

async function fetchDiagnostico(client, animalId, diagnosticoId, { lock = '' } = {}) {
  const r = await client.query(
    `select ${DIAGNOSTICO_COLUMNS} from agx.sanidad_diagnosticos d where d.diagnostico_id = $1 and d.animal_id = $2 ${lock}`,
    [diagnosticoId, animalId],
  );
  return r.rows[0] ? serializeDiagnostico(r.rows[0]) : null;
}

async function fetchTratamiento(client, animalId, tratamientoId, { lock = '' } = {}) {
  const r = await client.query(
    `select ${TRATAMIENTO_COLUMNS} from agx.sanidad_tratamientos t where t.tratamiento_id = $1 and t.animal_id = $2 ${lock}`,
    [tratamientoId, animalId],
  );
  return r.rows[0] ? serializeTratamiento(r.rows[0]) : null;
}

async function fetchAplicacion(client, animalId, aplicacionId, { lock = '' } = {}) {
  const r = await client.query(
    `select ${APLICACION_COLUMNS} from agx.sanidad_aplicaciones a where a.aplicacion_id = $1 and a.animal_id = $2 ${lock}`,
    [aplicacionId, animalId],
  );
  return r.rows[0] ? serializeAplicacion(r.rows[0]) : null;
}

async function fetchAnimalSanidad(client, animalId, { forShare = false } = {}) {
  const r = await client.query(
    `select animal_id::text as animal_id, estado, estado_operativo,
            ${D('fecha_nacimiento')} as fecha_nacimiento, ${D('fecha_ingreso')} as fecha_ingreso, ${D('cierre_fecha')} as cierre_fecha
       from agx.animales where animal_id = $1${forShare ? ' for share' : ''}`,
    [animalId],
  );
  const row = r.rows[0];
  return row ? {
    animalId: row.animal_id,
    estado: row.estado,
    estadoOperativo: row.estado_operativo,
    fechaNacimiento: row.fecha_nacimiento,
    fechaIngreso: row.fecha_ingreso,
    cierreFecha: row.cierre_fecha,
  } : null;
}

// ---------------------------------------------------------------------------
// Bloqueos e idempotencia
// ---------------------------------------------------------------------------
async function lockOperacion(client, organizacionId, clientOperationId) {
  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`ganaderia_sanidad:${organizacionId}:${clientOperationId}`]);
}

/** Bloqueo 2: serializa toda escritura sanitaria del animal y lo fija FOR SHARE. */
async function bloquearAnimal(client, organizacionId, animalId) {
  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`ganaderia_sanidad_animal:${organizacionId}:${animalId}`]);
  const animal = await fetchAnimalSanidad(client, animalId, { forShare: true });
  if (!animal) throw semanticError('ANIMAL_NOT_FOUND', 404, 'Animal no encontrado.');
  return animal;
}

/**
 * Todas las huellas de un clientOperationId en Sanidad (cuatro tablas, tres
 * columnas de operación). Tenant por RLS y, además, filtro explícito.
 */
async function buscarOperacion(client, organizacionId, clientOperationId) {
  const r = await client.query(
    `select 'PRODUCTO' as entidad, 'ALTA' as accion, producto_id::text as id, null::text as animal_id, intent_hash,
            null::text as motivo, null::text as resultado, null::text as fecha, null::text as observaciones
       from agx.sanidad_productos where organizacion_id = $1 and client_operation_id = $2
     union all
     select 'DIAGNOSTICO', 'ALTA', diagnostico_id::text, animal_id::text, intent_hash, null, null, null, null
       from agx.sanidad_diagnosticos where organizacion_id = $1 and client_operation_id = $2
     union all
     select 'DIAGNOSTICO', 'ANULACION', diagnostico_id::text, animal_id::text, null, motivo_anulacion, null, null, null
       from agx.sanidad_diagnosticos where organizacion_id = $1 and anulacion_client_operation_id = $2
     union all
     select 'DIAGNOSTICO', 'CIERRE', diagnostico_id::text, animal_id::text, null, null, cierre_resultado,
            ${D('cierre_fecha')}, cierre_observaciones
       from agx.sanidad_diagnosticos where organizacion_id = $1 and cierre_client_operation_id = $2
     union all
     select 'TRATAMIENTO', 'ALTA', tratamiento_id::text, animal_id::text, intent_hash, null, null, null, null
       from agx.sanidad_tratamientos where organizacion_id = $1 and client_operation_id = $2
     union all
     select 'TRATAMIENTO', 'ANULACION', tratamiento_id::text, animal_id::text, null, motivo_anulacion, null, null, null
       from agx.sanidad_tratamientos where organizacion_id = $1 and anulacion_client_operation_id = $2
     union all
     select 'TRATAMIENTO', 'CIERRE', tratamiento_id::text, animal_id::text, null, null, cierre_resultado,
            ${D('cierre_fecha')}, cierre_observaciones
       from agx.sanidad_tratamientos where organizacion_id = $1 and cierre_client_operation_id = $2
     union all
     select 'APLICACION', 'ALTA', aplicacion_id::text, animal_id::text, intent_hash, null, null, null, null
       from agx.sanidad_aplicaciones where organizacion_id = $1 and client_operation_id = $2
     union all
     select 'APLICACION', 'ANULACION', aplicacion_id::text, animal_id::text, null, motivo_anulacion, null, null, null
       from agx.sanidad_aplicaciones where organizacion_id = $1 and anulacion_client_operation_id = $2`,
    [organizacionId, clientOperationId],
  );
  return r.rows;
}

/**
 * Bloqueo 1 + resolución del reintento. Devuelve la huella si es EXACTAMENTE
 * la misma intención (`coincide`), null si el id es nuevo; si el id ya se usó
 * para otra cosa (otra entidad, otra acción, otro registro u otros datos)
 * -> 409 CLIENT_OPERATION_ID_REUSED.
 */
async function resolverOperacion(client, organizacionId, clientOperationId, coincide) {
  await lockOperacion(client, organizacionId, clientOperationId);
  const huellas = await buscarOperacion(client, organizacionId, clientOperationId);
  if (huellas.length === 0) return null;
  if (huellas.length === 1 && coincide(huellas[0])) return huellas[0];
  throw errorReused();
}

const esAlta = (entidad, animalId, intentHash) => (h) => (
  h.entidad === entidad && h.accion === 'ALTA' && h.animal_id === (animalId === null ? null : String(animalId)) && h.intent_hash === intentHash
);
const esCierre = (entidad, animalId, registroId, value) => (h) => (
  h.entidad === entidad && h.accion === 'CIERRE' && h.animal_id === String(animalId) && h.id === String(registroId)
  && h.resultado === value.resultado && h.fecha === value.fecha && (h.observaciones ?? null) === (value.observaciones ?? null)
);
const esAnulacion = (entidad, animalId, registroId, value) => (h) => (
  h.entidad === entidad && h.accion === 'ANULACION' && h.animal_id === String(animalId) && h.id === String(registroId)
  && h.motivo === value.motivo
);

// ---------------------------------------------------------------------------
// Catálogo
// ---------------------------------------------------------------------------
export async function listarProductos(organizacionId, { estado = 'ACTIVO', tipo = null } = {}) {
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const r = await client.query(
      `select ${PRODUCTO_COLUMNS} from agx.sanidad_productos p
        where ($1::text = 'TODOS' or p.estado = $1) and ($2::text is null or p.tipo = $2)
        order by p.estado asc, lower(p.nombre_comercial) asc, p.producto_id asc`,
      [estado, tipo],
    );
    return r.rows.map(serializeProducto);
  });
}

/** POST producto (owner/admin) idempotente. 409 PRODUCTO_DUPLICADO por la clave normalizada. */
export async function crearProductoIdempotente(organizacionId, value, { actorCuentaId }) {
  const { clientOperationId, ...producto } = value;
  const intentHash = computeSanidadIntentHash('PRODUCTO', producto);
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const previa = await resolverOperacion(client, organizacionId, clientOperationId, esAlta('PRODUCTO', null, intentHash));
    if (previa) return { producto: await fetchProducto(client, previa.id), yaExistia: true };
    const r = await ejecutar(
      client,
      `insert into agx.sanidad_productos (organizacion_id, tipo, nombre_comercial, principio_activo, concentracion, unidad,
         unidad_otra, presentacion, fabricante, enfermedad_objetivo, retiro_leche_horas, retiro_carne_dias,
         creado_por, actualizado_por, client_operation_id, intent_hash)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13, $14, $15)
       returning producto_id::text as producto_id`,
      [organizacionId, producto.tipo, producto.nombreComercial, producto.principioActivo, producto.concentracion, producto.unidad,
        producto.unidadOtra, producto.presentacion, producto.fabricante, producto.enfermedadObjetivo, producto.retiroLecheHoras,
        producto.retiroCarneDias, actorCuentaId, clientOperationId, intentHash],
    );
    return { producto: await fetchProducto(client, r.rows[0].producto_id), yaExistia: false };
  });
}

const COLUMNAS_PRODUCTO_EDITABLES = Object.freeze({
  nombreComercial: 'nombre_comercial',
  principioActivo: 'principio_activo',
  concentracion: 'concentracion',
  unidad: 'unidad',
  unidadOtra: 'unidad_otra',
  presentacion: 'presentacion',
  fabricante: 'fabricante',
  enfermedadObjetivo: 'enfermedad_objetivo',
  retiroLecheHoras: 'retiro_leche_horas',
  retiroCarneDias: 'retiro_carne_dias',
  estado: 'estado',
});

/**
 * PATCH producto (owner/admin): campos editables y archivar/restaurar. Sin
 * cambios efectivos -> 200 sinCambios (un reintento de un PATCH ya aplicado
 * cae aquí). Con cambios: precondición optimista sobre actualizadoEn (409
 * PRODUCTO_MODIFICADO). Los registros sanitarios guardan snapshot: editar el
 * catálogo nunca reescribe el historial.
 */
export async function editarProducto(organizacionId, productoId, { actualizadoEnEsperado, cambios }, { actorCuentaId }) {
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const actual = await fetchProducto(client, productoId, { lock: 'for update' });
    if (!actual) throw semanticError('PRODUCTO_NOT_FOUND', 404, 'Producto no encontrado.');
    const cambiados = Object.keys(cambios).filter((k) => (actual[k] ?? null) !== (cambios[k] ?? null));
    if (cambiados.length === 0) return { producto: actual, sinCambios: true };
    if (actual.actualizadoEn !== actualizadoEnEsperado) {
      throw semanticError('PRODUCTO_MODIFICADO', 409, 'El producto fue modificado mientras lo editabas. Recárgalo y vuelve a intentarlo.');
    }
    assertProductoConsistente({ ...actual, ...cambios });
    const sets = cambiados.map((k, i) => `${COLUMNAS_PRODUCTO_EDITABLES[k]} = $${i + 3}`);
    await ejecutar(
      client,
      `update agx.sanidad_productos
          set ${sets.join(', ')}, actualizado_por = $2,
              updated_at = greatest(now(), updated_at + interval '1 microsecond')
        where producto_id = $1`,
      [productoId, actorCuentaId, ...cambiados.map((k) => cambios[k] ?? null)],
    );
    return { producto: await fetchProducto(client, productoId), sinCambios: false };
  });
}

/** Producto del catálogo referenciado por un registro nuevo (FOR SHARE, último bloqueo). */
async function productoParaUso(client, productoId, uso) {
  const producto = await fetchProducto(client, productoId, { lock: 'for share' });
  lanzar(reglaProductoUsable(producto, uso));
  return producto;
}

/**
 * Snapshot a persistir según su fuente (ver cabecera). Sin productoId:
 * producto libre (texto enviado, sin snapshot de retiro). `snapshot` =
 * undefined | { fuente: CATALOGO_ACTUAL } | { fuente: SNAPSHOT_PREVALIDADO, valores }.
 */
export async function resolverSnapshot(client, entrada, uso, snapshot) {
  const fuente = snapshot?.fuente ?? FUENTES_SNAPSHOT.CATALOGO_ACTUAL;
  if (fuente === FUENTES_SNAPSHOT.CATALOGO_ACTUAL) {
    const producto = entrada.productoId ? await productoParaUso(client, entrada.productoId, uso) : null;
    return snapshotProducto(producto, entrada);
  }
  if (fuente === FUENTES_SNAPSHOT.SNAPSHOT_PREVALIDADO) {
    lanzar(reglaSnapshotPrevalidado(entrada, snapshot.valores));
    return snapshotDesdePrevalidado(snapshot.valores, entrada);
  }
  throw new Error(`Fuente de snapshot desconocida: ${fuente}`);
}

const opcionesHash = (snapshot) => (
  snapshot?.fuente === FUENTES_SNAPSHOT.SNAPSHOT_PREVALIDADO ? { snapshotPrevalidado: snapshot.valores } : undefined
);

// ---------------------------------------------------------------------------
// Lecturas por animal
// ---------------------------------------------------------------------------
async function listar(client, tabla, columnas, alias, fecha, id, animalId, serializar) {
  const r = await client.query(
    `select ${columnas} from agx.${tabla} ${alias} where ${alias}.animal_id = $1 order by ${alias}.${fecha} asc, ${alias}.${id} asc`,
    [animalId],
  );
  return r.rows.map(serializar);
}

const listarDiagnosticosEnTx = (client, animalId) => listar(
  client, 'sanidad_diagnosticos', DIAGNOSTICO_COLUMNS, 'd', 'fecha_diagnostico', 'diagnostico_id', animalId, serializeDiagnostico,
);
const listarTratamientosEnTx = (client, animalId) => listar(
  client, 'sanidad_tratamientos', TRATAMIENTO_COLUMNS, 't', 'fecha_inicio', 'tratamiento_id', animalId, serializeTratamiento,
);
const listarAplicacionesEnTx = (client, animalId) => listar(
  client, 'sanidad_aplicaciones', APLICACION_COLUMNS, 'a', 'fecha_aplicacion', 'aplicacion_id', animalId, serializeAplicacion,
);

const LISTADOS = Object.freeze({
  diagnosticos: listarDiagnosticosEnTx,
  tratamientos: listarTratamientosEnTx,
  aplicaciones: listarAplicacionesEnTx,
});

/**
 * GET sanidad del animal (historial completo ACTIVO + ANULADO, ascendente).
 * `partes` = subconjunto de diagnosticos | tratamientos | aplicaciones.
 * null si el animal no existe o es de otra organización.
 */
export async function obtenerSanidadAnimal(organizacionId, animalId, { partes = Object.keys(LISTADOS) } = {}) {
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const animal = await fetchAnimalSanidad(client, animalId);
    if (!animal) return null;
    const out = { animalId: animal.animalId, orden: 'ASCENDENTE' };
    for (const parte of partes) out[parte] = await LISTADOS[parte](client, animalId);
    return out;
  });
}

// ---------------------------------------------------------------------------
// Diagnósticos
// ---------------------------------------------------------------------------
export async function registrarDiagnosticoIdempotente(organizacionId, animalId, value, { actorCuentaId, rol }) {
  const { clientOperationId, ...d } = value;
  const intentHash = computeSanidadIntentHash('DIAGNOSTICO', d);
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const previa = await resolverOperacion(client, organizacionId, clientOperationId, esAlta('DIAGNOSTICO', animalId, intentHash));
    if (previa) return { diagnostico: await fetchDiagnostico(client, previa.animal_id, previa.id), yaExistia: true };

    const animal = await bloquearAnimal(client, organizacionId, animalId);
    lanzar(reglaSituacionAnimal({ animal, rol, accion: ACCIONES_SANIDAD.REGISTRAR_DIAGNOSTICO, fecha: d.fechaDiagnostico }));
    lanzar(reglaFechaContraAnimal(d.fechaDiagnostico, animal, 'fechaDiagnostico'));

    const r = await ejecutar(
      client,
      `insert into agx.sanidad_diagnosticos (organizacion_id, animal_id, fecha_diagnostico, diagnostico, sintomas, severidad,
         profesional, profesional_registro, responsable, observaciones, registrado_por, client_operation_id, intent_hash)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       returning diagnostico_id::text as id`,
      [organizacionId, animalId, d.fechaDiagnostico, d.diagnostico, d.sintomas, d.severidad, d.profesional, d.profesionalRegistro,
        d.responsable, d.observaciones, actorCuentaId, clientOperationId, intentHash],
    );
    return { diagnostico: await fetchDiagnostico(client, animalId, r.rows[0].id), yaExistia: false };
  });
}

async function marcarCierre(client, tabla, columnaId, registroId, value, actorCuentaId) {
  await ejecutar(
    client,
    `update agx.${tabla}
        set cierre_resultado = $2, cierre_fecha = $3, cierre_observaciones = $4,
            cierre_por = $5, cierre_at = now(), cierre_client_operation_id = $6
      where ${columnaId} = $1`,
    [registroId, value.resultado, value.fecha, value.observaciones, actorCuentaId, value.clientOperationId],
  );
}

async function marcarAnulado(client, tabla, columnaId, registroId, value, actorCuentaId) {
  await ejecutar(
    client,
    `update agx.${tabla}
        set estado_registro = 'ANULADO', anulado_por = $2, anulado_at = now(),
            motivo_anulacion = $3, anulacion_client_operation_id = $4
      where ${columnaId} = $1`,
    [registroId, actorCuentaId, value.motivo, value.clientOperationId],
  );
}

/** POST cerrar diagnóstico (operación). Cierre único; fecha <= cierre del animal si ya salió/murió. */
export async function cerrarDiagnosticoIdempotente(organizacionId, animalId, diagnosticoId, value, { actorCuentaId, rol }) {
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const previa = await resolverOperacion(client, organizacionId, value.clientOperationId,
      esCierre('DIAGNOSTICO', animalId, diagnosticoId, value));
    if (previa) return { diagnostico: await fetchDiagnostico(client, animalId, diagnosticoId), yaExistia: true };

    const animal = await bloquearAnimal(client, organizacionId, animalId);
    lanzar(reglaSituacionAnimal({ animal, rol, accion: ACCIONES_SANIDAD.CERRAR, fecha: value.fecha }));
    const diagnostico = await fetchDiagnostico(client, animalId, diagnosticoId, { lock: 'for update' });
    lanzar(reglaCierre('DIAGNOSTICO', diagnostico, { fecha: value.fecha }));
    await marcarCierre(client, 'sanidad_diagnosticos', 'diagnostico_id', diagnosticoId, value, actorCuentaId);
    return { diagnostico: await fetchDiagnostico(client, animalId, diagnosticoId), yaExistia: false };
  });
}

/** POST anular diagnóstico (administración). Terminal; bloqueado por tratamientos ACTIVOS. */
export async function anularDiagnosticoIdempotente(organizacionId, animalId, diagnosticoId, value, { actorCuentaId, rol }) {
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const previa = await resolverOperacion(client, organizacionId, value.clientOperationId,
      esAnulacion('DIAGNOSTICO', animalId, diagnosticoId, value));
    if (previa) return { diagnostico: await fetchDiagnostico(client, animalId, diagnosticoId), yaExistia: true };

    const animal = await bloquearAnimal(client, organizacionId, animalId);
    lanzar(reglaSituacionAnimal({ animal, rol, accion: ACCIONES_SANIDAD.ANULAR }));
    const diagnostico = await fetchDiagnostico(client, animalId, diagnosticoId, { lock: 'for update' });
    const dep = await client.query(
      `select count(*)::int as n from agx.sanidad_tratamientos where diagnostico_id = $1 and estado_registro = 'ACTIVO'`,
      [diagnosticoId],
    );
    lanzar(reglaAnulacion('DIAGNOSTICO', diagnostico, { dependientesActivos: dep.rows[0].n }));
    await marcarAnulado(client, 'sanidad_diagnosticos', 'diagnostico_id', diagnosticoId, value, actorCuentaId);
    return { diagnostico: await fetchDiagnostico(client, animalId, diagnosticoId), yaExistia: false };
  });
}

// ---------------------------------------------------------------------------
// Tratamientos
// ---------------------------------------------------------------------------
export async function registrarTratamientoIdempotente(organizacionId, animalId, value, { actorCuentaId, rol, snapshot }) {
  const { clientOperationId, ...t } = value;
  const intentHash = computeSanidadIntentHash('TRATAMIENTO', t, opcionesHash(snapshot));
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const previa = await resolverOperacion(client, organizacionId, clientOperationId, esAlta('TRATAMIENTO', animalId, intentHash));
    if (previa) return { tratamiento: await fetchTratamiento(client, previa.animal_id, previa.id), yaExistia: true };

    const animal = await bloquearAnimal(client, organizacionId, animalId);
    lanzar(reglaSituacionAnimal({ animal, rol, accion: ACCIONES_SANIDAD.REGISTRAR_TRATAMIENTO, fecha: t.fechaInicio }));
    lanzar(reglaFechaContraAnimal(t.fechaInicio, animal, 'fechaInicio'));
    if (t.diagnosticoId) {
      const diagnostico = await fetchDiagnostico(client, animalId, t.diagnosticoId, { lock: 'for share' });
      lanzar(reglaTratamientoContraDiagnostico(diagnostico, t.fechaInicio));
    }
    const snap = await resolverSnapshot(client, t, 'TRATAMIENTO', snapshot);

    const r = await ejecutar(
      client,
      `insert into agx.sanidad_tratamientos (organizacion_id, animal_id, diagnostico_id, motivo, producto_id, producto_nombre,
         principio_activo, concentracion, dosis, unidad, unidad_otra, via, via_otra, frecuencia_horas, duracion_dias, fecha_inicio,
         profesional, profesional_registro, responsable, observaciones, registrado_por, client_operation_id, intent_hash)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
       returning tratamiento_id::text as id`,
      [organizacionId, animalId, t.diagnosticoId, t.motivo, t.productoId, snap.productoNombre, snap.principioActivo,
        snap.concentracion, t.dosis, t.unidad, t.unidadOtra, t.via, t.viaOtra, t.frecuenciaHoras, t.duracionDias, t.fechaInicio,
        t.profesional, t.profesionalRegistro, t.responsable, t.observaciones, actorCuentaId, clientOperationId, intentHash],
    );
    return { tratamiento: await fetchTratamiento(client, animalId, r.rows[0].id), yaExistia: false };
  });
}

/**
 * POST cerrar tratamiento (operación): FINALIZADO | SUSPENDIDO. Cierre único;
 * fecha >= inicio y >= última aplicación ACTIVA; <= cierre del animal si ya
 * salió/murió (cerrar un tratamiento existente sí se admite entonces).
 */
export async function cerrarTratamientoIdempotente(organizacionId, animalId, tratamientoId, value, { actorCuentaId, rol }) {
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const previa = await resolverOperacion(client, organizacionId, value.clientOperationId,
      esCierre('TRATAMIENTO', animalId, tratamientoId, value));
    if (previa) return { tratamiento: await fetchTratamiento(client, animalId, tratamientoId), yaExistia: true };

    const animal = await bloquearAnimal(client, organizacionId, animalId);
    lanzar(reglaSituacionAnimal({ animal, rol, accion: ACCIONES_SANIDAD.CERRAR, fecha: value.fecha }));
    const tratamiento = await fetchTratamiento(client, animalId, tratamientoId, { lock: 'for update' });
    const ultima = await client.query(
      `select ${D('max(fecha_aplicacion)')} as fecha from agx.sanidad_aplicaciones
        where tratamiento_id = $1 and estado_registro = 'ACTIVO'`,
      [tratamientoId],
    );
    lanzar(reglaCierre('TRATAMIENTO', tratamiento, { fecha: value.fecha, ultimaAplicacionActiva: ultima.rows[0]?.fecha ?? null }));
    await marcarCierre(client, 'sanidad_tratamientos', 'tratamiento_id', tratamientoId, value, actorCuentaId);
    return { tratamiento: await fetchTratamiento(client, animalId, tratamientoId), yaExistia: false };
  });
}

/** POST anular tratamiento (administración). Terminal; bloqueado por aplicaciones ACTIVAS. */
export async function anularTratamientoIdempotente(organizacionId, animalId, tratamientoId, value, { actorCuentaId, rol }) {
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const previa = await resolverOperacion(client, organizacionId, value.clientOperationId,
      esAnulacion('TRATAMIENTO', animalId, tratamientoId, value));
    if (previa) return { tratamiento: await fetchTratamiento(client, animalId, tratamientoId), yaExistia: true };

    const animal = await bloquearAnimal(client, organizacionId, animalId);
    lanzar(reglaSituacionAnimal({ animal, rol, accion: ACCIONES_SANIDAD.ANULAR }));
    const tratamiento = await fetchTratamiento(client, animalId, tratamientoId, { lock: 'for update' });
    const dep = await client.query(
      `select count(*)::int as n from agx.sanidad_aplicaciones where tratamiento_id = $1 and estado_registro = 'ACTIVO'`,
      [tratamientoId],
    );
    lanzar(reglaAnulacion('TRATAMIENTO', tratamiento, { dependientesActivos: dep.rows[0].n }));
    await marcarAnulado(client, 'sanidad_tratamientos', 'tratamiento_id', tratamientoId, value, actorCuentaId);
    return { tratamiento: await fetchTratamiento(client, animalId, tratamientoId), yaExistia: false };
  });
}

// ---------------------------------------------------------------------------
// Aplicaciones
// ---------------------------------------------------------------------------
export async function registrarAplicacionIdempotente(organizacionId, animalId, value, { actorCuentaId, rol, snapshot }) {
  const { clientOperationId, ...a } = value;
  const intentHash = computeSanidadIntentHash('APLICACION', a, opcionesHash(snapshot));
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const previa = await resolverOperacion(client, organizacionId, clientOperationId, esAlta('APLICACION', animalId, intentHash));
    if (previa) return { aplicacion: await fetchAplicacion(client, previa.animal_id, previa.id), yaExistia: true };

    const animal = await bloquearAnimal(client, organizacionId, animalId);
    lanzar(reglaSituacionAnimal({ animal, rol, accion: ACCIONES_SANIDAD.REGISTRAR_APLICACION, fecha: a.fechaAplicacion }));
    lanzar(reglaFechaContraAnimal(a.fechaAplicacion, animal, 'fechaAplicacion'));
    if (a.tratamientoId) {
      const tratamiento = await fetchTratamiento(client, animalId, a.tratamientoId, { lock: 'for share' });
      lanzar(reglaAplicacionContraTratamiento(tratamiento, a.fechaAplicacion));
    }
    const snap = await resolverSnapshot(client, a, a.tipo, snapshot);
    lanzar(reglaTipoAplicacion(a, snap));
    lanzar(reglaRetiros(a, snap));

    const r = await ejecutar(
      client,
      `insert into agx.sanidad_aplicaciones (organizacion_id, animal_id, tipo, tratamiento_id, producto_id, producto_nombre,
         principio_activo, concentracion, presentacion, fabricante, enfermedad_objetivo, lote_producto, fecha_vencimiento_producto,
         dosis, unidad, unidad_otra, via, via_otra, fecha_aplicacion, hora_aplicacion, proxima_dosis,
         retiro_leche_horas, retiro_carne_dias, retiro_leche_horas_producto, retiro_carne_dias_producto,
         retiro_leche_origen, retiro_carne_origen, retiro_ajuste_motivo, responsable, observaciones,
         registrado_por, client_operation_id, intent_hash)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24,
               $25, $26, $27, $28, $29, $30, $31, $32, $33)
       returning aplicacion_id::text as id`,
      [organizacionId, animalId, a.tipo, a.tratamientoId, a.productoId, snap.productoNombre, snap.principioActivo,
        snap.concentracion, snap.presentacion, snap.fabricante, snap.enfermedadObjetivo, a.loteProducto,
        a.fechaVencimientoProducto, a.dosis, a.unidad, a.unidadOtra, a.via, a.viaOtra, a.fechaAplicacion, a.horaAplicacion,
        a.proximaDosis, a.retiroLecheHoras, a.retiroCarneDias, snap.retiroLecheHorasProducto, snap.retiroCarneDiasProducto,
        a.retiroLecheOrigen, a.retiroCarneOrigen, a.retiroAjusteMotivo, a.responsable, a.observaciones, actorCuentaId,
        clientOperationId, intentHash],
    );
    return { aplicacion: await fetchAplicacion(client, animalId, r.rows[0].id), yaExistia: false };
  });
}

/** POST anular aplicación (administración). Terminal. */
export async function anularAplicacionIdempotente(organizacionId, animalId, aplicacionId, value, { actorCuentaId, rol }) {
  return withOrganizacionTransaction(organizacionId, async (client) => {
    const previa = await resolverOperacion(client, organizacionId, value.clientOperationId,
      esAnulacion('APLICACION', animalId, aplicacionId, value));
    if (previa) return { aplicacion: await fetchAplicacion(client, animalId, aplicacionId), yaExistia: true };

    const animal = await bloquearAnimal(client, organizacionId, animalId);
    lanzar(reglaSituacionAnimal({ animal, rol, accion: ACCIONES_SANIDAD.ANULAR }));
    const aplicacion = await fetchAplicacion(client, animalId, aplicacionId, { lock: 'for update' });
    lanzar(reglaAnulacion('APLICACION', aplicacion));
    await marcarAnulado(client, 'sanidad_aplicaciones', 'aplicacion_id', aplicacionId, value, actorCuentaId);
    return { aplicacion: await fetchAplicacion(client, animalId, aplicacionId), yaExistia: false };
  });
}

// ---------------------------------------------------------------------------
// Invariantes del animal frente a su historia sanitaria (misma transacción
// que la salida/muerte o la corrección, con el animal YA FOR UPDATE: una
// escritura sanitaria concurrente (FOR SHARE) espera o ya es visible).
// Solo registros ACTIVOS; nunca se modifican para permitir el cambio.
// ---------------------------------------------------------------------------

/** Fecha del último hecho sanitario ACTIVO (hecho o cierre); null sin historia. */
export async function ultimoHechoSanitarioActivoEnTx(client, animalId) {
  const r = await client.query(
    `select ${D(`greatest(
        (select max(greatest(fecha_diagnostico, coalesce(cierre_fecha, fecha_diagnostico)))
           from agx.sanidad_diagnosticos where animal_id = $1 and estado_registro = 'ACTIVO'),
        (select max(greatest(fecha_inicio, coalesce(cierre_fecha, fecha_inicio)))
           from agx.sanidad_tratamientos where animal_id = $1 and estado_registro = 'ACTIVO'),
        (select max(fecha_aplicacion)
           from agx.sanidad_aplicaciones where animal_id = $1 and estado_registro = 'ACTIVO'))`)} as fecha`,
    [animalId],
  );
  return r.rows[0]?.fecha ?? null;
}

/** Nacimiento/ingreso corregidos nunca posteriores al primer hecho sanitario ACTIVO. */
export async function assertCorreccionCompatibleConSanidadEnTx(client, animalId, {
  fechaNacimiento, fechaIngreso, cambiaFechaNacimiento, cambiaFechaIngreso,
}) {
  if (!cambiaFechaNacimiento && !cambiaFechaIngreso) return;
  const r = await client.query(
    `select ${D(`least(
        (select min(fecha_diagnostico) from agx.sanidad_diagnosticos where animal_id = $1 and estado_registro = 'ACTIVO'),
        (select min(fecha_inicio) from agx.sanidad_tratamientos where animal_id = $1 and estado_registro = 'ACTIVO'),
        (select min(fecha_aplicacion) from agx.sanidad_aplicaciones where animal_id = $1 and estado_registro = 'ACTIVO'))`)} as fecha`,
    [animalId],
  );
  const primero = r.rows[0]?.fecha ?? null;
  if (!primero) return;
  for (const [cambia, fecha, campo] of [
    [cambiaFechaNacimiento, fechaNacimiento, 'fecha de nacimiento'],
    [cambiaFechaIngreso, fechaIngreso, 'fecha de ingreso'],
  ]) {
    if (cambia && fecha && fecha > primero) {
      throw semanticError(
        'HISTORIAL_SANITARIO_FECHA_INCOMPATIBLE',
        409,
        `La ${campo} no puede ser posterior al primer registro sanitario activo del animal (${primero}). Anula ese registro si es erróneo.`,
      );
    }
  }
}
