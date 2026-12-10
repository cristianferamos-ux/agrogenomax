// FASE 6B -- modelo PURO del catálogo sanitario de la organización
// (/api/ganaderia/sanidad/productos, backend 6A.2). Sin React ni red.
//
//   - Consultar: los 4 roles. Crear / editar / archivar / restaurar:
//     owner/admin (matriz central, capacidad gestionarCatalogoSanidad).
//   - `tipo` es INMUTABLE: el PATCH nunca lo envía. Un producto mal
//     clasificado se archiva y se crea otro del tipo correcto.
//   - PATCH = solo los campos que cambiaron (null borra un opcional) +
//     `actualizadoEnEsperado` = el `actualizadoEn` EXACTO del producto leído
//     (precondición optimista; 409 PRODUCTO_MODIFICADO si otro lo cambió).
//   - Retiro del catálogo: NULL = desconocido (no se envía), 0 = sin retiro
//     declarado, > 0 = duración. Nunca se confunden NULL y 0.
import { TIPOS_PRODUCTO, UNIDADES } from '../engine/sanidadRegistro.js';
import { MENSAJE_ROLE_FORBIDDEN, puede } from '../auth/ganaderiaPermisos.js';
import { MENSAJE_SIN_CONEXION, conCodigoSeguimiento, mensajeError } from '../api/errorModel.js';
import { MENSAJE_CSRF, MENSAJE_SESION_EXPIRADA } from '../hato/cierreModel.js';
import {
  ETIQUETAS_TIPO_PRODUCTO,
  MODOS_RETIRO,
  etiquetaUnidad,
  modoDesdeRetiro,
  textoRetiro,
  valorRetiro,
} from './sanidadModel.js';

export const FILTROS_ESTADO_PRODUCTO = Object.freeze([
  { value: 'ACTIVO', label: 'Activos' },
  { value: 'ARCHIVADO', label: 'Archivados' },
  { value: 'TODOS', label: 'Todos' },
]);
export const FILTROS_TIPO_PRODUCTO = Object.freeze([
  { value: '', label: 'Todos los tipos' },
  ...TIPOS_PRODUCTO.map((t) => ({ value: t, label: ETIQUETAS_TIPO_PRODUCTO[t] })),
]);
export const FILTROS_CATALOGO_DEFAULT = Object.freeze({ estado: 'ACTIVO', tipo: '' });
export const ETIQUETAS_ESTADO_PRODUCTO = Object.freeze({ ACTIVO: 'Activo', ARCHIVADO: 'Archivado' });

export const LIMITES_PRODUCTO = Object.freeze({
  nombreComercial: 160,
  principioActivo: 200,
  concentracion: 80,
  unidadOtra: 40,
  presentacion: 120,
  fabricante: 120,
  enfermedadObjetivo: 160,
  retiroLecheHorasMax: 8760,
  retiroCarneDiasMax: 3650,
});

// Campos de texto editables (orden del formulario). `tipo` NO está: es inmutable.
const CAMPOS_TEXTO = Object.freeze(['nombreComercial', 'principioActivo', 'concentracion', 'presentacion', 'fabricante', 'enfermedadObjetivo']);

export const MENSAJE_CATALOGO_LECTURA = 'Tu rol permite consultar el catálogo sanitario, no modificarlo.';
export const MENSAJE_CATALOGO_OFFLINE = 'Sin conexión. Modificar el catálogo sanitario requiere conexión.';
export const MENSAJE_TIPO_INMUTABLE = 'El tipo no se puede cambiar. Si el producto se clasificó mal, archívalo y crea uno nuevo con el tipo correcto.';
export const MENSAJE_CARGA_CATALOGO = 'No fue posible cargar el catálogo sanitario.';
export const TEXTO_CATALOGO_VACIO = 'No hay productos con estos filtros.';

/** { gestionar, habilitado, aviso } -- solo UX: el backend responde 403 ROLE_FORBIDDEN. */
export function accionesCatalogo({ rol, online }) {
  const gestionar = puede(rol, 'gestionarCatalogoSanidad');
  let aviso = null;
  if (!gestionar) aviso = MENSAJE_CATALOGO_LECTURA;
  else if (!online) aviso = MENSAJE_CATALOGO_OFFLINE;
  return { gestionar, habilitado: Boolean(online), aviso };
}

