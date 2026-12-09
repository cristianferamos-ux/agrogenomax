// FASE 6A.2 -- validación de cuerpos HTTP de Sanidad (sin I/O).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateAnularSanidadBody,
  validateCerrarDiagnosticoBody,
  validateCerrarTratamientoBody,
  validateCrearAplicacionBody,
  validateCrearDiagnosticoBody,
  validateCrearProductoBody,
  validateCrearTratamientoBody,
  validateEditarProductoBody,
  validateListProductosQuery,
} from '../sanidadValidation.js';
import { buildSanidadIntentCanonical, computeSanidadIntentHash } from '../sanidadIntentHash.js';

const OP = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const HOY = { hoy: '2026-12-09', horaAhora: '10:00' };
const falla = (fn, code) => assert.throws(fn, (e) => { assert.equal(e.code, code, e.message); assert.equal(typeof e.status, 'number'); return true; });

const PRODUCTO = { clientOperationId: OP, tipo: 'MEDICAMENTO', nombreComercial: '  Oxitetraciclina   LA ', retiroCarneDias: 28 };
const DIAG = { clientOperationId: OP, fechaDiagnostico: '2026-12-01', diagnostico: 'Mastitis', responsable: 'Ana' };
const TRAT = { clientOperationId: OP, motivo: 'Mastitis', productoNombre: 'Penicilina', dosis: 10, unidad: 'ML', via: 'INTRAMUSCULAR',
  fechaInicio: '2026-12-01', responsable: 'Ana' };
const APLI = { clientOperationId: OP, tipo: 'VACUNACION', productoNombre: 'Aftosa', enfermedadObjetivo: 'Fiebre aftosa', dosis: 2,
  unidad: 'ML', via: 'SUBCUTANEA', fechaAplicacion: '2026-12-01', responsable: 'Ana' };

describe('catálogo', () => {
  test('alta normaliza espacios y exige tipo/nombre', () => {
    const v = validateCrearProductoBody(PRODUCTO);
    assert.equal(v.nombreComercial, 'Oxitetraciclina LA');
    assert.equal(v.retiroLecheHoras, null);
    assert.equal(v.retiroCarneDias, 28);
    falla(() => validateCrearProductoBody({ ...PRODUCTO, tipo: 'PIENSO' }), 'INVALID_TIPO');
    falla(() => validateCrearProductoBody({ ...PRODUCTO, nombreComercial: '   ' }), 'INVALID_NOMBRE_COMERCIAL');
    falla(() => validateCrearProductoBody({ ...PRODUCTO, retiroCarneDias: -1 }), 'INVALID_RETIRO');
    falla(() => validateCrearProductoBody({ ...PRODUCTO, retiroLecheHoras: 1.5 }), 'INVALID_RETIRO');
    falla(() => validateCrearProductoBody({ ...PRODUCTO, unidad: 'OTRA' }), 'INVALID_UNIDAD');
    assert.equal(validateCrearProductoBody({ ...PRODUCTO, unidad: 'OTRA', unidadOtra: 'Gotas' }).unidadOtra, 'Gotas');
  });
  test('tenant, actor y campos técnicos del cliente -> FORBIDDEN_FIELDS', () => {
    for (const k of ['organizacionId', 'rol', 'creadoPor', 'intentHash', 'estado', 'productoId']) {
      falla(() => validateCrearProductoBody({ ...PRODUCTO, [k]: 'x' }), 'FORBIDDEN_FIELDS');
    }
  });
  test('PATCH: tipo inmutable, precondición obligatoria, estado ACTIVO|ARCHIVADO, parcial', () => {
    const pre = { actualizadoEnEsperado: '2026-12-01T10:00:00.123456Z' };
    falla(() => validateEditarProductoBody({ ...pre, tipo: 'VACUNA' }), 'PRODUCTO_TIPO_INMUTABLE');
    falla(() => validateEditarProductoBody({ fabricante: 'X' }), 'INVALID_ACTUALIZADO_EN_ESPERADO');
    falla(() => validateEditarProductoBody({ ...pre }), 'INVALID_BODY');
    falla(() => validateEditarProductoBody({ ...pre, estado: 'BORRADO' }), 'INVALID_ESTADO');
    falla(() => validateEditarProductoBody({ ...pre, organizacionId: 'x', fabricante: 'X' }), 'FORBIDDEN_FIELDS');
    assert.deepEqual(validateEditarProductoBody({ ...pre, estado: 'ARCHIVADO' }).cambios, { estado: 'ARCHIVADO' });
    assert.deepEqual(validateEditarProductoBody({ ...pre, fabricante: null }).cambios, { fabricante: null });
  });
  test('listado: por defecto solo ACTIVO', () => {
    assert.deepEqual(validateListProductosQuery({}), { estado: 'ACTIVO', tipo: null });
    assert.equal(validateListProductosQuery({ estado: 'TODOS' }).estado, 'TODOS');
    falla(() => validateListProductosQuery({ organizacionId: 'x' }), 'FORBIDDEN_FIELDS');
  });
});

