// FASE 6B -- modelo PURO de la pestaña "Sanidad" de la ficha del animal
// (sin React, sin red, sin leer el reloj). Backend: 6A.2
// (/api/ganaderia/animales/:animalId/sanidad). Online solamente: sin
// IndexedDB, outbox ni sync (Fase 6D).
//
// La UI refleja al backend, NO lo reinterpreta:
//   - estados, estado derivado del tratamiento y fin previsto vienen del
//     servidor (estadoTratamiento / finPrevisto); el formulario solo muestra
//     el fin previsto DERIVADO con la misma función compartida;
//   - las reglas (situación del animal, fechas, producto, retiros) salen del
//     motor compartido shared/ganaderia/engine/sanidadRegistro.js y aquí solo
//     evitan viajes inútiles: el servidor vuelve a aplicarlas con el animal
//     bloqueado y es la autoridad final.
//
// RETIRO: NULL = "Retiro desconocido" (nunca equivale a cero); 0 = "Sin
// retiro declarado"; > 0 = duración registrada (leche en horas, carne en
// días). Nada de esto certifica aptitud de consumo: solo describe lo
// registrado.
//
// Nunca se muestran actores (registrado_por, anulado_por, cierre_por) ni
// ids técnicos de operación (clientOperationId, intent_hash).
import {
  ACCIONES_SANIDAD,
  ORIGENES_RETIRO,
  RESULTADOS_CIERRE_DIAGNOSTICO,
  RESULTADOS_CIERRE_TRATAMIENTO,
  ROLES_HISTORIA_SANITARIA,
  SEVERIDADES,
  TIPOS_APLICACION,
  UNIDADES,
  VIAS,
  fechaMinimaHechoAnimal,
  finPrevistoTratamiento,
  reglaAplicacionContraTratamiento,
  reglaCierre,
  reglaSituacionAnimal,
  reglaTratamientoContraDiagnostico,
  tipoProductoCompatible,
} from '../engine/sanidadRegistro.js';
import { MENSAJE_ROLE_FORBIDDEN, puede } from '../auth/ganaderiaPermisos.js';
import { MENSAJE_SIN_CONEXION, conCodigoSeguimiento, mensajeError } from '../api/errorModel.js';
import { MENSAJE_CSRF, MENSAJE_SESION_EXPIRADA, crearControlOperacion } from '../hato/cierreModel.js';
import { formatFecha } from '../hato/pesajesModel.js';

// ---------------------------------------------------------------------------
// Límites (= sanidadValidation.js / columnas de 0029)
// ---------------------------------------------------------------------------

export const LIMITES_SANIDAD = Object.freeze({
  diagnostico: 200,
  sintomas: 1000,
  profesional: 120,
  profesionalRegistro: 60,
  responsable: 120,
  observaciones: 500,
  motivo: 200, // motivo del tratamiento
  motivoAnulacion: 500,
  productoNombre: 160,
  principioActivo: 200,
  concentracion: 80,
  presentacion: 120,
  fabricante: 120,
  enfermedadObjetivo: 160,
  loteProducto: 80,
  unidadOtra: 40,
  viaOtra: 40,
  retiroAjusteMotivo: 300,
  dosisMax: 99999999.9999,
  frecuenciaHorasMax: 8760,
  duracionDiasMax: 3650,
  retiroLecheHorasMax: 8760,
  retiroCarneDiasMax: 3650,
});

// ---------------------------------------------------------------------------
// Etiquetas (solo presentación; los códigos son los del backend)
// ---------------------------------------------------------------------------

export const ETIQUETAS_SEVERIDAD = Object.freeze({ LEVE: 'Leve', MODERADA: 'Moderada', GRAVE: 'Grave' });
export const ETIQUETAS_RESULTADO_DIAGNOSTICO = Object.freeze({
  RESUELTO: 'Resuelto',
  CRONICO: 'Crónico',
  DESCARTADO: 'Descartado',
  OTRO: 'Otro',
});
export const ETIQUETAS_RESULTADO_TRATAMIENTO = Object.freeze({ FINALIZADO: 'Finalizado', SUSPENDIDO: 'Suspendido' });
export const ETIQUETAS_ESTADO_TRATAMIENTO = Object.freeze({
  EN_CURSO: 'En curso',
  FINALIZADO: 'Finalizado',
  SUSPENDIDO: 'Suspendido',
  ANULADO: 'Anulado',
});
export const ETIQUETAS_ESTADO_REGISTRO_SANIDAD = Object.freeze({ ACTIVO: 'Activo', ANULADO: 'Anulado' });
export const ETIQUETAS_TIPO_APLICACION = Object.freeze({ VACUNACION: 'Vacunación', MEDICAMENTO: 'Medicamento' });
export const ETIQUETAS_TIPO_PRODUCTO = Object.freeze({ VACUNA: 'Vacuna', MEDICAMENTO: 'Medicamento', OTRO: 'Otro' });
export const ETIQUETAS_UNIDAD = Object.freeze({
  ML: 'mL', MG: 'mg', G: 'g', UI: 'UI', DOSIS: 'Dosis', TABLETA: 'Tableta', BOLO: 'Bolo', OTRA: 'Otra',
});
export const ETIQUETAS_VIA = Object.freeze({
  SUBCUTANEA: 'Subcutánea',
  INTRAMUSCULAR: 'Intramuscular',
  INTRAVENOSA: 'Intravenosa',
  ORAL: 'Oral',
  TOPICA: 'Tópica',
  INTRAMAMARIA: 'Intramamaria',
  INTRAUTERINA: 'Intrauterina',
  INTRANASAL: 'Intranasal',
  OCULAR: 'Ocular',
  OTRA: 'Otra',
});
export const ETIQUETAS_ORIGEN_RETIRO = Object.freeze({
  PRODUCTO: 'Producto (catálogo)',
  PROFESIONAL: 'Profesional',
  MANUAL: 'Manual',
});

const opciones = (codigos, etiquetas) => Object.freeze(codigos.map((value) => Object.freeze({ value, label: etiquetas[value] ?? value })));
export const OPCIONES_SEVERIDAD = opciones(SEVERIDADES, ETIQUETAS_SEVERIDAD);
export const OPCIONES_RESULTADO_DIAGNOSTICO = opciones(RESULTADOS_CIERRE_DIAGNOSTICO, ETIQUETAS_RESULTADO_DIAGNOSTICO);
export const OPCIONES_RESULTADO_TRATAMIENTO = opciones(RESULTADOS_CIERRE_TRATAMIENTO, ETIQUETAS_RESULTADO_TRATAMIENTO);
export const OPCIONES_TIPO_APLICACION = opciones(TIPOS_APLICACION, ETIQUETAS_TIPO_APLICACION);
export const OPCIONES_UNIDAD = opciones(UNIDADES, ETIQUETAS_UNIDAD);
export const OPCIONES_VIA = opciones(VIAS, ETIQUETAS_VIA);
export const OPCIONES_ORIGEN_RETIRO = opciones(ORIGENES_RETIRO, ETIQUETAS_ORIGEN_RETIRO);

export function etiquetaUnidad(unidad, unidadOtra) {
  return unidad === 'OTRA' ? (unidadOtra || 'Otra') : (ETIQUETAS_UNIDAD[unidad] ?? unidad ?? '');
}

export function etiquetaVia(via, viaOtra) {
  return via === 'OTRA' ? (viaOtra || 'Otra') : (ETIQUETAS_VIA[via] ?? via ?? '');
}

function formatNumero(valor) {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) return '';
  return String(valor).replace('.', ',');
}

export function formatDosis(registro) {
  const n = formatNumero(registro?.dosis);
  return n ? `${n} ${etiquetaUnidad(registro.unidad, registro.unidadOtra)}`.trim() : 'Sin dato';
}

// ---------------------------------------------------------------------------
// Retiros (semántica EXACTA del backend)
// ---------------------------------------------------------------------------

export const TEXTO_RETIRO_DESCONOCIDO = 'Retiro desconocido';
export const TEXTO_SIN_RETIRO_DECLARADO = 'Sin retiro declarado';
export const AVISO_RETIRO = 'El retiro describe solo lo registrado; no certifica el destino de la leche ni de la carne.';

const UNIDAD_RETIRO = Object.freeze({
  leche: { singular: 'hora', plural: 'horas' },
  carne: { singular: 'día', plural: 'días' },
});

/** null/undefined -> "Retiro desconocido"; 0 -> "Sin retiro declarado"; n > 0 -> "n horas|días". */
export function textoRetiro(valor, tipo) {
  if (valor === null || valor === undefined) return TEXTO_RETIRO_DESCONOCIDO;
  if (valor === 0) return TEXTO_SIN_RETIRO_DECLARADO;
  const u = UNIDAD_RETIRO[tipo];
  return `${valor} ${valor === 1 ? u.singular : u.plural}`;
}

/**
 * Retiro de una aplicación tal como lo serializa el servidor
 * (retiro.leche = { horas, estado, origen, horasProducto },
 *  retiro.carne = { dias, estado, origen, diasProducto }) ->
 * { texto, origen, referenciaProducto, ajustado }.
 */