/** Filtros -> query del GET (tipo vacío = todos). */
export function queryCatalogo(filtros) {
  const estado = FILTROS_ESTADO_PRODUCTO.some((f) => f.value === filtros?.estado) ? filtros.estado : 'ACTIVO';
  const tipo = TIPOS_PRODUCTO.includes(filtros?.tipo) ? filtros.tipo : null;
  return tipo ? { estado, tipo } : { estado };
}

export function estadoCargaCatalogo(result) {
  if (result?.ok && Array.isArray(result.data?.productos)) return { status: 'ok', productos: result.data.productos, mensaje: null };
  if (result?.status === 403) return { status: 'error', productos: [], mensaje: MENSAJE_ROLE_FORBIDDEN };
  return { status: 'error', productos: [], mensaje: mensajeError(result, null, { fallback: MENSAJE_CARGA_CATALOGO }) };
}

/** Filas visibles de un producto en el listado. */
export function filasProducto(p) {
  return [
    ['Tipo', ETIQUETAS_TIPO_PRODUCTO[p?.tipo] ?? p?.tipo ?? ''],
    ['Principio activo', p?.principioActivo || 'Sin dato'],
    ['Concentración', p?.concentracion ? `${p.concentracion}${p.unidad ? ` · ${etiquetaUnidad(p.unidad, p.unidadOtra)}` : ''}` : (p?.unidad ? etiquetaUnidad(p.unidad, p.unidadOtra) : 'Sin dato')],
    ['Presentación', p?.presentacion || 'Sin dato'],
    ['Fabricante', p?.fabricante || 'Sin dato'],
    ['Enfermedad objetivo', p?.enfermedadObjetivo || 'Sin dato'],
    ['Retiro leche', textoRetiro(p?.retiroLecheHoras ?? null, 'leche')],
    ['Retiro carne', textoRetiro(p?.retiroCarneDias ?? null, 'carne')],
  ];
}

// ---------------------------------------------------------------------------
// Formulario
// ---------------------------------------------------------------------------

export function formInicialProducto() {
  return {
    tipo: '',
    nombreComercial: '',
    principioActivo: '',
    concentracion: '',
    unidad: '',
    unidadOtra: '',
    presentacion: '',
    fabricante: '',
    enfermedadObjetivo: '',
    retiroLecheModo: MODOS_RETIRO.DESCONOCIDO,
    retiroLecheValor: '',
    retiroCarneModo: MODOS_RETIRO.DESCONOCIDO,
    retiroCarneValor: '',
  };
}

export function formDesdeProducto(p) {
  const leche = modoDesdeRetiro(p?.retiroLecheHoras ?? null);
  const carne = modoDesdeRetiro(p?.retiroCarneDias ?? null);
  return {
    tipo: p?.tipo ?? '',
    nombreComercial: p?.nombreComercial ?? '',
    principioActivo: p?.principioActivo ?? '',
    concentracion: p?.concentracion ?? '',
    unidad: p?.unidad ?? '',
    unidadOtra: p?.unidadOtra ?? '',
    presentacion: p?.presentacion ?? '',
    fabricante: p?.fabricante ?? '',
    enfermedadObjetivo: p?.enfermedadObjetivo ?? '',
    retiroLecheModo: leche.modo,
    retiroLecheValor: leche.valor,
    retiroCarneModo: carne.modo,
    retiroCarneValor: carne.valor,
  };
}

const linea = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const textoONull = (v) => linea(v) || null;

/** Valores normalizados del formulario (forma del servidor). */
function valoresForm(form) {
  const v = {};
  for (const c of CAMPOS_TEXTO) v[c] = textoONull(form[c]);
  v.unidad = form.unidad || null;
  v.unidadOtra = form.unidad === 'OTRA' ? textoONull(form.unidadOtra) : null;
  v.retiroLecheHoras = valorRetiro(form.retiroLecheModo, form.retiroLecheValor);
  v.retiroCarneDias = valorRetiro(form.retiroCarneModo, form.retiroCarneValor);
  return v;
}

