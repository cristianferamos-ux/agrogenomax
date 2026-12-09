// FASE 6A.2 -- reglas puras del motor sanitario compartido
// (shared/ganaderia/engine/sanidadRegistro.js; se prueba la copia derivada del
// servidor, idéntica por ganaderiaEngineParidad.test.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCIONES_SANIDAD as A,
  clasificarRetiro,
  estadoTratamiento,
  fechaMinimaHechoAnimal,
  finPrevistoTratamiento,
  reglaAnulacion,
  reglaAplicacionContraTratamiento,
  reglaCierre,
  reglaCierreAnimalContraSanidad,
  reglaEntradaProducto,
  reglaFechaContraAnimal,
  reglaProductoUsable,
  reglaRetiros,
  reglaSituacionAnimal,
  reglaTipoAplicacion,
  reglaTratamientoContraDiagnostico,
  snapshotProducto,
  tipoProductoCompatible,
} from '../engine/sanidadRegistro.js';

const code = (r) => r?.code ?? null;
const EN_HATO = { estado: 'ACTIVO', estadoOperativo: 'EN_HATO', cierreFecha: null };
const SALIDO = { estado: 'ACTIVO', estadoOperativo: 'SALIDO', cierreFecha: '2026-06-30' };
const MUERTO = { estado: 'ACTIVO', estadoOperativo: 'MUERTO', cierreFecha: '2026-06-30' };
const ANULADO = { estado: 'ANULADO', estadoOperativo: 'EN_HATO', cierreFecha: null };

describe('fechas contra el animal', () => {
  test('límite inferior = max(1990-01-01, nacimiento, ingreso)', () => {
    assert.equal(fechaMinimaHechoAnimal({}), '1990-01-01');
    assert.equal(fechaMinimaHechoAnimal({ fechaNacimiento: '2024-01-01' }), '2024-01-01');
    assert.equal(fechaMinimaHechoAnimal({ fechaNacimiento: '2024-01-01', fechaIngreso: '2025-03-01' }), '2025-03-01');
    assert.equal(fechaMinimaHechoAnimal({ fechaNacimiento: '2025-03-01', fechaIngreso: '2024-01-01' }), '2025-03-01');
  });
  test('anterior a nacimiento / ingreso / 1990 -> 400 INVALID_FECHA; el mismo día es válido', () => {
    const animal = { fechaNacimiento: '2024-01-01', fechaIngreso: '2025-03-01' };
    assert.equal(code(reglaFechaContraAnimal('2023-12-31', animal)), 'INVALID_FECHA');
    assert.equal(code(reglaFechaContraAnimal('2025-02-28', animal)), 'INVALID_FECHA');
    assert.equal(reglaFechaContraAnimal('2025-03-01', animal), null);
    assert.equal(code(reglaFechaContraAnimal('1989-12-31', {})), 'INVALID_FECHA');
    assert.equal(reglaFechaContraAnimal('1990-01-01', {}), null);
  });
});