export function describirRetiro(retiro, tipo) {
  const valor = tipo === 'leche' ? retiro?.horas : retiro?.dias;
  const producto = tipo === 'leche' ? retiro?.horasProducto : retiro?.diasProducto;
  const normal = valor ?? null;
  const prod = producto ?? null;
  return {
    texto: textoRetiro(normal, tipo),
    origen: retiro?.origen ? (ETIQUETAS_ORIGEN_RETIRO[retiro.origen] ?? retiro.origen) : null,
    referenciaProducto: prod !== null ? `Catálogo: ${textoRetiro(prod, tipo)}` : null,
    ajustado: prod !== null && normal !== prod,
  };
}

// Modos del campo de retiro en los formularios: NULL y 0 nunca se confunden.
export const MODOS_RETIRO = Object.freeze({ DESCONOCIDO: 'DESCONOCIDO', CERO: 'CERO', VALOR: 'VALOR' });
export const OPCIONES_MODO_RETIRO = Object.freeze([
  { value: MODOS_RETIRO.DESCONOCIDO, label: TEXTO_RETIRO_DESCONOCIDO },
  { value: MODOS_RETIRO.CERO, label: `${TEXTO_SIN_RETIRO_DECLARADO} (0)` },
  { value: MODOS_RETIRO.VALOR, label: 'Duración registrada' },
]);

/** Valor de un retiro de formulario -> null | 0 | entero > 0 | NaN (inválido). */
export function valorRetiro(modo, valor) {
  if (modo === MODOS_RETIRO.CERO) return 0;
  if (modo !== MODOS_RETIRO.VALOR) return null;
  const texto = String(valor ?? '').trim();
  if (!/^\d+$/.test(texto)) return Number.NaN;
  const n = Number(texto);
  return n >= 1 ? n : Number.NaN;
}

/** Valor del servidor -> { modo, valor } de formulario. */
export function modoDesdeRetiro(valor) {
  if (valor === null || valor === undefined) return { modo: MODOS_RETIRO.DESCONOCIDO, valor: '' };
  if (valor === 0) return { modo: MODOS_RETIRO.CERO, valor: '' };
  return { modo: MODOS_RETIRO.VALOR, valor: String(valor) };
}

// ---------------------------------------------------------------------------
// Situación del animal + RBAC (solo UX: el backend es la autoridad)
// ---------------------------------------------------------------------------

export const MENSAJE_SANIDAD_OFFLINE = 'Sin conexión. Registrar, cerrar o anular registros sanitarios requiere conexión.';
export const MENSAJE_SANIDAD_ANIMAL_ANULADO = 'Este registro de animal está anulado: la sanidad queda en solo lectura.';
export const MENSAJE_SANIDAD_LECTOR = 'Tu rol permite consultar la sanidad, no registrar cambios.';

function situacionAnimal(animal) {
  const v = animal?.estadoOperativo;
  return v === 'SALIDO' || v === 'MUERTO' ? v : 'EN_HATO';
}

/** Animal en la forma que espera el motor compartido (cierreFecha incluida). */
export function animalParaReglas(animal) {
  if (!animal) return null;
  return {
    estado: animal.estado,
    estadoOperativo: situacionAnimal(animal),
    cierreFecha: animal.cierre?.fecha ?? null,
    fechaNacimiento: animal.fechaNacimiento ?? null,
    fechaIngreso: animal.fechaIngreso ?? null,
  };
}

/**
 * Acciones de la pestaña (por animal):
 *   registrarDiagnostico / registrarAplicacion  owner/admin/operador; animal
 *       ACTIVO; SALIDO/MUERTO solo owner/admin (historia permitida por backend)
 *   registrarTratamiento  owner/admin/operador; animal ACTIVO + EN_HATO (nunca
 *       un tratamiento nuevo en un animal SALIDO/MUERTO)
 *   cerrar   owner/admin/operador; animal ACTIVO (también SALIDO/MUERTO)
 *   anular   owner/admin; animal ACTIVO
 *   habilitado  con conexión (online-only)
 *   avisos   textos de por qué falta una acción
 */
export function accionesSanidad({ animal, rol, online }) {
  const a = animalParaReglas(animal);
  const operar = puede(rol, 'registrarSanidad');
  const administrar = puede(rol, 'administrarSanidad');
  const permitido = (accion) => Boolean(a) && reglaSituacionAnimal({ animal: a, rol, accion }) === null;
  const r = {
    registrarDiagnostico: operar && permitido(ACCIONES_SANIDAD.REGISTRAR_DIAGNOSTICO),
    registrarTratamiento: operar && permitido(ACCIONES_SANIDAD.REGISTRAR_TRATAMIENTO),
    registrarAplicacion: operar && permitido(ACCIONES_SANIDAD.REGISTRAR_APLICACION),
    cerrar: operar && permitido(ACCIONES_SANIDAD.CERRAR),
    anular: administrar && permitido(ACCIONES_SANIDAD.ANULAR),
    habilitado: Boolean(online),
    soloLectura: false,
    avisos: [],
  };
  r.soloLectura = !(r.registrarDiagnostico || r.registrarTratamiento || r.registrarAplicacion || r.cerrar || r.anular);
  if (a && a.estado !== 'ACTIVO') r.avisos.push(MENSAJE_SANIDAD_ANIMAL_ANULADO);
  else if (a && a.estadoOperativo !== 'EN_HATO' && operar) {
    const fecha = a.cierreFecha ? ` (${formatFecha(a.cierreFecha)})` : '';
    const sujeto = a.estadoOperativo === 'MUERTO' ? 'El animal está registrado como muerto' : 'El animal salió del hato';
    r.avisos.push(ROLES_HISTORIA_SANITARIA.includes(rol)
      ? `${sujeto}${fecha}: puedes registrar su historia sanitaria con fecha hasta su cierre; no admite tratamientos nuevos.`
      : `${sujeto}${fecha}: solo owner o admin registran su historia sanitaria. Puedes cerrar diagnósticos o tratamientos abiertos.`);
  }
  if (!operar && !administrar) r.avisos.push(MENSAJE_SANIDAD_LECTOR);
  if (!online && !r.soloLectura) r.avisos.push(MENSAJE_SANIDAD_OFFLINE);
  return r;
}

/** Límites de fecha de un hecho nuevo: { min, max } (max = min(hoy, cierre del animal)). */
export function limitesFechaHecho(animal, hoy) {
  const a = animalParaReglas(animal);
  const min = fechaMinimaHechoAnimal(a ?? {});
  const cierre = a?.estadoOperativo !== 'EN_HATO' ? a?.cierreFecha : null;
  const max = cierre && hoy && cierre < hoy ? cierre : hoy;
  return { min, max };
}

const esActivo = (r) => r?.estadoRegistro === 'ACTIVO';

/** Tratamientos ACTIVOS (estado de registro) que cuelgan del diagnóstico. */
export function tratamientosActivosDe(diagnosticoId, tratamientos) {
  return (Array.isArray(tratamientos) ? tratamientos : []).filter((t) => esActivo(t) && String(t.diagnosticoId) === String(diagnosticoId)).length;
}

/** Aplicaciones ACTIVAS ligadas al tratamiento. */
export function aplicacionesActivasDe(tratamientoId, aplicaciones) {
  return (Array.isArray(aplicaciones) ? aplicaciones : []).filter((a) => esActivo(a) && String(a.tratamientoId) === String(tratamientoId)).length;
}

/** Fecha de la última aplicación ACTIVA del tratamiento (o null). */
export function ultimaAplicacionActiva(tratamientoId, aplicaciones) {
  const fechas = (Array.isArray(aplicaciones) ? aplicaciones : [])
    .filter((a) => esActivo(a) && String(a.tratamientoId) === String(tratamientoId))
    .map((a) => a.fechaAplicacion)
    .sort();
  return fechas.length ? fechas[fechas.length - 1] : null;
}

/**
 * Acciones de un registro concreto. `tipo` = DIAGNOSTICO | TRATAMIENTO | APLICACION.
 * { cerrar, anular, bloqueoAnular } -- bloqueoAnular = texto si tiene
 * dependientes activos (el backend respondería 409).
 */
export function accionesRegistro(tipo, registro, acciones, { tratamientos = [], aplicaciones = [] } = {}) {
  const activo = esActivo(registro);
  const r = {
    cerrar: tipo !== 'APLICACION' && activo && !registro?.cierre && Boolean(acciones?.cerrar),
    anular: activo && Boolean(acciones?.anular),
    bloqueoAnular: null,
  };
  if (r.anular && tipo === 'DIAGNOSTICO' && tratamientosActivosDe(registro.diagnosticoId, tratamientos) > 0) {
    r.bloqueoAnular = 'Tiene tratamientos activos: anúlalos primero.';
  }
  if (r.anular && tipo === 'TRATAMIENTO' && aplicacionesActivasDe(registro.tratamientoId, aplicaciones) > 0) {
    r.bloqueoAnular = 'Tiene aplicaciones activas: anúlalas primero.';
  }
  return r;
}

// ---------------------------------------------------------------------------
// Presentación de registros
// ---------------------------------------------------------------------------

