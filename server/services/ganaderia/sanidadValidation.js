// FASE 6A.2 -- validación de los cuerpos HTTP de Sanidad (catálogo,
// diagnósticos, tratamientos, aplicaciones, cierres y anulaciones). Sin I/O.
// Lista blanca estricta: organizacionId, rol, actores, ids técnicos o
// intent_hash en el cuerpo son FORBIDDEN_FIELDS (tenant, rol y actor salen de
// la sesión). Las reglas de dominio que dependen del animal o de otros
// registros viven en el motor compartido (engine/sanidadRegistro.js) y se
// aplican en el repositorio con los registros bloqueados.
//
// Límites = columnas de 0029 (varchar / CHECK). `hoy` / `horaAhora` = fecha y
// hora de NEGOCIO (America/Bogota): ningún hecho es futuro; proximaDosis sí
// puede serlo (es una programación, no un hecho).
import { normalizeClientOperationId, normalizeFecha, normalizeId, normalizeSingleLineText } from './animalValidation.js';
import {
  ESTADOS_PRODUCTO,
  ORIGENES_RETIRO,
  RESULTADOS_CIERRE_DIAGNOSTICO,
  RESULTADOS_CIERRE_TRATAMIENTO,
  SEVERIDADES,
  TIPOS_APLICACION,
  TIPOS_PRODUCTO,
  UNIDADES,
  VIAS,
  reglaEntradaProducto,
} from './engine/sanidadRegistro.js';

export const MAX_TEXTO_LARGO = 500;
export const MAX_SINTOMAS = 1000;
export const MAX_DOSIS = 99999999.9999;
export const MAX_RETIRO_LECHE_HORAS = 8760;
export const MAX_RETIRO_CARNE_DIAS = 3650;
export const MAX_FRECUENCIA_HORAS = 8760;
export const MAX_DURACION_DIAS = 3650;

const HORA_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

function badRequest(code, message) {
  return Object.assign(new Error(message), { status: 400, code });
}

function lanzar(regla) {
  if (regla) throw Object.assign(new Error(regla.message), { status: regla.status, code: regla.code });
}

function assertObjeto(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('INVALID_BODY', 'El cuerpo de la solicitud debe ser un objeto JSON.');
  }
}

function rechazarDesconocidos(body, permitidos) {
  assertObjeto(body);
  const desconocidos = Object.keys(body).filter((k) => !permitidos.includes(k));
  if (desconocidos.length > 0) throw badRequest('FORBIDDEN_FIELDS', `Campos no permitidos: ${desconocidos.join(', ')}`);
}

const texto = (valor, field, maxLength, code = `INVALID_${field.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`) => (
  normalizeSingleLineText(valor, { maxLength, code, field })
);

