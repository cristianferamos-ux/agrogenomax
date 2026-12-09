// ARCHIVO DERIVADO — NO EDITAR DIRECTAMENTE.
// Fuente canónica:
// shared/ganaderia/engine/sanidadRegistro.js
//
// FASE 6A.2 -- fuente CANÓNICA compartida de las reglas del registro sanitario
// individual (agx.sanidad_*, 0029) y ÚNICA editable: el backend usa un archivo
// DERIVADO (server/services/ganaderia/engine/sanidadRegistro.js: cabecera +
// este contenido, paridad exigida por ganaderiaEngineParidad.test.js) y el
// frontend la importará desde aquí. El servidor es la autoridad final.
//
// Modelo PURO: sin base de datos, sin reloj, sin I/O. Cada regla recibe los
// datos YA normalizados y devuelve null (permitido) o { code, status, message }
// (el servidor la convierte en la respuesta HTTP). Fechas calendario
// 'YYYY-MM-DD' (comparación lexicográfica = cronológica).
//
// Hechos (diagnósticos, tratamientos, aplicaciones): nacen ACTIVO, nunca se
// editan ni se borran; un error se ANULA (terminal) y se registra otro.
// Diagnóstico y tratamiento admiten UN cierre. Un registro ANULADO no
// interviene en ninguna regla (no acota fechas ni bloquea anulaciones).
//
// RETIRO: NULL = DESCONOCIDO (nunca equivale a cero); 0 = sin retiro
// declarado; > 0 = duración registrada. Nada de esto certifica aptitud de
// consumo: el modelo solo describe lo registrado.
import { sumarDias } from './fechas.js';

export const FECHA_MINIMA_SANIDAD = '1990-01-01';

export const TIPOS_PRODUCTO = Object.freeze(['VACUNA', 'MEDICAMENTO', 'OTRO']);
export const ESTADOS_PRODUCTO = Object.freeze(['ACTIVO', 'ARCHIVADO']);
export const UNIDADES = Object.freeze(['ML', 'MG', 'G', 'UI', 'DOSIS', 'TABLETA', 'BOLO', 'OTRA']);
export const VIAS = Object.freeze(['SUBCUTANEA', 'INTRAMUSCULAR', 'INTRAVENOSA', 'ORAL', 'TOPICA', 'INTRAMAMARIA',
  'INTRAUTERINA', 'INTRANASAL', 'OCULAR', 'OTRA']);
export const SEVERIDADES = Object.freeze(['LEVE', 'MODERADA', 'GRAVE']);
export const RESULTADOS_CIERRE_DIAGNOSTICO = Object.freeze(['RESUELTO', 'CRONICO', 'DESCARTADO', 'OTRO']);
export const RESULTADOS_CIERRE_TRATAMIENTO = Object.freeze(['FINALIZADO', 'SUSPENDIDO']);
export const TIPOS_APLICACION = Object.freeze(['VACUNACION', 'MEDICAMENTO']);
export const ORIGENES_RETIRO = Object.freeze(['PRODUCTO', 'PROFESIONAL', 'MANUAL']);

export const ESTADOS_REGISTRO_SANIDAD = Object.freeze({ ACTIVO: 'ACTIVO', ANULADO: 'ANULADO' });
export const ESTADOS_TRATAMIENTO = Object.freeze({
  EN_CURSO: 'EN_CURSO',
  FINALIZADO: 'FINALIZADO',
  SUSPENDIDO: 'SUSPENDIDO',
  ANULADO: 'ANULADO',
});
export const ESTADOS_RETIRO = Object.freeze({
  DESCONOCIDO: 'DESCONOCIDO',
  SIN_RETIRO_DECLARADO: 'SIN_RETIRO_DECLARADO',
  REGISTRADO: 'REGISTRADO',
});

// Acciones sobre la situación del animal.
export const ACCIONES_SANIDAD = Object.freeze({
  REGISTRAR_DIAGNOSTICO: 'REGISTRAR_DIAGNOSTICO',
  REGISTRAR_TRATAMIENTO: 'REGISTRAR_TRATAMIENTO',
  REGISTRAR_APLICACION: 'REGISTRAR_APLICACION',
  CERRAR: 'CERRAR',
  ANULAR: 'ANULAR',
});

// Roles que pueden registrar HISTORIA (hechos de un animal ya SALIDO/MUERTO).
export const ROLES_HISTORIA_SANITARIA = Object.freeze(['owner', 'admin']);