export const TEXTO_CARGANDO_SANIDAD = 'Cargando sanidad…';
export const MENSAJE_CARGA_SANIDAD = 'No fue posible cargar la información sanitaria.';
export const TEXTO_SIN_DIAGNOSTICOS = 'No hay diagnósticos registrados.';
export const TEXTO_SIN_TRATAMIENTOS = 'No hay tratamientos registrados.';
export const TEXTO_SIN_APLICACIONES = 'No hay aplicaciones registradas.';

/** Estado visible del diagnóstico: { codigo, etiqueta } (ACTIVO | ANULADO | cierre). */
export function estadoDiagnostico(d) {
  if (d?.estadoRegistro === 'ANULADO') return { codigo: 'ANULADO', etiqueta: 'Anulado' };
  if (d?.cierre?.resultado) {
    return { codigo: d.cierre.resultado, etiqueta: `Cerrado: ${ETIQUETAS_RESULTADO_DIAGNOSTICO[d.cierre.resultado] ?? d.cierre.resultado}` };
  }
  return { codigo: 'ACTIVO', etiqueta: 'Activo' };
}

/** Estado del tratamiento DERIVADO por el servidor (nunca se recalcula). */
export function estadoTratamientoVisible(t) {
  const codigo = ETIQUETAS_ESTADO_TRATAMIENTO[t?.estado] ? t.estado : (t?.estadoRegistro === 'ANULADO' ? 'ANULADO' : 'EN_CURSO');
  return { codigo, etiqueta: ETIQUETAS_ESTADO_TRATAMIENTO[codigo] };
}

export function estadoAplicacion(a) {
  const codigo = a?.estadoRegistro === 'ANULADO' ? 'ANULADO' : 'ACTIVO';
  return { codigo, etiqueta: ETIQUETAS_ESTADO_REGISTRO_SANIDAD[codigo] };
}

const fila = (label, valor) => (valor === null || valor === undefined || valor === '' ? null : [label, String(valor)]);

function filasProfesional(r) {
  return [fila('Profesional', r.profesional), fila('Registro profesional', r.profesionalRegistro), fila('Responsable', r.responsable)];
}

export function filasDiagnostico(d) {
  return [
    fila('Severidad', ETIQUETAS_SEVERIDAD[d?.severidad] ?? null),
    fila('Síntomas', d?.sintomas),
    ...filasProfesional(d ?? {}),
  ].filter(Boolean);
}

function referenciaDiagnostico(diagnosticoId, diagnosticos) {
  if (!diagnosticoId) return null;
  const d = (diagnosticos ?? []).find((x) => String(x.diagnosticoId) === String(diagnosticoId));
  return d ? `${d.diagnostico} · ${formatFecha(d.fechaDiagnostico)}` : 'Diagnóstico no disponible';
}

function referenciaTratamiento(tratamientoId, tratamientos) {
  if (!tratamientoId) return null;
  const t = (tratamientos ?? []).find((x) => String(x.tratamientoId) === String(tratamientoId));
  return t ? `${t.motivo} · ${t.productoNombre} · ${formatFecha(t.fechaInicio)}` : 'Tratamiento no disponible';
}

function filasProducto(r) {
  return [
    fila('Producto', r.productoNombre),
    fila('Origen del producto', r.productoId ? 'Catálogo sanitario' : 'Producto libre'),
    fila('Principio activo', r.principioActivo),
    fila('Concentración', r.concentracion),
  ];
}

export function filasTratamiento(t, { diagnosticos = [] } = {}) {
  const frecuencia = t?.frecuenciaHoras ? `Cada ${t.frecuenciaHoras} ${t.frecuenciaHoras === 1 ? 'hora' : 'horas'}` : null;
  const duracion = t?.duracionDias ? `${t.duracionDias} ${t.duracionDias === 1 ? 'día' : 'días'}` : null;
  return [
    fila('Diagnóstico relacionado', referenciaDiagnostico(t?.diagnosticoId, diagnosticos)),
    ...filasProducto(t ?? {}),
    fila('Dosis', formatDosis(t)),
    fila('Vía', etiquetaVia(t?.via, t?.viaOtra)),
    fila('Frecuencia', frecuencia),
    fila('Duración', duracion),
    fila('Fin previsto', t?.finPrevisto ? formatFecha(t.finPrevisto) : null),
    ...filasProfesional(t ?? {}),
  ].filter(Boolean);
}

export function filasAplicacion(a, { tratamientos = [] } = {}) {
  return [
    fila('Tratamiento', referenciaTratamiento(a?.tratamientoId, tratamientos)),
    ...filasProducto(a ?? {}),
    fila('Presentación', a?.presentacion),
    fila('Fabricante', a?.fabricante),
    fila('Enfermedad objetivo', a?.enfermedadObjetivo),
    fila('Lote', a?.loteProducto),
    fila('Vencimiento del producto', a?.fechaVencimientoProducto ? formatFecha(a.fechaVencimientoProducto) : null),
    fila('Dosis', formatDosis(a)),
    fila('Vía', etiquetaVia(a?.via, a?.viaOtra)),
    fila('Próxima dosis', a?.proximaDosis ? formatFecha(a.proximaDosis) : null),
    fila('Responsable', a?.responsable),
  ].filter(Boolean);
}

/** "dd/mm/yyyy" o "dd/mm/yyyy · HH:MM". */
export function fechaHoraAplicacion(a) {
  const fecha = formatFecha(a?.fechaAplicacion);
  return a?.horaAplicacion ? `${fecha} · ${a.horaAplicacion}` : fecha;
}

/** Cierre visible: [[etiqueta, valor]] (fecha, resultado, observaciones). */
export function filasCierre(cierre, tipo) {
  if (!cierre) return [];
  const etiquetas = tipo === 'TRATAMIENTO' ? ETIQUETAS_RESULTADO_TRATAMIENTO : ETIQUETAS_RESULTADO_DIAGNOSTICO;
  return [
    ['Fecha de cierre', formatFecha(cierre.fecha)],
    ['Resultado', etiquetas[cierre.resultado] ?? cierre.resultado],
    cierre.observaciones ? ['Observaciones del cierre', cierre.observaciones] : null,
  ].filter(Boolean);
}

/** Resultado del GET -> estado de la pestaña. */
export function estadoCargaSanidad(result) {
  const d = result?.data;
  if (result?.ok && Array.isArray(d?.diagnosticos) && Array.isArray(d?.tratamientos) && Array.isArray(d?.aplicaciones)) {
    return { status: 'ok', diagnosticos: d.diagnosticos, tratamientos: d.tratamientos, aplicaciones: d.aplicaciones, mensaje: null };
  }
  const vacio = { diagnosticos: [], tratamientos: [], aplicaciones: [] };
  if (result?.status === 404) return { status: 'not_found', ...vacio, mensaje: 'Este animal no está disponible.' };
  if (result?.status === 403) return { status: 'error', ...vacio, mensaje: MENSAJE_ROLE_FORBIDDEN };
  return { status: 'error', ...vacio, mensaje: mensajeError(result, null, { fallback: MENSAJE_CARGA_SANIDAD }) };
}

export function sanidadVacia(estado) {
  return estado?.status === 'ok' && !estado.diagnosticos.length && !estado.tratamientos.length && !estado.aplicaciones.length;
}

// ---------------------------------------------------------------------------
// Formularios: utilidades
// ---------------------------------------------------------------------------

const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

export function limpio(valor) {
  return String(valor ?? '').replace(/\r\n?/g, '\n').trim();
}

/** Texto de UNA línea (= normalizeSingleLineText del servidor: espacios colapsados). */
function linea(valor) {
  return String(valor ?? '').replace(/\s+/g, ' ').trim();
}

/** Dosis: "2,5" o "2.5" -> 2.5; vacío/ inválido -> NaN. Máx. 4 decimales. */
export function parsearDosis(valor) {
  const texto = String(valor ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(texto)) return Number.NaN;
  const n = Number(texto);
  if (!(n > 0) || n > LIMITES_SANIDAD.dosisMax) return Number.NaN;
  if ((texto.split('.')[1] ?? '').length > 4) return Number.NaN;
  return n;
}

/** Entero opcional: '' -> null; inválido -> NaN. */
function enteroOpcional(valor, min, max) {
  const texto = String(valor ?? '').trim();
  if (texto === '') return null;
  if (!/^\d+$/.test(texto)) return Number.NaN;
  const n = Number(texto);
  return n >= min && n <= max ? n : Number.NaN;
}

function asignarSiTexto(body, campo, valor, { multilinea = false } = {}) {
  const v = multilinea ? limpio(valor) : linea(valor);
  if (v) body[campo] = v;
}

function validarFechaHecho(fecha, { min, max }) {
  if (!FECHA_ISO.test(String(fecha ?? ''))) return 'Indica la fecha.';
  if (max && fecha > max) return 'La fecha no puede ser futura ni posterior al cierre del animal.';
  if (min && fecha < min) return `La fecha no puede ser anterior a ${formatFecha(min)}.`;
  return null;
}