describe('situación del animal (ACTIVO / SALIDO / MUERTO / ANULADO) x rol', () => {
  const todas = Object.values(A);
  test('ANULADO: ninguna escritura sanitaria, ni para owner', () => {
    for (const accion of todas) {
      assert.equal(code(reglaSituacionAnimal({ animal: ANULADO, rol: 'owner', accion, fecha: '2026-01-01' })), 'ANIMAL_ANULADO');
    }
  });
  test('EN_HATO: flujo normal para cualquier acción', () => {
    for (const accion of todas) assert.equal(reglaSituacionAnimal({ animal: EN_HATO, rol: 'operador', accion, fecha: '2026-01-01' }), null);
  });
  test('SALIDO/MUERTO: tratamiento nuevo nunca, ni para owner', () => {
    assert.equal(code(reglaSituacionAnimal({ animal: SALIDO, rol: 'owner', accion: A.REGISTRAR_TRATAMIENTO, fecha: '2026-06-01' })), 'ANIMAL_YA_SALIDO');
    assert.equal(code(reglaSituacionAnimal({ animal: MUERTO, rol: 'admin', accion: A.REGISTRAR_TRATAMIENTO, fecha: '2026-06-01' })), 'ANIMAL_YA_MUERTO');
  });
  test('SALIDO/MUERTO: owner/admin registran historia (diagnóstico/aplicación) hasta la fecha de cierre inclusive', () => {
    for (const animal of [SALIDO, MUERTO]) {
      for (const rol of ['owner', 'admin']) {
        for (const accion of [A.REGISTRAR_DIAGNOSTICO, A.REGISTRAR_APLICACION]) {
          assert.equal(reglaSituacionAnimal({ animal, rol, accion, fecha: '2026-06-30' }), null);
          assert.equal(code(reglaSituacionAnimal({ animal, rol, accion, fecha: '2026-07-01' })), 'FECHA_POSTERIOR_A_CIERRE_ANIMAL');
        }
      }
    }
  });
  test('SALIDO/MUERTO: operador (y cualquier rol desconocido) no crea registros nuevos', () => {
    for (const rol of ['operador', 'lector', undefined, 'OWNER']) {
      assert.equal(code(reglaSituacionAnimal({ animal: SALIDO, rol, accion: A.REGISTRAR_DIAGNOSTICO, fecha: '2026-06-01' })), 'ANIMAL_YA_SALIDO');
      assert.equal(code(reglaSituacionAnimal({ animal: MUERTO, rol, accion: A.REGISTRAR_APLICACION, fecha: '2026-06-01' })), 'ANIMAL_YA_MUERTO');
    }
  });
  test('SALIDO/MUERTO: cerrar un registro existente se admite (también operador) si fecha <= cierre del animal', () => {
    assert.equal(reglaSituacionAnimal({ animal: SALIDO, rol: 'operador', accion: A.CERRAR, fecha: '2026-06-30' }), null);
    assert.equal(code(reglaSituacionAnimal({ animal: MUERTO, rol: 'owner', accion: A.CERRAR, fecha: '2026-07-01' })), 'FECHA_POSTERIOR_A_CIERRE_ANIMAL');
  });
  test('SALIDO/MUERTO: anular se admite (corrección de historia; el rol lo exige la ruta)', () => {
    assert.equal(reglaSituacionAnimal({ animal: SALIDO, rol: 'admin', accion: A.ANULAR }), null);
  });
  test('sin animal -> 404', () => {
    assert.equal(code(reglaSituacionAnimal({ animal: null, rol: 'owner', accion: A.ANULAR })), 'ANIMAL_NOT_FOUND');
  });
  test('salida/muerte no antes del último hecho sanitario ACTIVO (el mismo día sí)', () => {
    assert.equal(code(reglaCierreAnimalContraSanidad('2026-05-01', '2026-05-02', 'fechaSalida')), 'INVALID_FECHA');
    assert.equal(reglaCierreAnimalContraSanidad('2026-05-02', '2026-05-02'), null);
    assert.equal(reglaCierreAnimalContraSanidad('2026-05-02', null), null);
  });
});