// Entidades: códigos de error coherentes por registro.
const ENTIDADES = Object.freeze({
  DIAGNOSTICO: { nombre: 'diagnóstico', prefijo: 'DIAGNOSTICO', fechaBase: 'fechaDiagnostico', genero: 'o' },
  TRATAMIENTO: { nombre: 'tratamiento', prefijo: 'TRATAMIENTO', fechaBase: 'fechaInicio', genero: 'o' },
  APLICACION: { nombre: 'aplicación', prefijo: 'APLICACION', fechaBase: 'fechaAplicacion', genero: 'a' },
});

const regla = (code, status, message) => ({ code, status, message });

const esAnulado = (registro) => registro?.estadoRegistro === ESTADOS_REGISTRO_SANIDAD.ANULADO;

/** Límite inferior de un hecho del animal: max(1990-01-01, nacimiento, ingreso). */
export function fechaMinimaHechoAnimal({ fechaNacimiento = null, fechaIngreso = null } = {}) {
  return [FECHA_MINIMA_SANIDAD, fechaNacimiento, fechaIngreso].filter(Boolean).reduce((a, b) => (b > a ? b : a));
}

/** fechaEvento >= max(1990-01-01, nacimiento, ingreso). 400 INVALID_FECHA. */
export function reglaFechaContraAnimal(fecha, animal, campo = 'fecha') {
  const limites = [
    ['la fecha de nacimiento', animal?.fechaNacimiento],
    ['la fecha de ingreso', animal?.fechaIngreso],
  ];
  if (fecha < FECHA_MINIMA_SANIDAD) {
    return regla('INVALID_FECHA', 400, `${campo} no puede ser anterior a ${FECHA_MINIMA_SANIDAD}.`);
  }
  for (const [descripcion, limite] of limites) {
    if (limite && fecha < limite) {
      return regla('INVALID_FECHA', 400, `${campo} no puede ser anterior a ${descripcion} del animal (${limite}).`);
    }
  }
  return null;
}

function errorCerrado(estadoOperativo, accion) {
  return estadoOperativo === 'MUERTO'
    ? regla('ANIMAL_YA_MUERTO', 409, `El animal está registrado como muerto: ${accion}.`)
    : regla('ANIMAL_YA_SALIDO', 409, `El animal ya salió del hato: ${accion}.`);
}

/**
 * Situación del animal frente a una escritura sanitaria. `animal` =
 * { estado, estadoOperativo, cierreFecha }; `rol` = rol de la SESIÓN; `fecha`
 * = fecha del hecho o del cierre (no aplica a ANULAR).
 *   ANULADO          -> ninguna escritura sanitaria.
 *   EN_HATO          -> flujo normal.
 *   SALIDO / MUERTO  -> tratamiento nuevo: nunca; diagnóstico / aplicación:
 *                       solo owner/admin y fecha <= cierre del animal;
 *                       cerrar: fecha <= cierre del animal; anular: permitido
 *                       (el rol de anulación lo exige la ruta).
 */
export function reglaSituacionAnimal({ animal, rol, accion, fecha = null }) {
  if (!animal) return regla('ANIMAL_NOT_FOUND', 404, 'Animal no encontrado.');
  if (animal.estado !== 'ACTIVO') {
    return regla('ANIMAL_ANULADO', 409, 'El animal está anulado: no admite registros sanitarios.');
  }
  const cerrado = animal.estadoOperativo === 'SALIDO' || animal.estadoOperativo === 'MUERTO';
  if (!cerrado || accion === ACCIONES_SANIDAD.ANULAR) return null;
  if (accion === ACCIONES_SANIDAD.REGISTRAR_TRATAMIENTO) {
    return errorCerrado(animal.estadoOperativo, 'no admite tratamientos nuevos');
  }
  if (accion !== ACCIONES_SANIDAD.CERRAR && !ROLES_HISTORIA_SANITARIA.includes(rol)) {
    return errorCerrado(animal.estadoOperativo, 'solo owner o admin registran su historia sanitaria');
  }
  if (fecha && animal.cierreFecha && fecha > animal.cierreFecha) {
    return regla(
      'FECHA_POSTERIOR_A_CIERRE_ANIMAL',
      409,
      `La fecha no puede ser posterior a la salida o muerte del animal (${animal.cierreFecha}).`,
    );
  }
  return null;
}