function validarLargo(errores, campo, valor, max, { requerido = false, mensaje = 'Indica este dato.', multilinea = false } = {}) {
  const v = multilinea ? limpio(valor) : linea(valor);
  if (requerido && !v) errores[campo] = mensaje;
  else if (v.length > max) errores[campo] = `Máximo ${max} caracteres.`;
}

function validarUnidadVia(errores, form) {
  if (!UNIDADES.includes(form.unidad)) errores.unidad = 'Selecciona la unidad.';
  else if (form.unidad === 'OTRA') validarLargo(errores, 'unidadOtra', form.unidadOtra, LIMITES_SANIDAD.unidadOtra, { requerido: true, mensaje: 'Indica la unidad.' });
  if (!VIAS.includes(form.via)) errores.via = 'Selecciona la vía.';
  else if (form.via === 'OTRA') validarLargo(errores, 'viaOtra', form.viaOtra, LIMITES_SANIDAD.viaOtra, { requerido: true, mensaje: 'Indica la vía.' });
  if (Number.isNaN(parsearDosis(form.dosis))) errores.dosis = 'Indica una dosis mayor que 0 (máximo 4 decimales).';
}

function cuerpoUnidadVia(body, form) {
  body.dosis = parsearDosis(form.dosis);
  body.unidad = form.unidad;
  if (form.unidad === 'OTRA') body.unidadOtra = linea(form.unidadOtra);
  body.via = form.via;
  if (form.via === 'OTRA') body.viaOtra = linea(form.viaOtra);
}

const MODOS_PRODUCTO = Object.freeze({ CATALOGO: 'CATALOGO', LIBRE: 'LIBRE' });
export { MODOS_PRODUCTO };

function validarProducto(errores, form, productos, uso) {
  if (form.productoModo === MODOS_PRODUCTO.CATALOGO) {
    const p = productoSeleccionado(form, productos);
    if (!p) errores.productoId = 'Selecciona un producto activo del catálogo.';
    else if (p.estado !== 'ACTIVO') errores.productoId = 'El producto está archivado: no se usa en registros nuevos.';
    else if (!tipoProductoCompatible(p.tipo, uso)) {
      errores.productoId = uso === 'VACUNACION' ? 'Una vacunación usa un producto de tipo Vacuna.' : 'Usa un producto de tipo Medicamento u Otro.';
    }
    return;
  }
  validarLargo(errores, 'productoNombre', form.productoNombre, LIMITES_SANIDAD.productoNombre, { requerido: true, mensaje: 'Indica el nombre del producto.' });
  validarLargo(errores, 'principioActivo', form.principioActivo, LIMITES_SANIDAD.principioActivo);
  validarLargo(errores, 'concentracion', form.concentracion, LIMITES_SANIDAD.concentracion);
}

/** Producto del catálogo elegido en el formulario (o null). */
export function productoSeleccionado(form, productos) {
  if (form?.productoModo !== MODOS_PRODUCTO.CATALOGO || !form.productoId) return null;
  return (Array.isArray(productos) ? productos : []).find((p) => String(p.productoId) === String(form.productoId)) ?? null;
}

/** Productos del catálogo usables en un registro nuevo: ACTIVOS y de tipo compatible. */
export function productosUsables(productos, uso) {
  return (Array.isArray(productos) ? productos : []).filter((p) => p.estado === 'ACTIVO' && tipoProductoCompatible(p.tipo, uso));
}

/** Con productoId los campos de snapshot NO se envían (los fija el catálogo). */
function cuerpoProducto(body, form, { conAplicacion }) {
  if (form.productoModo === MODOS_PRODUCTO.CATALOGO) {
    body.productoId = String(form.productoId);
    return;
  }
  asignarSiTexto(body, 'productoNombre', form.productoNombre);
  asignarSiTexto(body, 'principioActivo', form.principioActivo);
  asignarSiTexto(body, 'concentracion', form.concentracion);
  if (conAplicacion) {
    asignarSiTexto(body, 'presentacion', form.presentacion);
    asignarSiTexto(body, 'fabricante', form.fabricante);
  }
}

// ---------------------------------------------------------------------------
// Diagnóstico
// ---------------------------------------------------------------------------

export function formInicialDiagnostico(hoy) {
  return {
    fechaDiagnostico: hoy ?? '',
    diagnostico: '',
    sintomas: '',
    severidad: '',
    profesional: '',
    profesionalRegistro: '',
    responsable: '',
    observaciones: '',
  };
}

export function validarDiagnostico(form, { min, max }) {
  const errores = {};
  const f = validarFechaHecho(form.fechaDiagnostico, { min, max });
  if (f) errores.fechaDiagnostico = f;
  validarLargo(errores, 'diagnostico', form.diagnostico, LIMITES_SANIDAD.diagnostico, { requerido: true, mensaje: 'Indica el diagnóstico.' });
  validarLargo(errores, 'sintomas', form.sintomas, LIMITES_SANIDAD.sintomas, { multilinea: true });
  if (form.severidad && !SEVERIDADES.includes(form.severidad)) errores.severidad = 'Selecciona una severidad válida.';
  validarLargo(errores, 'profesional', form.profesional, LIMITES_SANIDAD.profesional);
  validarLargo(errores, 'profesionalRegistro', form.profesionalRegistro, LIMITES_SANIDAD.profesionalRegistro);
  validarLargo(errores, 'responsable', form.responsable, LIMITES_SANIDAD.responsable, { requerido: true, mensaje: 'Indica el responsable.' });
  validarLargo(errores, 'observaciones', form.observaciones, LIMITES_SANIDAD.observaciones, { multilinea: true });
  return { valido: Object.keys(errores).length === 0, errores };
}

export function buildDiagnosticoBody(form) {
  const body = { fechaDiagnostico: form.fechaDiagnostico };
  asignarSiTexto(body, 'diagnostico', form.diagnostico);
  asignarSiTexto(body, 'sintomas', form.sintomas, { multilinea: true });
  if (form.severidad) body.severidad = form.severidad;
  asignarSiTexto(body, 'profesional', form.profesional);
  asignarSiTexto(body, 'profesionalRegistro', form.profesionalRegistro);
  asignarSiTexto(body, 'responsable', form.responsable);
  asignarSiTexto(body, 'observaciones', form.observaciones, { multilinea: true });
  return body;
}

// ---------------------------------------------------------------------------
// Tratamiento
// ---------------------------------------------------------------------------

export function formInicialTratamiento(hoy) {
  return {
    diagnosticoId: '',
    motivo: '',
    productoModo: MODOS_PRODUCTO.CATALOGO,
    productoId: '',
    productoNombre: '',
    principioActivo: '',
    concentracion: '',
    dosis: '',
    unidad: '',
    unidadOtra: '',
    via: '',
    viaOtra: '',
    frecuenciaHoras: '',
    duracionDias: '',
    fechaInicio: hoy ?? '',
    profesional: '',
    profesionalRegistro: '',
    responsable: '',
    observaciones: '',
  };
}

/** Diagnósticos ofrecidos al registrar un tratamiento: solo los de registro ACTIVO. */
export function diagnosticosVinculables(diagnosticos) {
  return (Array.isArray(diagnosticos) ? diagnosticos : []).filter(esActivo);
}

/** Fin previsto DERIVADO (misma función que el servidor); null sin duración válida. */
export function finPrevistoForm(form) {
  const duracion = enteroOpcional(form?.duracionDias, 1, LIMITES_SANIDAD.duracionDiasMax);
  if (!FECHA_ISO.test(String(form?.fechaInicio ?? '')) || !Number.isInteger(duracion)) return null;
  return finPrevistoTratamiento({ fechaInicio: form.fechaInicio, duracionDias: duracion });
}

export function validarTratamiento(form, { min, max, productos = [], diagnosticos = [] }) {
  const errores = {};
  const f = validarFechaHecho(form.fechaInicio, { min, max });
  if (f) errores.fechaInicio = f;
  validarLargo(errores, 'motivo', form.motivo, LIMITES_SANIDAD.motivo, { requerido: true, mensaje: 'Indica el motivo del tratamiento.' });
  if (form.diagnosticoId && !errores.fechaInicio) {
    const d = diagnosticos.find((x) => String(x.diagnosticoId) === String(form.diagnosticoId));
    const regla = reglaTratamientoContraDiagnostico(d ?? null, form.fechaInicio);
    if (regla) errores[regla.code === 'DIAGNOSTICO_NOT_FOUND' || regla.code === 'DIAGNOSTICO_ANULADO' ? 'diagnosticoId' : 'fechaInicio'] = MENSAJES_ERROR_SANIDAD[regla.code] ?? regla.message;
  }
  validarProducto(errores, form, productos, 'MEDICAMENTO');
  validarUnidadVia(errores, form);
  if (Number.isNaN(enteroOpcional(form.frecuenciaHoras, 1, LIMITES_SANIDAD.frecuenciaHorasMax))) {
    errores.frecuenciaHoras = `Indica un número entero de horas (1 a ${LIMITES_SANIDAD.frecuenciaHorasMax}).`;
  }
  if (Number.isNaN(enteroOpcional(form.duracionDias, 1, LIMITES_SANIDAD.duracionDiasMax))) {
    errores.duracionDias = `Indica un número entero de días (1 a ${LIMITES_SANIDAD.duracionDiasMax}).`;
  }
  validarLargo(errores, 'profesional', form.profesional, LIMITES_SANIDAD.profesional);
  validarLargo(errores, 'profesionalRegistro', form.profesionalRegistro, LIMITES_SANIDAD.profesionalRegistro);
  validarLargo(errores, 'responsable', form.responsable, LIMITES_SANIDAD.responsable, { requerido: true, mensaje: 'Indica el responsable.' });
  validarLargo(errores, 'observaciones', form.observaciones, LIMITES_SANIDAD.observaciones, { multilinea: true });
  return { valido: Object.keys(errores).length === 0, errores };
}