/** { valido, errores }. `edicion` = el tipo no se valida (inmutable, no se envía). */
export function validarProducto(form, { edicion = false } = {}) {
  const errores = {};
  if (!edicion && !TIPOS_PRODUCTO.includes(form.tipo)) errores.tipo = 'Selecciona el tipo.';
  const nombre = linea(form.nombreComercial);
  if (!nombre) errores.nombreComercial = 'Indica el nombre comercial.';
  for (const c of CAMPOS_TEXTO) {
    if (!errores[c] && linea(form[c]).length > LIMITES_PRODUCTO[c]) errores[c] = `Máximo ${LIMITES_PRODUCTO[c]} caracteres.`;
  }
  if (form.unidad && !UNIDADES.includes(form.unidad)) errores.unidad = 'Selecciona una unidad válida.';
  if (form.unidad === 'OTRA') {
    const otra = linea(form.unidadOtra);
    if (!otra) errores.unidadOtra = 'Indica la unidad.';
    else if (otra.length > LIMITES_PRODUCTO.unidadOtra) errores.unidadOtra = `Máximo ${LIMITES_PRODUCTO.unidadOtra} caracteres.`;
  }
  const v = valoresForm(form);
  if (Number.isNaN(v.retiroLecheHoras) || v.retiroLecheHoras > LIMITES_PRODUCTO.retiroLecheHorasMax) {
    errores.retiroLecheValor = `Indica un número entero de horas (1 a ${LIMITES_PRODUCTO.retiroLecheHorasMax}).`;
  }
  if (Number.isNaN(v.retiroCarneDias) || v.retiroCarneDias > LIMITES_PRODUCTO.retiroCarneDiasMax) {
    errores.retiroCarneValor = `Indica un número entero de días (1 a ${LIMITES_PRODUCTO.retiroCarneDiasMax}).`;
  }
  return { valido: Object.keys(errores).length === 0, errores };
}

/** POST: tipo + campos con valor (NULL/vacío se omite; retiro desconocido no se envía). */
export function buildCrearProductoBody(form, clientOperationId) {
  const v = valoresForm(form);
  const body = { tipo: form.tipo };
  for (const [k, valor] of Object.entries(v)) if (valor !== null) body[k] = valor;
  body.clientOperationId = clientOperationId;
  return body;
}

/**
 * PATCH de edición: solo campos cambiados respecto del producto leído
 * (null borra) + actualizadoEnEsperado EXACTO. Nunca `tipo`. null si no
 * hay cambios (no se envía nada).
 */
export function buildEditarProductoBody(producto, form) {
  const v = valoresForm(form);
  const body = {};
  for (const [k, valor] of Object.entries(v)) {
    if ((producto?.[k] ?? null) !== valor) body[k] = valor;
  }
  // unidad/unidadOtra viajan juntas (el servidor valida su coherencia sobre el resultado).
  if (Object.hasOwn(body, 'unidad') || Object.hasOwn(body, 'unidadOtra')) {
    body.unidad = v.unidad;
    body.unidadOtra = v.unidadOtra;
  }
  if (Object.keys(body).length === 0) return null;
  body.actualizadoEnEsperado = producto.actualizadoEn;
  return body;
}

/** PATCH de archivar / restaurar. */
export function buildEstadoProductoBody(producto, estado) {
  return { estado, actualizadoEnEsperado: producto.actualizadoEn };
}

/** Firma de la intención de alta (mismo clientOperationId mientras no cambien los datos). */
export function firmaProducto(form) {
  return JSON.stringify(buildCrearProductoBody(form, null));
}

// ---------------------------------------------------------------------------
// Resultados
// ---------------------------------------------------------------------------

export const MENSAJE_PRODUCTO_MODIFICADO = 'Otro usuario modificó este producto mientras lo editabas. Recargamos la versión actual: revisa los datos y vuelve a guardar.';
export const MENSAJE_PRODUCTO_DUPLICADO = 'Ya existe un producto activo del mismo tipo con ese nombre, concentración y presentación. Usa el existente o cambia alguno de esos datos.';
export const MENSAJE_INCIERTO_CATALOGO = 'No pudimos confirmar si el cambio se guardó. Recarga el catálogo antes de reintentar.';

export const MENSAJES_ERROR_CATALOGO = Object.freeze({
  ROLE_FORBIDDEN: MENSAJE_ROLE_FORBIDDEN,
  PRODUCTO_NOT_FOUND: 'Este producto ya no está disponible. Recarga el catálogo.',
  PRODUCTO_DUPLICADO: MENSAJE_PRODUCTO_DUPLICADO,
  PRODUCTO_MODIFICADO: MENSAJE_PRODUCTO_MODIFICADO,
  PRODUCTO_TIPO_INMUTABLE: MENSAJE_TIPO_INMUTABLE,
  CLIENT_OPERATION_ID_REUSED: 'Esta operación ya se había usado con otros datos. Recarga el catálogo y vuelve a intentarlo.',
  INVALID_TIPO: 'Selecciona el tipo.',
  INVALID_NOMBRE_COMERCIAL: 'Indica el nombre comercial.',
  INVALID_PRINCIPIO_ACTIVO: 'Revisa el principio activo.',
  INVALID_CONCENTRACION: 'Revisa la concentración.',
  INVALID_UNIDAD: 'Revisa la unidad.',
  INVALID_PRESENTACION: 'Revisa la presentación.',
  INVALID_FABRICANTE: 'Revisa el fabricante.',
  INVALID_ENFERMEDAD_OBJETIVO: 'Revisa la enfermedad objetivo.',
  INVALID_RETIRO: 'Revisa los retiros (números enteros).',
  INVALID_ESTADO: 'Estado no válido.',
  INVALID_ACTUALIZADO_EN_ESPERADO: 'Recarga el catálogo antes de modificar este producto.',
  INVALID_BODY: 'No hay cambios para guardar.',
});