/** Uso de un producto: VACUNACION exige VACUNA; MEDICAMENTO / TRATAMIENTO, MEDICAMENTO u OTRO. */
export function tipoProductoCompatible(tipoProducto, uso) {
  if (uso === 'VACUNACION') return tipoProducto === 'VACUNA';
  return tipoProducto === 'MEDICAMENTO' || tipoProducto === 'OTRO';
}

/** Producto del catálogo usable en un registro nuevo (null = invisible en el tenant). */
export function reglaProductoUsable(producto, uso) {
  if (!producto) return regla('PRODUCTO_NOT_FOUND', 404, 'Producto no encontrado en el catálogo.');
  if (producto.estado !== 'ACTIVO') {
    return regla('PRODUCTO_ARCHIVADO', 409, 'El producto está archivado: no se usa en registros nuevos.');
  }
  if (!tipoProductoCompatible(producto.tipo, uso)) {
    return regla(
      'PRODUCTO_TIPO_INCOMPATIBLE',
      409,
      uso === 'VACUNACION'
        ? 'Una vacunación usa un producto de tipo VACUNA.'
        : 'Un medicamento o tratamiento usa un producto de tipo MEDICAMENTO u OTRO.',
    );
  }
  return null;
}

// Campos que, con producto del catálogo, salen SOLO del catálogo (snapshot).
export const CAMPOS_SNAPSHOT_CATALOGO = Object.freeze(['productoNombre', 'principioActivo', 'concentracion', 'presentacion', 'fabricante']);

/**
 * Forma de la entrada respecto del producto: con productoId los campos de
 * snapshot NO se envían (los fija el catálogo); sin productoId (producto
 * libre) productoNombre es obligatorio.
 */
export function reglaEntradaProducto(entrada) {
  if (entrada.productoId) {
    const enviados = CAMPOS_SNAPSHOT_CATALOGO.filter((c) => entrada[c] !== undefined && entrada[c] !== null);
    if (enviados.length > 0) {
      return regla('SNAPSHOT_DESDE_CATALOGO', 400, `Con productoId estos campos salen del catálogo: ${enviados.join(', ')}.`);
    }
    return null;
  }
  if (!entrada.productoNombre) return regla('INVALID_PRODUCTO_NOMBRE', 400, 'productoNombre es obligatorio sin productoId.');
  return null;
}

/**
 * Snapshot que se persiste. Con producto: identidad del catálogo al registrar
 * (cambiar el catálogo después no altera el registro). enfermedadObjetivo:
 * la enviada o, si falta, la del catálogo. Retiros *_producto: solo con
 * producto (NULL si el catálogo no lo indica).
 */
export function snapshotProducto(producto, entrada) {
  if (!producto) {
    return {
      productoNombre: entrada.productoNombre ?? null,
      principioActivo: entrada.principioActivo ?? null,
      concentracion: entrada.concentracion ?? null,
      presentacion: entrada.presentacion ?? null,
      fabricante: entrada.fabricante ?? null,
      enfermedadObjetivo: entrada.enfermedadObjetivo ?? null,
      retiroLecheHorasProducto: null,
      retiroCarneDiasProducto: null,
    };
  }
  return {
    productoNombre: producto.nombreComercial,
    principioActivo: producto.principioActivo ?? null,
    concentracion: producto.concentracion ?? null,
    presentacion: producto.presentacion ?? null,
    fabricante: producto.fabricante ?? null,
    enfermedadObjetivo: entrada.enfermedadObjetivo ?? producto.enfermedadObjetivo ?? null,
    retiroLecheHorasProducto: producto.retiroLecheHoras ?? null,
    retiroCarneDiasProducto: producto.retiroCarneDias ?? null,
  };
}

/**
 * Fuente del snapshot de un registro con productoId:
 *   CATALOGO_ACTUAL       el servidor lee el producto vigente y genera el
 *                         snapshot (ÚNICA fuente de la ruta HTTP online).
 *   SNAPSHOT_PREVALIDADO  el snapshot capturado al momento de la operación
 *                         (reservado a infraestructura interna futura, p. ej.
 *                         sync offline 6D): se persiste TAL CUAL, sin leer ni
 *                         sustituir sus valores por el catálogo vigente.
 */