describe('hechos', () => {
  test('fecha futura, anterior a 1990 o inválida -> 400 INVALID_FECHA', () => {
    for (const f of ['2026-12-10', '1989-12-31', '2026-02-30', 'ayer']) {
      falla(() => validateCrearDiagnosticoBody({ ...DIAG, fechaDiagnostico: f }, HOY), 'INVALID_FECHA');
      falla(() => validateCrearTratamientoBody({ ...TRAT, fechaInicio: f }, HOY), 'INVALID_FECHA');
      falla(() => validateCrearAplicacionBody({ ...APLI, fechaAplicacion: f }, HOY), 'INVALID_FECHA');
    }
    assert.equal(validateCrearDiagnosticoBody({ ...DIAG, fechaDiagnostico: '2026-12-09' }, HOY).fechaDiagnostico, '2026-12-09');
  });
  test('responsable obligatorio; severidad catálogo; textos acotados', () => {
    falla(() => validateCrearDiagnosticoBody({ ...DIAG, responsable: ' ' }, HOY), 'INVALID_RESPONSABLE');
    falla(() => validateCrearDiagnosticoBody({ ...DIAG, severidad: 'CRITICA' }, HOY), 'INVALID_SEVERIDAD');
    falla(() => validateCrearDiagnosticoBody({ ...DIAG, observaciones: 'x'.repeat(501) }, HOY), 'INVALID_OBSERVACIONES');
    falla(() => validateCrearDiagnosticoBody({ ...DIAG, registradoPor: 'x' }, HOY), 'FORBIDDEN_FIELDS');
  });
  test('dosis > 0, máx. 4 decimales; unidad/vía OTRA con texto', () => {
    for (const d of [0, -1, '10', Number.NaN, 1.00001, 1e9]) falla(() => validateCrearTratamientoBody({ ...TRAT, dosis: d }, HOY), 'INVALID_DOSIS');
    assert.equal(validateCrearTratamientoBody({ ...TRAT, dosis: 0.0005 }, HOY).dosis, 0.0005);
    falla(() => validateCrearTratamientoBody({ ...TRAT, via: 'OTRA' }, HOY), 'INVALID_VIA');
    falla(() => validateCrearTratamientoBody({ ...TRAT, viaOtra: 'Oral' }, HOY), 'INVALID_VIA');
    falla(() => validateCrearTratamientoBody({ ...TRAT, frecuenciaHoras: 0 }, HOY), 'INVALID_FRECUENCIA');
    falla(() => validateCrearTratamientoBody({ ...TRAT, duracionDias: 3651 }, HOY), 'INVALID_DURACION');
  });
  test('producto: libre exige nombre; con productoId el snapshot sale del catálogo', () => {
    falla(() => validateCrearTratamientoBody({ ...TRAT, productoNombre: undefined }, HOY), 'INVALID_PRODUCTO_NOMBRE');
    falla(() => validateCrearTratamientoBody({ ...TRAT, productoId: '5' }, HOY), 'SNAPSHOT_DESDE_CATALOGO');
    const v = validateCrearTratamientoBody({ ...TRAT, productoNombre: undefined, productoId: 5 }, HOY);
    assert.equal(v.productoId, '5');
    falla(() => validateCrearAplicacionBody({ ...APLI, productoId: '5', fabricante: 'Lab' }, HOY), 'SNAPSHOT_DESDE_CATALOGO');
  });
  test('aplicación: VACUNACION sin tratamiento; proximaDosis futura permitida y > fecha', () => {
    falla(() => validateCrearAplicacionBody({ ...APLI, tratamientoId: '3' }, HOY), 'VACUNACION_SIN_TRATAMIENTO');
    assert.equal(validateCrearAplicacionBody({ ...APLI, proximaDosis: '2027-06-01' }, HOY).proximaDosis, '2027-06-01');
    falla(() => validateCrearAplicacionBody({ ...APLI, proximaDosis: '2026-12-01' }, HOY), 'INVALID_PROXIMA_DOSIS');
    const med = validateCrearAplicacionBody({ ...APLI, tipo: 'MEDICAMENTO', tratamientoId: '3', enfermedadObjetivo: null }, HOY);
    assert.equal(med.tratamientoId, '3');
  });
  test('aplicación: hora no futura el día de hoy; retiros enteros en rango', () => {
    falla(() => validateCrearAplicacionBody({ ...APLI, fechaAplicacion: '2026-12-09', horaAplicacion: '10:01' }, HOY), 'INVALID_HORA');
    assert.equal(validateCrearAplicacionBody({ ...APLI, fechaAplicacion: '2026-12-08', horaAplicacion: '23:00' }, HOY).horaAplicacion, '23:00');
    falla(() => validateCrearAplicacionBody({ ...APLI, retiroLecheHoras: 8761, retiroLecheOrigen: 'MANUAL' }, HOY), 'INVALID_RETIRO');
    falla(() => validateCrearAplicacionBody({ ...APLI, retiroCarneOrigen: 'VETERINARIO' }, HOY), 'INVALID_RETIRO_ORIGEN');
    const v = validateCrearAplicacionBody({ ...APLI, retiroLecheHoras: 0, retiroLecheOrigen: 'MANUAL' }, HOY);
    assert.equal(v.retiroLecheHoras, 0);
    assert.equal(v.retiroCarneDias, null);
  });
});