export function buildTratamientoBody(form) {
  const body = {};
  if (form.diagnosticoId) body.diagnosticoId = String(form.diagnosticoId);
  asignarSiTexto(body, 'motivo', form.motivo);
  cuerpoProducto(body, form, { conAplicacion: false });
  cuerpoUnidadVia(body, form);
  const frecuencia = enteroOpcional(form.frecuenciaHoras, 1, LIMITES_SANIDAD.frecuenciaHorasMax);
  if (Number.isInteger(frecuencia)) body.frecuenciaHoras = frecuencia;
  const duracion = enteroOpcional(form.duracionDias, 1, LIMITES_SANIDAD.duracionDiasMax);
  if (Number.isInteger(duracion)) body.duracionDias = duracion;
  body.fechaInicio = form.fechaInicio;
  asignarSiTexto(body, 'profesional', form.profesional);
  asignarSiTexto(body, 'profesionalRegistro', form.profesionalRegistro);
  asignarSiTexto(body, 'responsable', form.responsable);
  asignarSiTexto(body, 'observaciones', form.observaciones, { multilinea: true });
  return body;
}

// ---------------------------------------------------------------------------
// Aplicación (vacunación / medicamento)
// ---------------------------------------------------------------------------

export function formInicialAplicacion(hoy, tipo = 'VACUNACION') {
  return {
    tipo,
    tratamientoId: '',
    productoModo: MODOS_PRODUCTO.CATALOGO,
    productoId: '',
    productoNombre: '',
    principioActivo: '',
    concentracion: '',
    presentacion: '',
    fabricante: '',
    enfermedadObjetivo: '',
    loteProducto: '',
    fechaVencimientoProducto: '',
    dosis: '',
    unidad: '',
    unidadOtra: '',
    via: '',
    viaOtra: '',
    fechaAplicacion: hoy ?? '',
    horaAplicacion: '',
    proximaDosis: '',
    retiroLecheModo: MODOS_RETIRO.DESCONOCIDO,
    retiroLecheValor: '',
    retiroLecheOrigen: '',
    retiroCarneModo: MODOS_RETIRO.DESCONOCIDO,
    retiroCarneValor: '',
    retiroCarneOrigen: '',
    retiroAjusteMotivo: '',
    responsable: '',
    observaciones: '',
  };
}

/** Uso del producto según el tipo de aplicación (= tipoProductoCompatible). */
export const usoDeAplicacion = (tipo) => (tipo === 'VACUNACION' ? 'VACUNACION' : 'MEDICAMENTO');

/** Tratamientos vinculables a una aplicación de MEDICAMENTO: registro ACTIVO. */
export function tratamientosVinculables(tratamientos) {
  return (Array.isArray(tratamientos) ? tratamientos : []).filter(esActivo);
}

/**
 * Cambio de tipo: VACUNACION nunca lleva tratamiento; un producto del
 * catálogo incompatible con el nuevo uso se deselecciona.
 */
export function cambiarTipoAplicacion(form, tipo, productos = []) {
  const siguiente = { ...form, tipo };
  if (tipo === 'VACUNACION') siguiente.tratamientoId = '';
  const p = productoSeleccionado(siguiente, productos);
  if (p && !tipoProductoCompatible(p.tipo, usoDeAplicacion(tipo))) {
    return aplicarProductoAlForm({ ...siguiente, productoId: '' }, null);
  }
  return siguiente;
}

/**
 * Selección de un producto del catálogo en la aplicación: precarga retiros
 * con origen PRODUCTO (NULL del catálogo = retiro desconocido, sin origen),
 * enfermedad objetivo y unidad si estaban vacías. Sin producto: retiros a
 * desconocido. Los campos de snapshot NO se copian al formulario: se
 * muestran de solo lectura desde el catálogo.
 */
export function aplicarProductoAlForm(form, producto) {
  const siguiente = { ...form, productoId: producto ? String(producto.productoId) : '', retiroAjusteMotivo: '' };
  for (const [clave, valorProducto] of [['Leche', producto?.retiroLecheHoras], ['Carne', producto?.retiroCarneDias]]) {
    const { modo, valor } = modoDesdeRetiro(valorProducto ?? null);
    siguiente[`retiro${clave}Modo`] = modo;
    siguiente[`retiro${clave}Valor`] = valor;
    siguiente[`retiro${clave}Origen`] = valorProducto === null || valorProducto === undefined ? '' : 'PRODUCTO';
  }
  if (producto?.enfermedadObjetivo && !linea(form.enfermedadObjetivo)) siguiente.enfermedadObjetivo = producto.enfermedadObjetivo;
  if (producto?.unidad && !form.unidad) {
    siguiente.unidad = producto.unidad;
    siguiente.unidadOtra = producto.unidad === 'OTRA' ? (producto.unidadOtra ?? '') : '';
  }
  return siguiente;
}

/**
 * Cambio de un campo de retiro (modo/valor/origen). El origen lo elige el
 * usuario y NUNCA cambia solo:
 * - PRODUCTO: el valor ES el snapshot del catálogo (se rellena al elegirlo y
 *   no admite otro valor; sin catálogo o sin dato del catálogo no es válido).
 * - PROFESIONAL / MANUAL: valor editable; si difiere del snapshot del
 *   producto exige "Motivo del ajuste" (ver retiroAjustado).
 * Sin valor (retiro desconocido) no hay origen.
 */
export function cambiarRetiro(form, clave, campo, valor, producto) {
  const kOrigen = `retiro${clave}Origen`;
  const delProducto = valorRetiroProducto(producto, clave);
  const conProducto = origenProductoDisponible(producto, clave) && form?.productoModo === MODOS_PRODUCTO.CATALOGO;
  if (campo === 'Origen') {
    if (valor === 'PRODUCTO') {
      if (!conProducto) return { ...form, [kOrigen]: '' };
      const { modo, valor: texto } = modoDesdeRetiro(delProducto);
      return { ...form, [kOrigen]: 'PRODUCTO', [`retiro${clave}Modo`]: modo, [`retiro${clave}Valor`]: texto };
    }
    return { ...form, [kOrigen]: ORIGENES_RETIRO.includes(valor) ? valor : '' };
  }
  // Con origen PRODUCTO el valor queda fijado al del catálogo.
  if (form?.[kOrigen] === 'PRODUCTO' && conProducto) return form;
  const siguiente = { ...form, [`retiro${clave}${campo}`]: valor };
  const modo = siguiente[`retiro${clave}Modo`];
  if (modo === MODOS_RETIRO.DESCONOCIDO) {
    siguiente[kOrigen] = '';
    siguiente[`retiro${clave}Valor`] = '';
    return siguiente;
  }
  if (modo === MODOS_RETIRO.CERO) siguiente[`retiro${clave}Valor`] = '';
  return siguiente;
}

/** ¿El retiro del formulario difiere del indicado por el producto? (exige "Motivo del ajuste"). */
export function retiroAjustado(form, producto) {
  if (!producto || form?.productoModo !== MODOS_PRODUCTO.CATALOGO) return false;
  return [['Leche', producto.retiroLecheHoras], ['Carne', producto.retiroCarneDias]].some(([clave, delProducto]) => (
    delProducto !== null && delProducto !== undefined
      && valorRetiro(form[`retiro${clave}Modo`], form[`retiro${clave}Valor`]) !== delProducto
  ));
}

function valorRetiroProducto(producto, clave) {
  const v = clave === 'Leche' ? producto?.retiroLecheHoras : producto?.retiroCarneDias;
  return v === undefined ? null : v;
}

/** ¿Origen PRODUCTO disponible para este retiro? Solo con producto del catálogo que lo indique. */
export function origenProductoDisponible(producto, clave) {
  return valorRetiroProducto(producto, clave) !== null;
}

/**
 * Orígenes seleccionables para un retiro: PRODUCTO solo con producto del
 * catálogo que indique ese retiro; producto libre => PROFESIONAL o MANUAL.
 */
export function origenesRetiroDisponibles(form, producto, clave) {
  const conProducto = form?.productoModo === MODOS_PRODUCTO.CATALOGO && origenProductoDisponible(producto, clave);
  return ORIGENES_RETIRO.filter((o) => o !== 'PRODUCTO' || conProducto);
}