export const FUENTES_SNAPSHOT = Object.freeze({
  CATALOGO_ACTUAL: 'CATALOGO_ACTUAL',
  SNAPSHOT_PREVALIDADO: 'SNAPSHOT_PREVALIDADO',
});

// Campos de un snapshot prevalidado (= columnas snapshot de 0029).
export const CAMPOS_SNAPSHOT_PREVALIDADO = Object.freeze([
  'productoNombre', 'principioActivo', 'concentracion', 'presentacion', 'fabricante', 'enfermedadObjetivo',
  'retiroLecheHorasProducto', 'retiroCarneDiasProducto',
]);

const esTextoOpcional = (v) => v === null || (typeof v === 'string' && v.trim() !== '' && v.length <= 200);
const esRetiroOpcional = (v, max) => v === null || (Number.isInteger(v) && v >= 0 && v <= max);

/**
 * Forma de un snapshot prevalidado: todos los campos presentes (null = sin
 * dato), productoNombre obligatorio, retiros en el rango de 0029. Exige
 * productoId (sin producto no hay snapshot de catálogo).
 */
export function reglaSnapshotPrevalidado(entrada, snapshot) {
  if (!entrada.productoId) {
    return regla('INVALID_SNAPSHOT', 400, 'Un snapshot prevalidado exige productoId.');
  }
  if (!snapshot || typeof snapshot !== 'object' || CAMPOS_SNAPSHOT_PREVALIDADO.some((c) => !Object.hasOwn(snapshot, c))) {
    return regla('INVALID_SNAPSHOT', 400, `El snapshot prevalidado debe incluir: ${CAMPOS_SNAPSHOT_PREVALIDADO.join(', ')}.`);
  }
  const textosOk = typeof snapshot.productoNombre === 'string' && snapshot.productoNombre.trim() !== ''
    && ['principioActivo', 'concentracion', 'presentacion', 'fabricante', 'enfermedadObjetivo'].every((c) => esTextoOpcional(snapshot[c]));
  if (!textosOk || !esRetiroOpcional(snapshot.retiroLecheHorasProducto, 8760) || !esRetiroOpcional(snapshot.retiroCarneDiasProducto, 3650)) {
    return regla('INVALID_SNAPSHOT', 400, 'El snapshot prevalidado tiene valores inválidos.');
  }
  return null;
}

/** Snapshot prevalidado persistido tal cual; enfermedadObjetivo: la enviada o la del snapshot. */
export function snapshotDesdePrevalidado(snapshot, entrada) {
  const out = {};
  for (const c of CAMPOS_SNAPSHOT_PREVALIDADO) out[c] = snapshot[c];
  out.enfermedadObjetivo = entrada.enfermedadObjetivo ?? snapshot.enfermedadObjetivo ?? null;
  return out;
}

/** VACUNACION: enfermedad objetivo obligatoria (enviada o del catálogo) y sin tratamiento. */
export function reglaTipoAplicacion(entrada, snapshot) {
  if (entrada.tipo !== 'VACUNACION') return null;
  if (entrada.tratamientoId) {
    return regla('VACUNACION_SIN_TRATAMIENTO', 400, 'Una vacunación no se registra dentro de un tratamiento.');
  }
  if (!snapshot.enfermedadObjetivo) {
    return regla('ENFERMEDAD_OBJETIVO_REQUERIDA', 400, 'Una vacunación exige enfermedadObjetivo.');
  }
  return null;
}

/** NULL = DESCONOCIDO; 0 = SIN_RETIRO_DECLARADO; > 0 = REGISTRADO. */
export function clasificarRetiro(valor) {
  if (valor === null || valor === undefined) return ESTADOS_RETIRO.DESCONOCIDO;
  return valor === 0 ? ESTADOS_RETIRO.SIN_RETIRO_DECLARADO : ESTADOS_RETIRO.REGISTRADO;
}

const RETIROS = Object.freeze([
  { valor: 'retiroLecheHoras', origen: 'retiroLecheOrigen', snapshot: 'retiroLecheHorasProducto', nombre: 'leche' },
  { valor: 'retiroCarneDias', origen: 'retiroCarneOrigen', snapshot: 'retiroCarneDiasProducto', nombre: 'carne' },
]);

/**
 * Retiros de una aplicación (entrada normalizada + snapshot):
 *   - valor NULL <=> origen NULL (DESCONOCIDO no tiene origen);
 *   - origen PRODUCTO exige producto del catálogo y valor == snapshot;
 *   - apartarse de un retiro que el catálogo sí indicaba exige motivo.
 */