describe('cierres y anulaciones', () => {
  test('cierre de diagnóstico: resultado del catálogo y fecha no futura', () => {
    const v = validateCerrarDiagnosticoBody({ clientOperationId: OP, resultado: 'RESUELTO', fecha: '2026-12-09' }, HOY);
    assert.equal(v.observaciones, null);
    falla(() => validateCerrarDiagnosticoBody({ clientOperationId: OP, resultado: 'FINALIZADO', fecha: '2026-12-09' }, HOY), 'INVALID_RESULTADO');
    falla(() => validateCerrarDiagnosticoBody({ clientOperationId: OP, resultado: 'RESUELTO', fecha: '2026-12-10' }, HOY), 'INVALID_FECHA');
  });
  test('tratamiento SUSPENDIDO exige observaciones', () => {
    falla(() => validateCerrarTratamientoBody({ clientOperationId: OP, resultado: 'SUSPENDIDO', fecha: '2026-12-09' }, HOY), 'OBSERVACIONES_REQUERIDAS');
    assert.equal(validateCerrarTratamientoBody({ clientOperationId: OP, resultado: 'SUSPENDIDO', fecha: '2026-12-09', observaciones: 'Reacción' }, HOY).resultado, 'SUSPENDIDO');
    assert.equal(validateCerrarTratamientoBody({ clientOperationId: OP, resultado: 'FINALIZADO', fecha: '2026-12-09' }, HOY).resultado, 'FINALIZADO');
  });
  test('anular exige motivo y operationId válido', () => {
    falla(() => validateAnularSanidadBody({ clientOperationId: OP, motivo: '  ' }), 'INVALID_MOTIVO');
    falla(() => validateAnularSanidadBody({ clientOperationId: '00000000-0000-0000-0000-000000000000', motivo: 'x' }), 'INVALID_CLIENT_OPERATION_ID');
    falla(() => validateAnularSanidadBody({ clientOperationId: OP, motivo: 'x', anuladoPor: 'y' }), 'FORBIDDEN_FIELDS');
  });
});

describe('intent_hash', () => {
  test('v1 + sha256; la entidad forma parte de la intención; el operationId no', () => {
    const d = validateCrearDiagnosticoBody(DIAG, HOY);
    const { clientOperationId, ...rest } = d;
    assert.match(computeSanidadIntentHash('DIAGNOSTICO', rest), /^v1:[0-9a-f]{64}$/);
    assert.equal(computeSanidadIntentHash('DIAGNOSTICO', rest), computeSanidadIntentHash('DIAGNOSTICO', { ...rest }));
    assert.notEqual(buildSanidadIntentCanonical('DIAGNOSTICO', rest), buildSanidadIntentCanonical('TRATAMIENTO', rest));
    assert.ok(!buildSanidadIntentCanonical('DIAGNOSTICO', d).includes(clientOperationId));
    assert.notEqual(computeSanidadIntentHash('DIAGNOSTICO', rest), computeSanidadIntentHash('DIAGNOSTICO', { ...rest, diagnostico: 'Otra' }));
  });
});