describe('producto: catálogo vs libre, snapshot', () => {
  const VACUNA = { productoId: '1', tipo: 'VACUNA', estado: 'ACTIVO', nombreComercial: 'Aftosa X', principioActivo: 'PA',
    concentracion: '2 ml', presentacion: 'Frasco', fabricante: 'Lab', enfermedadObjetivo: 'Fiebre aftosa', retiroLecheHoras: 0, retiroCarneDias: 21 };
  test('compatibilidad de tipo', () => {
    assert.equal(tipoProductoCompatible('VACUNA', 'VACUNACION'), true);
    assert.equal(tipoProductoCompatible('MEDICAMENTO', 'VACUNACION'), false);
    assert.equal(tipoProductoCompatible('VACUNA', 'MEDICAMENTO'), false);
    assert.equal(tipoProductoCompatible('OTRO', 'TRATAMIENTO'), true);
    assert.equal(tipoProductoCompatible('MEDICAMENTO', 'TRATAMIENTO'), true);
  });
  test('usable: invisible 404, archivado 409, tipo incompatible 409', () => {
    assert.equal(code(reglaProductoUsable(null, 'VACUNACION')), 'PRODUCTO_NOT_FOUND');
    assert.equal(code(reglaProductoUsable({ ...VACUNA, estado: 'ARCHIVADO' }, 'VACUNACION')), 'PRODUCTO_ARCHIVADO');
    assert.equal(code(reglaProductoUsable(VACUNA, 'MEDICAMENTO')), 'PRODUCTO_TIPO_INCOMPATIBLE');
    assert.equal(reglaProductoUsable(VACUNA, 'VACUNACION'), null);
  });
  test('entrada: con productoId no se envían campos de snapshot; sin productoId, productoNombre obligatorio', () => {
    assert.equal(code(reglaEntradaProducto({ productoId: '1', productoNombre: 'X' })), 'SNAPSHOT_DESDE_CATALOGO');
    assert.equal(reglaEntradaProducto({ productoId: '1', productoNombre: null }), null);
    assert.equal(code(reglaEntradaProducto({ productoId: null, productoNombre: null })), 'INVALID_PRODUCTO_NOMBRE');
    assert.equal(reglaEntradaProducto({ productoId: null, productoNombre: 'Libre' }), null);
  });
  test('snapshot del catálogo; enfermedad enviada prevalece; producto libre sin snapshot de retiro', () => {
    const s = snapshotProducto(VACUNA, { enfermedadObjetivo: null });
    assert.deepEqual(s, { productoNombre: 'Aftosa X', principioActivo: 'PA', concentracion: '2 ml', presentacion: 'Frasco', fabricante: 'Lab',
      enfermedadObjetivo: 'Fiebre aftosa', retiroLecheHorasProducto: 0, retiroCarneDiasProducto: 21 });
    assert.equal(snapshotProducto(VACUNA, { enfermedadObjetivo: 'Rabia' }).enfermedadObjetivo, 'Rabia');
    const libre = snapshotProducto(null, { productoNombre: 'Ivermectina', principioActivo: null });
    assert.equal(libre.productoNombre, 'Ivermectina');
    assert.equal(libre.retiroLecheHorasProducto, null);
    assert.equal(libre.retiroCarneDiasProducto, null);
  });
  test('VACUNACION: enfermedad objetivo obligatoria y sin tratamiento', () => {
    assert.equal(code(reglaTipoAplicacion({ tipo: 'VACUNACION', tratamientoId: '3' }, { enfermedadObjetivo: 'X' })), 'VACUNACION_SIN_TRATAMIENTO');
    assert.equal(code(reglaTipoAplicacion({ tipo: 'VACUNACION' }, { enfermedadObjetivo: null })), 'ENFERMEDAD_OBJETIVO_REQUERIDA');
    assert.equal(reglaTipoAplicacion({ tipo: 'MEDICAMENTO', tratamientoId: '3' }, { enfermedadObjetivo: null }), null);
  });
});

describe('retiros: NULL = DESCONOCIDO, 0 = sin retiro declarado, > 0 = registrado', () => {
  const SNAP = { retiroLecheHorasProducto: 72, retiroCarneDiasProducto: 0 };
  const SIN = { retiroLecheHorasProducto: null, retiroCarneDiasProducto: null };
  test('clasificación sin confundir NULL con 0', () => {
    assert.equal(clasificarRetiro(null), 'DESCONOCIDO');
    assert.equal(clasificarRetiro(undefined), 'DESCONOCIDO');
    assert.equal(clasificarRetiro(0), 'SIN_RETIRO_DECLARADO');
    assert.equal(clasificarRetiro(5), 'REGISTRADO');
  });
  test('valor y origen van juntos', () => {
    assert.equal(code(reglaRetiros({ retiroLecheHoras: 10, retiroLecheOrigen: null }, SIN)), 'INVALID_RETIRO_ORIGEN');
    assert.equal(code(reglaRetiros({ retiroLecheHoras: null, retiroLecheOrigen: 'MANUAL' }, SIN)), 'INVALID_RETIRO_ORIGEN');
    assert.equal(reglaRetiros({ retiroLecheHoras: null, retiroCarneDias: null }, SIN), null);
    assert.equal(reglaRetiros({ retiroLecheHoras: 0, retiroLecheOrigen: 'MANUAL' }, SIN), null);
  });
  test('origen PRODUCTO: exige catálogo y el valor del snapshot', () => {
    assert.equal(code(reglaRetiros({ retiroLecheHoras: 72, retiroLecheOrigen: 'PRODUCTO' }, SIN)), 'INVALID_RETIRO_ORIGEN');
    const base = { productoId: '1', retiroLecheHoras: 72, retiroLecheOrigen: 'PRODUCTO', retiroCarneDias: 0, retiroCarneOrigen: 'PRODUCTO' };
    assert.equal(reglaRetiros(base, SNAP), null);
    assert.equal(code(reglaRetiros({ ...base, retiroLecheHoras: 48 }, SNAP)), 'RETIRO_NO_COINCIDE_CON_PRODUCTO');
    // catálogo sin dato (NULL) no puede ser origen PRODUCTO de un valor
    assert.equal(code(reglaRetiros({ productoId: '1', retiroLecheHoras: 0, retiroLecheOrigen: 'PRODUCTO' }, SIN)), 'RETIRO_NO_COINCIDE_CON_PRODUCTO');
  });
  test('apartarse del catálogo exige motivo (incluido dejarlo DESCONOCIDO)', () => {
    const ajuste = { productoId: '1', retiroLecheHoras: 96, retiroLecheOrigen: 'PROFESIONAL', retiroCarneDias: 0, retiroCarneOrigen: 'PRODUCTO' };
    assert.equal(code(reglaRetiros(ajuste, SNAP)), 'RETIRO_AJUSTE_MOTIVO_REQUERIDO');
    assert.equal(reglaRetiros({ ...ajuste, retiroAjusteMotivo: 'Indicación veterinaria' }, SNAP), null);
    const desconocido = { productoId: '1', retiroLecheHoras: null, retiroCarneDias: 0, retiroCarneOrigen: 'PRODUCTO' };
    assert.equal(code(reglaRetiros(desconocido, SNAP)), 'RETIRO_AJUSTE_MOTIVO_REQUERIDO');
  });
  test('producto libre: cualquier valor manual sin motivo', () => {
    assert.equal(reglaRetiros({ retiroLecheHoras: 12, retiroLecheOrigen: 'MANUAL', retiroCarneDias: 3, retiroCarneOrigen: 'PROFESIONAL' }, SIN), null);
  });
});