export function reglaRetiros(entrada, snapshot) {
  for (const r of RETIROS) {
    const valor = entrada[r.valor] ?? null;
    const origen = entrada[r.origen] ?? null;
    if ((valor === null) !== (origen === null)) {
      return regla('INVALID_RETIRO_ORIGEN', 400, `Retiro de ${r.nombre}: el valor y su origen van juntos (sin valor = DESCONOCIDO, sin origen).`);
    }
    if (origen === 'PRODUCTO') {
      if (!entrada.productoId) {
        return regla('INVALID_RETIRO_ORIGEN', 400, `Retiro de ${r.nombre}: origen PRODUCTO exige un producto del catálogo.`);
      }
      if (snapshot[r.snapshot] === null || valor !== snapshot[r.snapshot]) {
        return regla(
          'RETIRO_NO_COINCIDE_CON_PRODUCTO',
          409,
          `Retiro de ${r.nombre}: con origen PRODUCTO el valor debe ser el del catálogo (${snapshot[r.snapshot] ?? 'sin dato'}).`,
        );
      }
    }
  }
  const ajustado = RETIROS.some((r) => snapshot[r.snapshot] !== null && (entrada[r.valor] ?? null) !== snapshot[r.snapshot]);
  if (ajustado && !entrada.retiroAjusteMotivo) {
    return regla('RETIRO_AJUSTE_MOTIVO_REQUERIDO', 400, 'El retiro difiere del indicado por el producto: indica el motivo del ajuste.');
  }
  return null;
}

// Cierre de diagnóstico que NO acota tratamientos posteriores: CRONICO
// significa que la condición persiste (el cierre puede ser administrativo).
// RESUELTO, DESCARTADO y OTRO (regla conservadora) sí los acotan.
export const RESULTADOS_DIAGNOSTICO_SIN_LIMITE_TRATAMIENTO = Object.freeze(['CRONICO']);

/**
 * Tratamiento que cuelga de un diagnóstico (null = no visible en el
 * animal/tenant): fechaInicio >= fecha del diagnóstico y, si está cerrado
 * (salvo CRONICO), fechaInicio <= fecha de cierre.
 */
export function reglaTratamientoContraDiagnostico(diagnostico, fechaInicio) {
  if (!diagnostico) return regla('DIAGNOSTICO_NOT_FOUND', 404, 'Diagnóstico no encontrado en este animal.');
  if (esAnulado(diagnostico)) return regla('DIAGNOSTICO_ANULADO', 409, 'El diagnóstico está anulado.');
  if (fechaInicio < diagnostico.fechaDiagnostico) {
    return regla(
      'FECHA_ANTERIOR_A_DIAGNOSTICO',
      409,
      `fechaInicio no puede ser anterior al diagnóstico (${diagnostico.fechaDiagnostico}).`,
    );
  }
  const cierre = diagnostico.cierre;
  if (cierre && !RESULTADOS_DIAGNOSTICO_SIN_LIMITE_TRATAMIENTO.includes(cierre.resultado) && fechaInicio > cierre.fecha) {
    return regla(
      'DIAGNOSTICO_CERRADO',
      409,
      `El diagnóstico se cerró (${cierre.resultado}) el ${cierre.fecha}: el tratamiento no puede empezar después.`,
    );
  }
  return null;
}

/** Aplicación ligada a un tratamiento: inicio <= fecha <= cierre (si está cerrado). */
export function reglaAplicacionContraTratamiento(tratamiento, fechaAplicacion) {
  if (!tratamiento) return regla('TRATAMIENTO_NOT_FOUND', 404, 'Tratamiento no encontrado en este animal.');
  if (esAnulado(tratamiento)) return regla('TRATAMIENTO_ANULADO', 409, 'El tratamiento está anulado.');
  if (fechaAplicacion < tratamiento.fechaInicio) {
    return regla(
      'FECHA_ANTERIOR_A_TRATAMIENTO',
      409,
      `fechaAplicacion no puede ser anterior al inicio del tratamiento (${tratamiento.fechaInicio}).`,
    );
  }
  if (tratamiento.cierre && fechaAplicacion > tratamiento.cierre.fecha) {
    return regla(
      'FECHA_POSTERIOR_A_CIERRE_TRATAMIENTO',
      409,
      `El tratamiento se cerró el ${tratamiento.cierre.fecha}: no admite aplicaciones posteriores.`,
    );
  }
  return null;
}