const CAMPO_POR_ERROR_PRODUCTO = Object.freeze({
  INVALID_TIPO: 'tipo',
  PRODUCTO_TIPO_INMUTABLE: 'tipo',
  INVALID_NOMBRE_COMERCIAL: 'nombreComercial',
  INVALID_PRINCIPIO_ACTIVO: 'principioActivo',
  INVALID_CONCENTRACION: 'concentracion',
  INVALID_UNIDAD: 'unidad',
  INVALID_PRESENTACION: 'presentacion',
  INVALID_FABRICANTE: 'fabricante',
  INVALID_ENFERMEDAD_OBJETIVO: 'enfermedadObjetivo',
});

const EXITO_CATALOGO = Object.freeze({
  crear: 'Producto creado.',
  editar: 'Producto actualizado.',
  archivar: 'Producto archivado. Ya no se ofrece en registros nuevos; los registros existentes no cambian.',
  restaurar: 'Producto restaurado.',
});

/**
 * Respuesta de POST/PATCH del catálogo -> { exito, tipo, mensaje, codigo?,
 * campo?, descartarOperacion, recargar, conflicto }:
 *   conflicto 'MODIFICADO'  409 PRODUCTO_MODIFICADO -> recargar el producto
 *   conflicto 'DUPLICADO'   409 PRODUCTO_DUPLICADO
 */
export function resultadoCatalogo(accion, result) {
  if (result?.ok && result.data?.producto) {
    let mensaje = EXITO_CATALOGO[accion];
    if (result.data.yaExistia) mensaje = 'Este producto ya estaba creado (no se duplicó).';
    if (result.data.sinCambios) mensaje = 'No había cambios para guardar.';
    return { exito: true, tipo: 'OK', mensaje, producto: result.data.producto, descartarOperacion: true, recargar: true, conflicto: null };
  }
  const base = { exito: false, descartarOperacion: true, recargar: false, conflicto: null };
  const code = typeof result?.data?.error === 'string' ? result.data.error : null;
  if (result?.failure === 'REQUEST_NOT_SENT' || code === 'CSRF_UNAVAILABLE') {
    return { ...base, tipo: 'NO_ENVIADO', descartarOperacion: false, mensaje: MENSAJE_SIN_CONEXION };
  }
  if (!result || result.status === 0 || result.failure === 'NETWORK_ERROR' || code === 'NETWORK_ERROR' || result.status >= 500) {
    return { ...base, tipo: 'INCIERTO', descartarOperacion: false, recargar: accion !== 'crear', mensaje: conCodigoSeguimiento(MENSAJE_INCIERTO_CATALOGO, result?.correlationId) };
  }
  if (result.failure === 'SESSION_EXPIRED' || result.status === 401) {
    return { ...base, tipo: 'SESION', descartarOperacion: false, mensaje: MENSAJE_SESION_EXPIRADA };
  }
  if (result.failure === 'CSRF_REJECTED') return { ...base, tipo: 'CSRF', descartarOperacion: false, mensaje: MENSAJE_CSRF };
  return {
    ...base,
    tipo: result.status === 403 ? 'PERMISOS' : 'RECHAZADO',
    codigo: code,
    campo: CAMPO_POR_ERROR_PRODUCTO[code] ?? null,
    conflicto: code === 'PRODUCTO_MODIFICADO' ? 'MODIFICADO' : code === 'PRODUCTO_DUPLICADO' ? 'DUPLICADO' : null,
    recargar: code === 'PRODUCTO_MODIFICADO' || code === 'PRODUCTO_NOT_FOUND',
    mensaje: mensajeError(result, MENSAJES_ERROR_CATALOGO),
  };
}