describe('vínculos y transiciones', () => {
  const DIAG = { diagnosticoId: '1', estadoRegistro: 'ACTIVO', fechaDiagnostico: '2026-03-10', cierre: null };
  const TRAT = { tratamientoId: '2', estadoRegistro: 'ACTIVO', fechaInicio: '2026-03-10', cierre: null };
  test('tratamiento <-> diagnóstico', () => {
    assert.equal(code(reglaTratamientoContraDiagnostico(null, '2026-03-10')), 'DIAGNOSTICO_NOT_FOUND');
    assert.equal(code(reglaTratamientoContraDiagnostico({ ...DIAG, estadoRegistro: 'ANULADO' }, '2026-03-10')), 'DIAGNOSTICO_ANULADO');
    assert.equal(code(reglaTratamientoContraDiagnostico(DIAG, '2026-03-09')), 'FECHA_ANTERIOR_A_DIAGNOSTICO');
    assert.equal(reglaTratamientoContraDiagnostico(DIAG, '2026-03-10'), null);
    const cerrado = { ...DIAG, cierre: { resultado: 'RESUELTO', fecha: '2026-03-20' } };
    assert.equal(reglaTratamientoContraDiagnostico(cerrado, '2026-03-20'), null);
    assert.equal(code(reglaTratamientoContraDiagnostico(cerrado, '2026-03-21')), 'DIAGNOSTICO_CERRADO');
  });
  test('cierre del diagnóstico: RESUELTO/DESCARTADO/OTRO acotan el inicio; CRONICO no', () => {
    for (const resultado of ['RESUELTO', 'DESCARTADO', 'OTRO']) {
      const d = { ...DIAG, cierre: { resultado, fecha: '2026-03-20' } };
      assert.equal(code(reglaTratamientoContraDiagnostico(d, '2026-03-21')), 'DIAGNOSTICO_CERRADO', resultado);
      assert.equal(reglaTratamientoContraDiagnostico(d, '2026-03-20'), null, resultado);
      assert.equal(reglaTratamientoContraDiagnostico(d, '2026-03-15'), null, resultado);
    }
    const cronico = { ...DIAG, cierre: { resultado: 'CRONICO', fecha: '2026-03-20' } };
    assert.equal(reglaTratamientoContraDiagnostico(cronico, '2027-01-01'), null);
    assert.equal(code(reglaTratamientoContraDiagnostico(cronico, '2026-03-09')), 'FECHA_ANTERIOR_A_DIAGNOSTICO');
    assert.equal(code(reglaTratamientoContraDiagnostico({ ...cronico, estadoRegistro: 'ANULADO' }, '2026-04-01')), 'DIAGNOSTICO_ANULADO');
  });
  test('aplicación <-> tratamiento: inicio <= fecha <= cierre', () => {
    assert.equal(code(reglaAplicacionContraTratamiento(null, '2026-03-10')), 'TRATAMIENTO_NOT_FOUND');
    assert.equal(code(reglaAplicacionContraTratamiento({ ...TRAT, estadoRegistro: 'ANULADO' }, '2026-03-10')), 'TRATAMIENTO_ANULADO');
    assert.equal(code(reglaAplicacionContraTratamiento(TRAT, '2026-03-09')), 'FECHA_ANTERIOR_A_TRATAMIENTO');
    const cerrado = { ...TRAT, cierre: { resultado: 'FINALIZADO', fecha: '2026-03-15' } };
    assert.equal(reglaAplicacionContraTratamiento(cerrado, '2026-03-15'), null);
    assert.equal(code(reglaAplicacionContraTratamiento(cerrado, '2026-03-16')), 'FECHA_POSTERIOR_A_CIERRE_TRATAMIENTO');
  });
  test('cierre único: anulado, ya cerrado, fecha < inicio, fecha < última aplicación activa', () => {
    assert.equal(code(reglaCierre('DIAGNOSTICO', null, { fecha: '2026-03-10' })), 'DIAGNOSTICO_NOT_FOUND');
    assert.equal(code(reglaCierre('DIAGNOSTICO', { ...DIAG, estadoRegistro: 'ANULADO' }, { fecha: '2026-03-10' })), 'DIAGNOSTICO_ANULADO');
    assert.equal(code(reglaCierre('DIAGNOSTICO', { ...DIAG, cierre: { fecha: '2026-03-11' } }, { fecha: '2026-03-12' })), 'DIAGNOSTICO_YA_CERRADO');
    assert.equal(code(reglaCierre('TRATAMIENTO', TRAT, { fecha: '2026-03-09' })), 'FECHA_CIERRE_ANTERIOR_AL_INICIO');
    assert.equal(code(reglaCierre('TRATAMIENTO', TRAT, { fecha: '2026-03-11', ultimaAplicacionActiva: '2026-03-12' })), 'FECHA_CIERRE_ANTERIOR_A_APLICACION');
    assert.equal(reglaCierre('TRATAMIENTO', TRAT, { fecha: '2026-03-12', ultimaAplicacionActiva: '2026-03-12' }), null);
  });
  test('anulación terminal con dependientes activos bloqueantes', () => {
    assert.equal(code(reglaAnulacion('DIAGNOSTICO', { ...DIAG, estadoRegistro: 'ANULADO' })), 'DIAGNOSTICO_YA_ANULADO');
    assert.equal(code(reglaAnulacion('APLICACION', { estadoRegistro: 'ANULADO' })), 'APLICACION_YA_ANULADA');
    assert.equal(code(reglaAnulacion('DIAGNOSTICO', DIAG, { dependientesActivos: 1 })), 'DIAGNOSTICO_CON_TRATAMIENTOS_ACTIVOS');
    assert.equal(code(reglaAnulacion('TRATAMIENTO', TRAT, { dependientesActivos: 2 })), 'TRATAMIENTO_CON_APLICACIONES_ACTIVAS');
    assert.equal(reglaAnulacion('TRATAMIENTO', { ...TRAT, cierre: { fecha: '2026-03-12' } }), null);
  });
  test('estado y fin previsto derivados del tratamiento', () => {
    assert.equal(estadoTratamiento(TRAT), 'EN_CURSO');
    assert.equal(estadoTratamiento({ ...TRAT, cierre: { resultado: 'FINALIZADO' } }), 'FINALIZADO');
    assert.equal(estadoTratamiento({ ...TRAT, cierre: { resultado: 'SUSPENDIDO' } }), 'SUSPENDIDO');
    assert.equal(estadoTratamiento({ ...TRAT, estadoRegistro: 'ANULADO', cierre: { resultado: 'FINALIZADO' } }), 'ANULADO');
    assert.equal(finPrevistoTratamiento({ fechaInicio: '2026-03-10', duracionDias: 5 }), '2026-03-14');
    assert.equal(finPrevistoTratamiento({ fechaInicio: '2026-03-10', duracionDias: 1 }), '2026-03-10');
    assert.equal(finPrevistoTratamiento({ fechaInicio: '2026-03-10', duracionDias: null }), null);
  });
});

test('el motor no usa lenguaje de aptitud de consumo', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../../../../shared/ganaderia/engine/sanidadRegistro.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /apto para consumo|carne apta|leche apta/i);
});