/**
 * Cierre único de un diagnóstico o tratamiento. `ultimaAplicacionActiva`
 * (solo tratamiento): fecha de la última aplicación ACTIVA ligada.
 */
export function reglaCierre(entidad, registro, { fecha, ultimaAplicacionActiva = null } = {}) {
  const e = ENTIDADES[entidad];
  if (!registro) return regla(`${e.prefijo}_NOT_FOUND`, 404, `${e.nombre[0].toUpperCase()}${e.nombre.slice(1)} no encontrad${e.genero}.`);
  if (esAnulado(registro)) return regla(`${e.prefijo}_ANULADO`, 409, `El ${e.nombre} está anulado.`);
  if (registro.cierre) return regla(`${e.prefijo}_YA_CERRADO`, 409, `El ${e.nombre} ya está cerrado: el cierre es único.`);
  const base = registro[e.fechaBase];
  if (fecha < base) {
    return regla('FECHA_CIERRE_ANTERIOR_AL_INICIO', 409, `La fecha de cierre no puede ser anterior a ${base}.`);
  }
  if (ultimaAplicacionActiva && fecha < ultimaAplicacionActiva) {
    return regla(
      'FECHA_CIERRE_ANTERIOR_A_APLICACION',
      409,
      `La fecha de cierre no puede ser anterior a la última aplicación activa del tratamiento (${ultimaAplicacionActiva}).`,
    );
  }
  return null;
}

/** Anulación terminal. `dependientesActivos` = tratamientos (diagnóstico) o aplicaciones (tratamiento) ACTIVOS. */
export function reglaAnulacion(entidad, registro, { dependientesActivos = 0 } = {}) {
  const e = ENTIDADES[entidad];
  if (!registro) return regla(`${e.prefijo}_NOT_FOUND`, 404, `${e.nombre[0].toUpperCase()}${e.nombre.slice(1)} no encontrad${e.genero}.`);
  if (esAnulado(registro)) {
    return regla(`${e.prefijo}_YA_ANULAD${e.genero.toUpperCase()}`, 409, `El registro ya está anulado.`);
  }
  if (entidad === 'DIAGNOSTICO' && dependientesActivos > 0) {
    return regla('DIAGNOSTICO_CON_TRATAMIENTOS_ACTIVOS', 409, 'El diagnóstico tiene tratamientos activos: anúlalos primero.');
  }
  if (entidad === 'TRATAMIENTO' && dependientesActivos > 0) {
    return regla('TRATAMIENTO_CON_APLICACIONES_ACTIVAS', 409, 'El tratamiento tiene aplicaciones activas: anúlalas primero.');
  }
  return null;
}

/** Estado DERIVADO de un tratamiento (nunca se persiste). */
export function estadoTratamiento(tratamiento) {
  if (esAnulado(tratamiento)) return ESTADOS_TRATAMIENTO.ANULADO;
  if (tratamiento?.cierre?.resultado === 'SUSPENDIDO') return ESTADOS_TRATAMIENTO.SUSPENDIDO;
  if (tratamiento?.cierre) return ESTADOS_TRATAMIENTO.FINALIZADO;
  return ESTADOS_TRATAMIENTO.EN_CURSO;
}

/** Fin previsto DERIVADO: último día del plan (inicio + duración - 1). null sin duración. */
export function finPrevistoTratamiento({ fechaInicio, duracionDias }) {
  if (!fechaInicio || !Number.isInteger(duracionDias) || duracionDias < 1) return null;
  return sumarDias(fechaInicio, duracionDias - 1);
}

/**
 * La salida/muerte del animal no puede quedar antes del último hecho
 * sanitario ACTIVO (fecha de hecho o de cierre). 400 INVALID_FECHA.
 */
export function reglaCierreAnimalContraSanidad(fechaCierreAnimal, ultimoHechoSanitario, campo = 'fecha') {
  if (ultimoHechoSanitario && fechaCierreAnimal < ultimoHechoSanitario) {
    return regla(
      'INVALID_FECHA',
      400,
      `${campo} no puede ser anterior al último registro sanitario activo del animal (${ultimoHechoSanitario}).`,
    );
  }
  return null;
}