function textoObligatorio(valor, field, maxLength) {
  const code = `INVALID_${field.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
  const v = texto(valor, field, maxLength, code);
  if (!v) throw badRequest(code, `${field} es obligatorio.`);
  return v;
}

/** Texto multilínea (observaciones, motivos): saltos de línea normalizados, vacío = null. */
function textoLargo(valor, field, maxLength = MAX_TEXTO_LARGO, code = 'INVALID_OBSERVACIONES') {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'string') throw badRequest(code, `${field} debe ser texto.`);
  const v = valor.replace(/\r\n?/g, '\n').trim();
  if (v === '') return null;
  if (v.length > maxLength) throw badRequest(code, `${field} admite máximo ${maxLength} caracteres.`);
  return v;
}

function enumeracion(valor, permitidos, { field, code, required = false }) {
  if (valor === undefined || valor === null || valor === '') {
    if (required) throw badRequest(code, `${field} es obligatorio.`);
    return null;
  }
  if (typeof valor !== 'string' || !permitidos.includes(valor)) {
    throw badRequest(code, `${field} debe ser uno de: ${permitidos.join(', ')}.`);
  }
  return valor;
}

function entero(valor, { field, code, min, max }) {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'number' || !Number.isInteger(valor) || valor < min || valor > max) {
    throw badRequest(code, `${field} debe ser un entero entre ${min} y ${max}.`);
  }
  return valor;
}

function dosis(valor) {
  if (typeof valor !== 'number' || !Number.isFinite(valor) || valor <= 0 || valor > MAX_DOSIS) {
    throw badRequest('INVALID_DOSIS', `dosis debe ser un número mayor que 0 y hasta ${MAX_DOSIS}.`);
  }
  if (Math.round(valor * 10000) / 10000 !== valor) throw badRequest('INVALID_DOSIS', 'dosis admite como máximo 4 decimales.');
  return valor;
}

function fechaHecho(valor, field, hoy) {
  const v = normalizeFecha(valor, { code: 'INVALID_FECHA', field, hoy });
  if (!v) throw badRequest('INVALID_FECHA', `${field} es obligatoria.`);
  return v;
}

/** unidad + unidadOtra (obligatoria si y solo si unidad = OTRA). Igual para vía. */
function conOtra(valor, otra, { field, permitidos, required, max = 40 }) {
  const code = `INVALID_${field.toUpperCase()}`;
  const v = enumeracion(valor, permitidos, { field, code, required });
  const o = texto(otra, `${field}Otra`, max, code);
  if ((v === 'OTRA') !== (o !== null)) {
    throw badRequest(code, `${field}Otra es obligatoria solo cuando ${field} es OTRA.`);
  }
  return [v, o];
}

// ---------------------------------------------------------------------------
// Catálogo
// ---------------------------------------------------------------------------
// Orden fijo (= intent_hash v1 de productos).
export const CAMPOS_PRODUCTO = Object.freeze([
  'tipo', 'nombreComercial', 'principioActivo', 'concentracion', 'unidad', 'unidadOtra', 'presentacion', 'fabricante',
  'enfermedadObjetivo', 'retiroLecheHoras', 'retiroCarneDias',
]);
const CAMPOS_PRODUCTO_EDITABLES = Object.freeze(CAMPOS_PRODUCTO.filter((c) => c !== 'tipo'));

function camposProducto(body, { parcial }) {
  const v = {};
  const tiene = (k) => !parcial || Object.hasOwn(body, k);
  if (tiene('nombreComercial')) v.nombreComercial = textoObligatorio(body.nombreComercial, 'nombreComercial', 160);
  if (tiene('principioActivo')) v.principioActivo = texto(body.principioActivo, 'principioActivo', 200);
  if (tiene('concentracion')) v.concentracion = texto(body.concentracion, 'concentracion', 80);
  if (tiene('unidad')) v.unidad = enumeracion(body.unidad, UNIDADES, { field: 'unidad', code: 'INVALID_UNIDAD' });
  if (tiene('unidadOtra')) v.unidadOtra = texto(body.unidadOtra, 'unidadOtra', 40, 'INVALID_UNIDAD');
  if (tiene('presentacion')) v.presentacion = texto(body.presentacion, 'presentacion', 120);
  if (tiene('fabricante')) v.fabricante = texto(body.fabricante, 'fabricante', 120);
  if (tiene('enfermedadObjetivo')) v.enfermedadObjetivo = texto(body.enfermedadObjetivo, 'enfermedadObjetivo', 160);
  if (tiene('retiroLecheHoras')) {
    v.retiroLecheHoras = entero(body.retiroLecheHoras, { field: 'retiroLecheHoras', code: 'INVALID_RETIRO', min: 0, max: MAX_RETIRO_LECHE_HORAS });
  }
  if (tiene('retiroCarneDias')) {
    v.retiroCarneDias = entero(body.retiroCarneDias, { field: 'retiroCarneDias', code: 'INVALID_RETIRO', min: 0, max: MAX_RETIRO_CARNE_DIAS });
  }
  return v;
}

/** unidad/unidadOtra coherentes sobre el producto COMPLETO (alta o resultado de editar). */
export function assertProductoConsistente(producto) {
  if ((producto.unidad === 'OTRA') !== (producto.unidadOtra !== null && producto.unidadOtra !== undefined)) {
    throw badRequest('INVALID_UNIDAD', 'unidadOtra es obligatoria solo cuando unidad es OTRA.');
  }
}

export function validateCrearProductoBody(body) {
  rechazarDesconocidos(body, [...CAMPOS_PRODUCTO, 'clientOperationId']);
  const value = {
    clientOperationId: normalizeClientOperationId(body.clientOperationId),
    tipo: enumeracion(body.tipo, TIPOS_PRODUCTO, { field: 'tipo', code: 'INVALID_TIPO', required: true }),
    ...camposProducto(body, { parcial: false }),
  };
  assertProductoConsistente(value);
  return value;
}

/**
 * PATCH: solo los campos enviados cambian (null borra un opcional). `tipo` es
 * inmutable (un producto mal clasificado se archiva y se crea otro).
 * `estado` ACTIVO | ARCHIVADO archiva/restaura. `actualizadoEnEsperado` =
 * precondición optimista (el `actualizadoEn` que el cliente vio).
 */
export function validateEditarProductoBody(body) {
  assertObjeto(body);
  if (Object.hasOwn(body, 'tipo')) {
    throw badRequest('PRODUCTO_TIPO_INMUTABLE', 'El tipo del producto es inmutable: archívalo y crea otro del tipo correcto.');
  }
  rechazarDesconocidos(body, [...CAMPOS_PRODUCTO_EDITABLES, 'estado', 'actualizadoEnEsperado']);
  if (typeof body.actualizadoEnEsperado !== 'string' || !ISO_TIMESTAMP_PATTERN.test(body.actualizadoEnEsperado)) {
    throw badRequest('INVALID_ACTUALIZADO_EN_ESPERADO', 'actualizadoEnEsperado es obligatorio (actualizadoEn del producto leído).');
  }
  const cambios = camposProducto(body, { parcial: true });
  if (Object.hasOwn(body, 'estado')) {
    cambios.estado = enumeracion(body.estado, ESTADOS_PRODUCTO, { field: 'estado', code: 'INVALID_ESTADO', required: true });
  }
  if (Object.keys(cambios).length === 0) throw badRequest('INVALID_BODY', 'No hay campos para modificar.');
  return { actualizadoEnEsperado: body.actualizadoEnEsperado, cambios };
}

export function validateListProductosQuery(query = {}) {
  rechazarDesconocidos(query, ['estado', 'tipo']);
  return {
    estado: enumeracion(query.estado, [...ESTADOS_PRODUCTO, 'TODOS'], { field: 'estado', code: 'INVALID_ESTADO' }) ?? 'ACTIVO',
    tipo: enumeracion(query.tipo, TIPOS_PRODUCTO, { field: 'tipo', code: 'INVALID_TIPO' }),
  };
}

// ---------------------------------------------------------------------------
// Hechos
// ---------------------------------------------------------------------------
// Orden fijo (= intent_hash v1 de cada hecho).
export const CAMPOS_DIAGNOSTICO = Object.freeze([
  'fechaDiagnostico', 'diagnostico', 'sintomas', 'severidad', 'profesional', 'profesionalRegistro', 'responsable', 'observaciones',
]);
export const CAMPOS_TRATAMIENTO = Object.freeze([
  'diagnosticoId', 'motivo', 'productoId', 'productoNombre', 'principioActivo', 'concentracion', 'dosis', 'unidad', 'unidadOtra',
  'via', 'viaOtra', 'frecuenciaHoras', 'duracionDias', 'fechaInicio', 'profesional', 'profesionalRegistro', 'responsable', 'observaciones',
]);
export const CAMPOS_APLICACION = Object.freeze([
  'tipo', 'tratamientoId', 'productoId', 'productoNombre', 'principioActivo', 'concentracion', 'presentacion', 'fabricante',
  'enfermedadObjetivo', 'loteProducto', 'fechaVencimientoProducto', 'dosis', 'unidad', 'unidadOtra', 'via', 'viaOtra',
  'fechaAplicacion', 'horaAplicacion', 'proximaDosis', 'retiroLecheHoras', 'retiroLecheOrigen', 'retiroCarneDias',
  'retiroCarneOrigen', 'retiroAjusteMotivo', 'responsable', 'observaciones',
]);

function profesional(body) {
  return {
    profesional: texto(body.profesional, 'profesional', 120),
    profesionalRegistro: texto(body.profesionalRegistro, 'profesionalRegistro', 60),
  };
}

export function validateCrearDiagnosticoBody(body, { hoy }) {
  rechazarDesconocidos(body, [...CAMPOS_DIAGNOSTICO, 'clientOperationId']);
  return {
    clientOperationId: normalizeClientOperationId(body.clientOperationId),
    fechaDiagnostico: fechaHecho(body.fechaDiagnostico, 'fechaDiagnostico', hoy),
    diagnostico: textoObligatorio(body.diagnostico, 'diagnostico', 200),
    sintomas: textoLargo(body.sintomas, 'sintomas', MAX_SINTOMAS, 'INVALID_SINTOMAS'),
    severidad: enumeracion(body.severidad, SEVERIDADES, { field: 'severidad', code: 'INVALID_SEVERIDAD' }),
    ...profesional(body),
    responsable: textoObligatorio(body.responsable, 'responsable', 120),
    observaciones: textoLargo(body.observaciones, 'observaciones'),
  };
}

function productoEntrada(body, { conAplicacion }) {
  const v = {
    productoId: normalizeId(body.productoId, { code: 'INVALID_PRODUCTO_ID', field: 'productoId' }),
    productoNombre: texto(body.productoNombre, 'productoNombre', 160),
    principioActivo: texto(body.principioActivo, 'principioActivo', 200),
    concentracion: texto(body.concentracion, 'concentracion', 80),
  };
  if (conAplicacion) {
    v.presentacion = texto(body.presentacion, 'presentacion', 120);
    v.fabricante = texto(body.fabricante, 'fabricante', 120);
  }
  lanzar(reglaEntradaProducto(v));
  return v;
}

function dosisUnidadVia(body) {
  const [unidad, unidadOtra] = conOtra(body.unidad, body.unidadOtra, { field: 'unidad', permitidos: UNIDADES, required: true });
  const [via, viaOtra] = conOtra(body.via, body.viaOtra, { field: 'via', permitidos: VIAS, required: true });
  return { dosis: dosis(body.dosis), unidad, unidadOtra, via, viaOtra };
}

export function validateCrearTratamientoBody(body, { hoy }) {
  rechazarDesconocidos(body, [...CAMPOS_TRATAMIENTO, 'clientOperationId']);
  const producto = productoEntrada(body, { conAplicacion: false });
  return {
    clientOperationId: normalizeClientOperationId(body.clientOperationId),
    diagnosticoId: normalizeId(body.diagnosticoId, { code: 'INVALID_DIAGNOSTICO_ID', field: 'diagnosticoId' }),
    motivo: textoObligatorio(body.motivo, 'motivo', 200),
    ...producto,
    ...dosisUnidadVia(body),
    frecuenciaHoras: entero(body.frecuenciaHoras, { field: 'frecuenciaHoras', code: 'INVALID_FRECUENCIA', min: 1, max: MAX_FRECUENCIA_HORAS }),
    duracionDias: entero(body.duracionDias, { field: 'duracionDias', code: 'INVALID_DURACION', min: 1, max: MAX_DURACION_DIAS }),
    fechaInicio: fechaHecho(body.fechaInicio, 'fechaInicio', hoy),
    ...profesional(body),
    responsable: textoObligatorio(body.responsable, 'responsable', 120),
    observaciones: textoLargo(body.observaciones, 'observaciones'),
  };
}

function hora(valor, { fecha, hoy, horaAhora }) {
  if (valor === undefined || valor === null || valor === '') return null;
  if (typeof valor !== 'string' || !HORA_PATTERN.test(valor)) {
    throw badRequest('INVALID_HORA', 'horaAplicacion debe tener formato HH:MM (24 h).');
  }
  if (fecha === hoy && horaAhora && valor > horaAhora) throw badRequest('INVALID_HORA', 'horaAplicacion no puede ser futura.');
  return valor;
}

function fechaLibre(valor, field, code) {
  // Fecha calendario válida >= 1990-01-01, SIN tope superior (programación / vencimiento).
  return normalizeFecha(valor, { code, field, hoy: null });
}

export function validateCrearAplicacionBody(body, { hoy, horaAhora }) {
  rechazarDesconocidos(body, [...CAMPOS_APLICACION, 'clientOperationId']);
  const tipo = enumeracion(body.tipo, TIPOS_APLICACION, { field: 'tipo', code: 'INVALID_TIPO', required: true });
  const tratamientoId = normalizeId(body.tratamientoId, { code: 'INVALID_TRATAMIENTO_ID', field: 'tratamientoId' });
  if (tipo === 'VACUNACION' && tratamientoId) {
    throw badRequest('VACUNACION_SIN_TRATAMIENTO', 'Una vacunación no se registra dentro de un tratamiento.');
  }
  const fechaAplicacion = fechaHecho(body.fechaAplicacion, 'fechaAplicacion', hoy);
  const proximaDosis = fechaLibre(body.proximaDosis, 'proximaDosis', 'INVALID_PROXIMA_DOSIS');
  if (proximaDosis && proximaDosis <= fechaAplicacion) {
    throw badRequest('INVALID_PROXIMA_DOSIS', 'proximaDosis debe ser posterior a fechaAplicacion.');
  }
  const origen = (field) => enumeracion(body[field], ORIGENES_RETIRO, { field, code: 'INVALID_RETIRO_ORIGEN' });
  return {
    clientOperationId: normalizeClientOperationId(body.clientOperationId),
    tipo,
    tratamientoId,
    ...productoEntrada(body, { conAplicacion: true }),
    enfermedadObjetivo: texto(body.enfermedadObjetivo, 'enfermedadObjetivo', 160),
    loteProducto: texto(body.loteProducto, 'loteProducto', 80),
    fechaVencimientoProducto: fechaLibre(body.fechaVencimientoProducto, 'fechaVencimientoProducto', 'INVALID_FECHA_VENCIMIENTO'),
    ...dosisUnidadVia(body),
    fechaAplicacion,
    horaAplicacion: hora(body.horaAplicacion, { fecha: fechaAplicacion, hoy, horaAhora }),
    proximaDosis,
    retiroLecheHoras: entero(body.retiroLecheHoras, { field: 'retiroLecheHoras', code: 'INVALID_RETIRO', min: 0, max: MAX_RETIRO_LECHE_HORAS }),
    retiroLecheOrigen: origen('retiroLecheOrigen'),
    retiroCarneDias: entero(body.retiroCarneDias, { field: 'retiroCarneDias', code: 'INVALID_RETIRO', min: 0, max: MAX_RETIRO_CARNE_DIAS }),
    retiroCarneOrigen: origen('retiroCarneOrigen'),
    retiroAjusteMotivo: texto(body.retiroAjusteMotivo, 'retiroAjusteMotivo', 300, 'INVALID_RETIRO_AJUSTE_MOTIVO'),
    responsable: textoObligatorio(body.responsable, 'responsable', 120),
    observaciones: textoLargo(body.observaciones, 'observaciones'),
  };
}

// ---------------------------------------------------------------------------
// Cierres y anulaciones
// ---------------------------------------------------------------------------
function validateCierre(body, { hoy, resultados }) {
  rechazarDesconocidos(body, ['resultado', 'fecha', 'observaciones', 'clientOperationId']);
  return {
    clientOperationId: normalizeClientOperationId(body.clientOperationId),
    resultado: enumeracion(body.resultado, resultados, { field: 'resultado', code: 'INVALID_RESULTADO', required: true }),
    fecha: fechaHecho(body.fecha, 'fecha', hoy),
    observaciones: textoLargo(body.observaciones, 'observaciones'),
  };
}

export function validateCerrarDiagnosticoBody(body, { hoy }) {
  return validateCierre(body, { hoy, resultados: RESULTADOS_CIERRE_DIAGNOSTICO });
}

/** SUSPENDIDO exige observaciones (el porqué de la suspensión). */
export function validateCerrarTratamientoBody(body, { hoy }) {
  const value = validateCierre(body, { hoy, resultados: RESULTADOS_CIERRE_TRATAMIENTO });
  if (value.resultado === 'SUSPENDIDO' && !value.observaciones) {
    throw badRequest('OBSERVACIONES_REQUERIDAS', 'Suspender un tratamiento exige observaciones con el motivo.');
  }
  return value;
}

export function validateAnularSanidadBody(body) {
  rechazarDesconocidos(body, ['motivo', 'clientOperationId']);
  const motivo = textoLargo(body.motivo, 'motivo', MAX_TEXTO_LARGO, 'INVALID_MOTIVO');
  if (!motivo) throw badRequest('INVALID_MOTIVO', 'motivo es obligatorio.');
  return { clientOperationId: normalizeClientOperationId(body.clientOperationId), motivo };
}