/** ¿El retiro está fijado al valor del catálogo (origen PRODUCTO)? */
export function retiroFijadoAlProducto(form, producto, clave) {
  return form?.[`retiro${clave}Origen`] === 'PRODUCTO' && origenesRetiroDisponibles(form, producto, clave).includes('PRODUCTO');
}

export function validarAplicacion(form, { min, max, productos = [], tratamientos = [] }) {
  const errores = {};
  if (!TIPOS_APLICACION.includes(form.tipo)) errores.tipo = 'Selecciona el tipo de aplicación.';
  const f = validarFechaHecho(form.fechaAplicacion, { min, max });
  if (f) errores.fechaAplicacion = f;
  if (form.horaAplicacion && !HORA.test(form.horaAplicacion)) errores.horaAplicacion = 'Usa el formato HH:MM.';
  if (form.tipo === 'VACUNACION' && form.tratamientoId) errores.tratamientoId = 'Una vacunación no se registra dentro de un tratamiento.';
  if (form.tipo === 'MEDICAMENTO' && form.tratamientoId && !errores.fechaAplicacion) {
    const t = tratamientos.find((x) => String(x.tratamientoId) === String(form.tratamientoId));
    const regla = reglaAplicacionContraTratamiento(t ?? null, form.fechaAplicacion);
    if (regla) errores[regla.code === 'TRATAMIENTO_NOT_FOUND' || regla.code === 'TRATAMIENTO_ANULADO' ? 'tratamientoId' : 'fechaAplicacion'] = MENSAJES_ERROR_SANIDAD[regla.code] ?? regla.message;
  }
  const uso = usoDeAplicacion(form.tipo);
  validarProducto(errores, form, productos, uso);
  if (form.productoModo !== MODOS_PRODUCTO.CATALOGO) {
    validarLargo(errores, 'presentacion', form.presentacion, LIMITES_SANIDAD.presentacion);
    validarLargo(errores, 'fabricante', form.fabricante, LIMITES_SANIDAD.fabricante);
  }
  validarLargo(errores, 'enfermedadObjetivo', form.enfermedadObjetivo, LIMITES_SANIDAD.enfermedadObjetivo, {
    requerido: form.tipo === 'VACUNACION',
    mensaje: 'Una vacunación exige la enfermedad objetivo.',
  });
  validarLargo(errores, 'loteProducto', form.loteProducto, LIMITES_SANIDAD.loteProducto);
  if (form.fechaVencimientoProducto && !FECHA_ISO.test(form.fechaVencimientoProducto)) errores.fechaVencimientoProducto = 'Fecha no válida.';
  if (form.proximaDosis) {
    if (!FECHA_ISO.test(form.proximaDosis)) errores.proximaDosis = 'Fecha no válida.';
    else if (FECHA_ISO.test(String(form.fechaAplicacion ?? '')) && form.proximaDosis <= form.fechaAplicacion) {
      errores.proximaDosis = 'La próxima dosis debe ser posterior a la fecha de aplicación.';
    }
  }
  validarUnidadVia(errores, form);
  const producto = productoSeleccionado(form, productos);
  for (const [clave, max, nombre] of [['Leche', LIMITES_SANIDAD.retiroLecheHorasMax, 'horas'], ['Carne', LIMITES_SANIDAD.retiroCarneDiasMax, 'días']]) {
    const modo = form[`retiro${clave}Modo`];
    const valor = valorRetiro(modo, form[`retiro${clave}Valor`]);
    const origen = form[`retiro${clave}Origen`];
    if (Number.isNaN(valor) || (Number.isInteger(valor) && valor > max)) {
      errores[`retiro${clave}Valor`] = `Indica un número entero de ${nombre} (1 a ${max}).`;
    } else if (valor !== null && !ORIGENES_RETIRO.includes(origen)) {
      errores[`retiro${clave}Origen`] = 'Indica el origen del retiro.';
    } else if (origen === 'PRODUCTO' && (!origenesRetiroDisponibles(form, producto, clave).includes('PRODUCTO')
      || valor !== valorRetiroProducto(producto, clave))) {
      errores[`retiro${clave}Origen`] = 'Con origen Producto el valor debe ser el del catálogo.';
    }
  }
  if (retiroAjustado(form, producto)) {
    validarLargo(errores, 'retiroAjusteMotivo', form.retiroAjusteMotivo, LIMITES_SANIDAD.retiroAjusteMotivo, {
      requerido: true,
      mensaje: 'El retiro difiere del indicado por el producto: indica el motivo del ajuste.',
    });
  }
  validarLargo(errores, 'responsable', form.responsable, LIMITES_SANIDAD.responsable, { requerido: true, mensaje: 'Indica el responsable.' });
  validarLargo(errores, 'observaciones', form.observaciones, LIMITES_SANIDAD.observaciones, { multilinea: true });
  return { valido: Object.keys(errores).length === 0, errores };
}

export function buildAplicacionBody(form, productos = []) {
  const body = { tipo: form.tipo };
  if (form.tipo === 'MEDICAMENTO' && form.tratamientoId) body.tratamientoId = String(form.tratamientoId);
  cuerpoProducto(body, form, { conAplicacion: true });
  asignarSiTexto(body, 'enfermedadObjetivo', form.enfermedadObjetivo);
  asignarSiTexto(body, 'loteProducto', form.loteProducto);
  if (form.fechaVencimientoProducto) body.fechaVencimientoProducto = form.fechaVencimientoProducto;
  cuerpoUnidadVia(body, form);
  body.fechaAplicacion = form.fechaAplicacion;
  if (form.horaAplicacion) body.horaAplicacion = form.horaAplicacion;
  if (form.proximaDosis) body.proximaDosis = form.proximaDosis;
  // NULL (desconocido) se OMITE: nunca se envía 0 en su lugar.
  const leche = valorRetiro(form.retiroLecheModo, form.retiroLecheValor);
  if (Number.isInteger(leche)) {
    body.retiroLecheHoras = leche;
    body.retiroLecheOrigen = form.retiroLecheOrigen;
  }
  const carne = valorRetiro(form.retiroCarneModo, form.retiroCarneValor);
  if (Number.isInteger(carne)) {
    body.retiroCarneDias = carne;
    body.retiroCarneOrigen = form.retiroCarneOrigen;
  }
  if (retiroAjustado(form, productoSeleccionado(form, productos))) asignarSiTexto(body, 'retiroAjusteMotivo', form.retiroAjusteMotivo);
  asignarSiTexto(body, 'responsable', form.responsable);
  asignarSiTexto(body, 'observaciones', form.observaciones, { multilinea: true });
  return body;
}

// ---------------------------------------------------------------------------
// Cierre y anulación
// ---------------------------------------------------------------------------

export function formInicialCierre(hoy) {
  return { resultado: '', fecha: hoy ?? '', observaciones: '' };
}

/**
 * Cierre único de diagnóstico (RESUELTO | CRONICO | DESCARTADO | OTRO) o
 * tratamiento (FINALIZADO | SUSPENDIDO; SUSPENDIDO exige observaciones).
 */
export function validarCierreSanidad(tipo, form, registro, { max, aplicaciones = [] }) {
  const errores = {};
  const resultados = tipo === 'TRATAMIENTO' ? RESULTADOS_CIERRE_TRATAMIENTO : RESULTADOS_CIERRE_DIAGNOSTICO;
  if (!resultados.includes(form.resultado)) errores.resultado = 'Selecciona el resultado.';
  if (!FECHA_ISO.test(String(form.fecha ?? ''))) errores.fecha = 'Indica la fecha de cierre.';
  else if (max && form.fecha > max) errores.fecha = 'La fecha no puede ser futura ni posterior al cierre del animal.';
  else {
    const ultima = tipo === 'TRATAMIENTO' ? ultimaAplicacionActiva(registro?.tratamientoId, aplicaciones) : null;
    const regla = reglaCierre(tipo, registro, { fecha: form.fecha, ultimaAplicacionActiva: ultima });
    if (regla) errores.fecha = MENSAJES_ERROR_SANIDAD[regla.code] ?? regla.message;
  }
  const obs = limpio(form.observaciones);
  if (tipo === 'TRATAMIENTO' && form.resultado === 'SUSPENDIDO' && !obs) {
    errores.observaciones = 'Suspender un tratamiento exige observaciones con el motivo.';
  } else if (obs.length > LIMITES_SANIDAD.observaciones) {
    errores.observaciones = `Máximo ${LIMITES_SANIDAD.observaciones} caracteres.`;
  }
  return { valido: Object.keys(errores).length === 0, errores };
}

export function buildCierreSanidadBody(form) {
  const body = { resultado: form.resultado, fecha: form.fecha };
  asignarSiTexto(body, 'observaciones', form.observaciones, { multilinea: true });
  return body;
}

export function validarMotivoAnulacion(motivo, confirmado) {
  const v = limpio(motivo);
  if (!v) return 'Indica el motivo de la anulación.';
  if (v.length > LIMITES_SANIDAD.motivoAnulacion) return `Máximo ${LIMITES_SANIDAD.motivoAnulacion} caracteres.`;
  if (!confirmado) return 'Confirma explícitamente la anulación.';
  return null;
}

export function buildAnularSanidadBody(motivo) {
  return { motivo: limpio(motivo) };
}

// ---------------------------------------------------------------------------
// Idempotencia (clientOperationId) e identidad
// ---------------------------------------------------------------------------

/**
 * Cuerpo final del POST: datos + clientOperationId + identidadEsperada
 * (solo con sesión real; el servidor la COMPARA, nunca la usa para escribir).
 */
export function conOperacion(body, clientOperationId, identidadEsperada = null) {
  return { ...body, clientOperationId, ...(identidadEsperada ? { identidadEsperada } : {}) };
}

/** Firma de la INTENCIÓN: acción + registro + datos (sin ids técnicos). */
export function firmaSanidad(accion, registroId, body) {
  return JSON.stringify([accion, registroId ?? null, body]);
}

/**
 * Un control por (acción, registro): misma intención -> mismo
 * clientOperationId (reintento, doble clic, reabrir tras INCIERTO); datos
 * distintos -> id nuevo. Se descarta solo tras un resultado definitivo.
 * Vive mientras el panel está montado (nunca se persiste).
 */
export function crearOperacionesSanidad(generarId) {
  const controles = new Map();
  const control = (clave) => {
    if (!controles.has(clave)) controles.set(clave, crearControlOperacion(generarId));
    return controles.get(clave);
  };
  return {
    idPara(accion, registroId, firma) {
      return control(`${accion}:${registroId ?? ''}`).revisar(firma);
    },
    resolver(accion, registroId, resultado) {
      if (resultado?.descartarOperacion) control(`${accion}:${registroId ?? ''}`).descartar();
    },
  };
}

// ---------------------------------------------------------------------------
// Resultados de escritura (Fase 3C) y mensajes de dominio
// ---------------------------------------------------------------------------

export const MENSAJE_INCIERTO_SANIDAD = 'No pudimos confirmar si la operación se guardó. Puedes reintentar: no se duplicará.';

// Mensajes funcionales por código (4xx). Nunca el `message` crudo del servidor.
export const MENSAJES_ERROR_SANIDAD = Object.freeze({
  // 403 / 404
  ROLE_FORBIDDEN: MENSAJE_ROLE_FORBIDDEN,
  ANIMAL_NOT_FOUND: 'Este animal no está disponible.',
  DIAGNOSTICO_NOT_FOUND: 'Este diagnóstico ya no está disponible. Actualiza la sanidad.',
  TRATAMIENTO_NOT_FOUND: 'Este tratamiento ya no está disponible. Actualiza la sanidad.',
  APLICACION_NOT_FOUND: 'Esta aplicación ya no está disponible. Actualiza la sanidad.',
  PRODUCTO_NOT_FOUND: 'El producto ya no está disponible en el catálogo.',
  // 409 animal
  ANIMAL_ANULADO: 'Este registro de animal está anulado y no admite registros sanitarios.',
  ANIMAL_YA_SALIDO: 'Este animal ya salió del hato: la acción no está permitida (solo owner o admin registran su historia y nunca tratamientos nuevos).',
  ANIMAL_YA_MUERTO: 'Este animal está registrado como muerto: la acción no está permitida (solo owner o admin registran su historia y nunca tratamientos nuevos).',
  FECHA_POSTERIOR_A_CIERRE_ANIMAL: 'La fecha no puede ser posterior a la salida o muerte del animal.',
  // 409 registros
  DIAGNOSTICO_CERRADO: 'El diagnóstico ya se cerró: el tratamiento no puede empezar después de su cierre.',
  DIAGNOSTICO_ANULADO: 'El diagnóstico está anulado.',
  DIAGNOSTICO_YA_CERRADO: 'Este diagnóstico ya estaba cerrado: el cierre es único.',
  DIAGNOSTICO_YA_ANULADO: 'Este diagnóstico ya estaba anulado.',
  DIAGNOSTICO_CON_TRATAMIENTOS_ACTIVOS: 'El diagnóstico tiene tratamientos activos: anúlalos primero.',
  TRATAMIENTO_ANULADO: 'El tratamiento está anulado.',
  TRATAMIENTO_YA_CERRADO: 'Este tratamiento ya estaba cerrado: el cierre es único.',
  TRATAMIENTO_YA_ANULADO: 'Este tratamiento ya estaba anulado.',
  TRATAMIENTO_CON_APLICACIONES_ACTIVAS: 'El tratamiento tiene aplicaciones activas: anúlalas primero.',
  APLICACION_YA_ANULADA: 'Esta aplicación ya estaba anulada.',
  // 409 fechas
  FECHA_ANTERIOR_A_DIAGNOSTICO: 'La fecha de inicio no puede ser anterior a la fecha del diagnóstico.',
  FECHA_ANTERIOR_A_TRATAMIENTO: 'La fecha de aplicación no puede ser anterior al inicio del tratamiento.',
  FECHA_POSTERIOR_A_CIERRE_TRATAMIENTO: 'El tratamiento ya se cerró: no admite aplicaciones posteriores a su cierre.',
  FECHA_CIERRE_ANTERIOR_AL_INICIO: 'La fecha de cierre no puede ser anterior a la fecha del registro.',
  FECHA_CIERRE_ANTERIOR_A_APLICACION: 'La fecha de cierre no puede ser anterior a la última aplicación activa del tratamiento.',
  // 409 producto / retiro
  PRODUCTO_ARCHIVADO: 'El producto está archivado: no se usa en registros nuevos. Elige otro o restáuralo en el catálogo.',
  PRODUCTO_TIPO_INCOMPATIBLE: 'El tipo del producto no corresponde: una vacunación usa una Vacuna; un medicamento o tratamiento usa un Medicamento u Otro.',
  RETIRO_NO_COINCIDE_CON_PRODUCTO: 'Con origen Producto el retiro debe ser el del catálogo. Para otro valor elige origen Profesional o Manual e indica el motivo del ajuste.',
  // 409 operación
  CLIENT_OPERATION_ID_REUSED: 'Esta operación ya se había usado con otros datos. Revisa la sanidad y vuelve a intentarlo.',
  IDENTIDAD_NO_COINCIDE: 'La sesión cambió en este dispositivo: esta operación no se envió. Recarga la página.',
  // 400
  INVALID_FECHA: 'Revisa la fecha: no puede ser futura ni anterior al nacimiento o ingreso del animal.',
  INVALID_HORA: 'Revisa la hora: usa el formato HH:MM y no puede ser futura.',
  INVALID_DIAGNOSTICO: 'Indica el diagnóstico.',
  INVALID_SINTOMAS: 'Revisa los síntomas (máximo 1000 caracteres).',
  INVALID_SEVERIDAD: 'Selecciona una severidad válida.',
  INVALID_PROFESIONAL: 'Revisa el nombre del profesional.',
  INVALID_PROFESIONAL_REGISTRO: 'Revisa el registro profesional.',
  INVALID_RESPONSABLE: 'Indica el responsable.',
  INVALID_OBSERVACIONES: 'Revisa las observaciones (máximo 500 caracteres).',
  INVALID_MOTIVO: 'Indica un motivo válido.',
  INVALID_PRODUCTO_ID: 'Selecciona un producto válido del catálogo.',
  INVALID_PRODUCTO_NOMBRE: 'Indica el nombre del producto.',
  INVALID_PRINCIPIO_ACTIVO: 'Revisa el principio activo.',
  INVALID_CONCENTRACION: 'Revisa la concentración.',
  INVALID_PRESENTACION: 'Revisa la presentación.',
  INVALID_FABRICANTE: 'Revisa el fabricante.',
  INVALID_ENFERMEDAD_OBJETIVO: 'Revisa la enfermedad objetivo.',
  INVALID_LOTE_PRODUCTO: 'Revisa el lote.',
  INVALID_FECHA_VENCIMIENTO: 'Revisa la fecha de vencimiento.',
  INVALID_PROXIMA_DOSIS: 'La próxima dosis debe ser una fecha válida posterior a la aplicación.',
  INVALID_DOSIS: 'Indica una dosis mayor que 0 (máximo 4 decimales).',
  INVALID_UNIDAD: 'Revisa la unidad.',
  INVALID_VIA: 'Revisa la vía.',
  INVALID_FRECUENCIA: 'Revisa la frecuencia (horas enteras).',
  INVALID_DURACION: 'Revisa la duración (días enteros).',
  INVALID_RETIRO: 'Revisa el retiro (número entero).',
  INVALID_RETIRO_ORIGEN: 'Revisa el origen del retiro: un retiro desconocido no lleva origen y el origen Producto exige un producto del catálogo.',
  INVALID_RETIRO_AJUSTE_MOTIVO: 'Revisa el motivo del ajuste (máximo 300 caracteres).',
  RETIRO_AJUSTE_MOTIVO_REQUERIDO: 'El retiro difiere del indicado por el producto: indica el motivo del ajuste.',
  INVALID_RESULTADO: 'Selecciona el resultado del cierre.',
  OBSERVACIONES_REQUERIDAS: 'Suspender un tratamiento exige observaciones con el motivo.',
  VACUNACION_SIN_TRATAMIENTO: 'Una vacunación no se registra dentro de un tratamiento.',
  ENFERMEDAD_OBJETIVO_REQUERIDA: 'Una vacunación exige la enfermedad objetivo.',
  SNAPSHOT_DESDE_CATALOGO: 'Con un producto del catálogo, sus datos salen del catálogo y no se editan aquí.',
  INVALID_TIPO: 'Selecciona el tipo.',
  INVALID_ANIMAL_ID: 'Este animal no está disponible.',
  INVALID_DIAGNOSTICO_ID: 'Selecciona un diagnóstico válido.',
  INVALID_TRATAMIENTO_ID: 'Selecciona un tratamiento válido.',
  INVALID_APLICACION_ID: 'Esta aplicación ya no está disponible. Actualiza la sanidad.',
});

// Código del servidor -> campo del formulario (para marcarlo).
const CAMPO_POR_ERROR = Object.freeze({
  INVALID_DIAGNOSTICO: 'diagnostico',
  INVALID_SINTOMAS: 'sintomas',
  INVALID_SEVERIDAD: 'severidad',
  INVALID_PROFESIONAL: 'profesional',
  INVALID_PROFESIONAL_REGISTRO: 'profesionalRegistro',
  INVALID_RESPONSABLE: 'responsable',
  INVALID_OBSERVACIONES: 'observaciones',
  OBSERVACIONES_REQUERIDAS: 'observaciones',
  INVALID_MOTIVO: 'motivo',
  INVALID_PRODUCTO_ID: 'productoId',
  PRODUCTO_ARCHIVADO: 'productoId',
  PRODUCTO_TIPO_INCOMPATIBLE: 'productoId',
  PRODUCTO_NOT_FOUND: 'productoId',
  INVALID_PRODUCTO_NOMBRE: 'productoNombre',
  INVALID_ENFERMEDAD_OBJETIVO: 'enfermedadObjetivo',
  ENFERMEDAD_OBJETIVO_REQUERIDA: 'enfermedadObjetivo',
  INVALID_LOTE_PRODUCTO: 'loteProducto',
  INVALID_FECHA_VENCIMIENTO: 'fechaVencimientoProducto',
  INVALID_PROXIMA_DOSIS: 'proximaDosis',
  INVALID_DOSIS: 'dosis',
  INVALID_UNIDAD: 'unidad',
  INVALID_VIA: 'via',
  INVALID_FRECUENCIA: 'frecuenciaHoras',
  INVALID_DURACION: 'duracionDias',
  INVALID_HORA: 'horaAplicacion',
  INVALID_RETIRO_AJUSTE_MOTIVO: 'retiroAjusteMotivo',
  RETIRO_AJUSTE_MOTIVO_REQUERIDO: 'retiroAjusteMotivo',
  INVALID_RESULTADO: 'resultado',
  VACUNACION_SIN_TRATAMIENTO: 'tratamientoId',
  DIAGNOSTICO_CERRADO: 'diagnosticoId',
  DIAGNOSTICO_ANULADO: 'diagnosticoId',
  TRATAMIENTO_ANULADO: 'tratamientoId',
  INVALID_DIAGNOSTICO_ID: 'diagnosticoId',
  INVALID_TRATAMIENTO_ID: 'tratamientoId',
});

// El campo de fecha depende de la acción.
const CAMPO_FECHA = Object.freeze({
  diagnostico: 'fechaDiagnostico',
  tratamiento: 'fechaInicio',
  aplicacion: 'fechaAplicacion',
  cerrarDiagnostico: 'fecha',
  cerrarTratamiento: 'fecha',
});
const CODIGOS_FECHA = new Set([
  'INVALID_FECHA', 'FECHA_POSTERIOR_A_CIERRE_ANIMAL', 'FECHA_ANTERIOR_A_DIAGNOSTICO', 'FECHA_ANTERIOR_A_TRATAMIENTO',
  'FECHA_POSTERIOR_A_CIERRE_TRATAMIENTO', 'FECHA_CIERRE_ANTERIOR_AL_INICIO', 'FECHA_CIERRE_ANTERIOR_A_APLICACION',
]);

// La vista quedó desactualizada respecto del servidor: recargar la sanidad (y la ficha).
const RECARGAR = new Set([
  'ANIMAL_ANULADO', 'ANIMAL_YA_SALIDO', 'ANIMAL_YA_MUERTO', 'ANIMAL_NOT_FOUND',
  'DIAGNOSTICO_NOT_FOUND', 'TRATAMIENTO_NOT_FOUND', 'APLICACION_NOT_FOUND',
  'DIAGNOSTICO_CERRADO', 'DIAGNOSTICO_ANULADO', 'DIAGNOSTICO_YA_CERRADO', 'DIAGNOSTICO_YA_ANULADO',
  'DIAGNOSTICO_CON_TRATAMIENTOS_ACTIVOS', 'TRATAMIENTO_ANULADO', 'TRATAMIENTO_YA_CERRADO', 'TRATAMIENTO_YA_ANULADO',
  'TRATAMIENTO_CON_APLICACIONES_ACTIVAS', 'APLICACION_YA_ANULADA', 'FECHA_POSTERIOR_A_CIERRE_TRATAMIENTO',
  'FECHA_CIERRE_ANTERIOR_A_APLICACION',
]);
// Producto cambió en el catálogo: recargar productos.
const RECARGAR_PRODUCTOS = new Set(['PRODUCTO_ARCHIVADO', 'PRODUCTO_TIPO_INCOMPATIBLE', 'PRODUCTO_NOT_FOUND', 'RETIRO_NO_COINCIDE_CON_PRODUCTO']);

export const ACCIONES_SANIDAD_UI = Object.freeze({
  diagnostico: { clave: 'diagnostico', exito: 'Diagnóstico registrado.' },
  cerrarDiagnostico: { clave: 'diagnostico', exito: 'Diagnóstico cerrado.' },
  anularDiagnostico: { clave: 'diagnostico', exito: 'Diagnóstico anulado. Se conserva en el historial.' },
  tratamiento: { clave: 'tratamiento', exito: 'Tratamiento registrado.' },
  cerrarTratamiento: { clave: 'tratamiento', exito: 'Tratamiento cerrado.' },
  anularTratamiento: { clave: 'tratamiento', exito: 'Tratamiento anulado. Se conserva en el historial.' },
  aplicacion: { clave: 'aplicacion', exito: 'Aplicación registrada.' },
  anularAplicacion: { clave: 'aplicacion', exito: 'Aplicación anulada. Se conserva en el historial.' },
});

/**
 * Respuesta de un POST de Sanidad -> { exito, tipo, mensaje, codigo?, campo?,
 * descartarOperacion, recargar, recargarProductos }:
 *   exito (201 o 200 yaExistia)   descarta el clientOperationId
 *   NO_ENVIADO / INCIERTO / SESION / CSRF   conserva el clientOperationId
 *   RECHAZADO / PERMISOS          mensaje de dominio; descarta
 */
export function resultadoSanidad(accion, result) {
  const def = ACCIONES_SANIDAD_UI[accion];
  if (result?.ok && result.data?.[def.clave]) {
    const yaExistia = Boolean(result.data.yaExistia);
    return {
      exito: true,
      tipo: yaExistia ? 'YA_EXISTIA' : 'OK',
      mensaje: yaExistia ? 'Esta operación ya estaba guardada (no se duplicó).' : def.exito,
      descartarOperacion: true,
      recargar: true,
      recargarProductos: false,
    };
  }
  const base = { exito: false, descartarOperacion: true, recargar: false, recargarProductos: false };
  const code = typeof result?.data?.error === 'string' ? result.data.error : null;
  if (result?.failure === 'REQUEST_NOT_SENT' || code === 'CSRF_UNAVAILABLE') {
    return { ...base, tipo: 'NO_ENVIADO', descartarOperacion: false, mensaje: MENSAJE_SIN_CONEXION };
  }
  if (!result || result.status === 0 || result.failure === 'NETWORK_ERROR' || code === 'NETWORK_ERROR' || result.status >= 500) {
    return { ...base, tipo: 'INCIERTO', descartarOperacion: false, mensaje: conCodigoSeguimiento(MENSAJE_INCIERTO_SANIDAD, result?.correlationId) };
  }
  if (result.failure === 'SESSION_EXPIRED' || result.status === 401) {
    return { ...base, tipo: 'SESION', descartarOperacion: false, mensaje: MENSAJE_SESION_EXPIRADA };
  }
  if (result.failure === 'CSRF_REJECTED') return { ...base, tipo: 'CSRF', descartarOperacion: false, mensaje: MENSAJE_CSRF };
  const campo = CODIGOS_FECHA.has(code) ? CAMPO_FECHA[accion] ?? null : CAMPO_POR_ERROR[code] ?? null;
  return {
    ...base,
    tipo: result.status === 403 ? 'PERMISOS' : 'RECHAZADO',
    codigo: code,
    campo,
    recargar: RECARGAR.has(code),
    recargarProductos: RECARGAR_PRODUCTOS.has(code),
    mensaje: mensajeError(result, MENSAJES_ERROR_SANIDAD),
  };
}
