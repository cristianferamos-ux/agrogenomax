// FASE 6B: UI online de Sanidad en la ficha del animal. Modelo puro +
// contrato contra los validadores REALES del backend 6A.2 + invariantes por
// fuente (no hay jsdom en el repo), como el resto de pruebas de Ganadería.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCIONES_SANIDAD_UI,
  MENSAJES_ERROR_SANIDAD,
  MENSAJE_INCIERTO_SANIDAD,
  MENSAJE_SANIDAD_ANIMAL_ANULADO,
  MENSAJE_SANIDAD_LECTOR,
  MENSAJE_SANIDAD_OFFLINE,
  MODOS_PRODUCTO,
  MODOS_RETIRO,
  TEXTO_RETIRO_DESCONOCIDO,
  TEXTO_SIN_RETIRO_DECLARADO,
  accionesRegistro,
  accionesSanidad,
  aplicarProductoAlForm,
  buildAnularSanidadBody,
  buildAplicacionBody,
  buildCierreSanidadBody,
  buildDiagnosticoBody,
  buildTratamientoBody,
  cambiarRetiro,
  cambiarTipoAplicacion,
  conOperacion,
  crearOperacionesSanidad,
  describirRetiro,
  estadoAplicacion,
  estadoCargaSanidad,
  estadoDiagnostico,
  estadoTratamientoVisible,
  filasAplicacion,
  filasCierre,
  filasTratamiento,
  finPrevistoForm,
  firmaSanidad,
  formInicialAplicacion,
  formInicialCierre,
  formInicialDiagnostico,
  formInicialTratamiento,
  limitesFechaHecho,
  modoDesdeRetiro,
  parsearDosis,
  productosUsables,
  resultadoSanidad,
  origenesRetiroDisponibles,
  retiroAjustado,
  retiroFijadoAlProducto,
  sanidadVacia,
  textoRetiro,
  validarAplicacion,
  validarCierreSanidad,
  validarDiagnostico,
  validarMotivoAnulacion,
  validarTratamiento,
  valorRetiro,
} from '../sanidadModel.js';
import { MENSAJE_SIN_CONEXION, MENSAJE_SIN_PERMISOS } from '../../api/errorModel.js';
import { capacidadesDe } from '../../auth/ganaderiaPermisos.js';
import {
  validateAnularSanidadBody,
  validateCerrarDiagnosticoBody,
  validateCerrarTratamientoBody,
  validateCrearAplicacionBody,
  validateCrearDiagnosticoBody,
  validateCrearTratamientoBody,
} from '../../../../../server/services/ganaderia/sanidadValidation.js';
import { reglaRetiros, snapshotProducto } from '../../../../../shared/ganaderia/engine/sanidadRegistro.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SANIDAD_DIR = path.resolve(__dirname, '..');
const GANADERIA_DIR = path.resolve(SANIDAD_DIR, '..');
// Orden: JSX {/* */}, comentarios de línea completa y luego bloques (un "/api/x/*" en un comentario de línea no abre un bloque).
const strip = (s) => s.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
const leer = (...p) => strip(fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n'));
const panel = leer(SANIDAD_DIR, 'HatoSanidadPanel.jsx');
const formularios = leer(SANIDAD_DIR, 'SanidadFormularios.jsx');
const campos = leer(SANIDAD_DIR, 'SanidadCampos.jsx');
const api = leer(SANIDAD_DIR, 'sanidadApi.js');
const modelo = leer(SANIDAD_DIR, 'sanidadModel.js');
const detalle = leer(GANADERIA_DIR, 'hato', 'HatoDetallePage.jsx');

const HOY = '2026-12-09';
const CTX = { hoy: HOY, horaAhora: '23:59' };
const ROLES = ['owner', 'admin', 'operador', 'lector'];

const animal = (over = {}) => ({
  animalId: '10',
  estado: 'ACTIVO',
  estadoOperativo: 'EN_HATO',
  fechaNacimiento: '2024-01-10',
  fechaIngreso: null,
  cierre: null,
  ...over,
});
const salido = animal({ estadoOperativo: 'SALIDO', cierre: { fecha: '2026-11-30', causa: 'VENTA' } });
const muerto = animal({ estadoOperativo: 'MUERTO', cierre: { fecha: '2026-11-20', causa: 'ENFERMEDAD' } });
const anulado = animal({ estado: 'ANULADO' });

const VACUNA = {
  productoId: '7', tipo: 'VACUNA', nombreComercial: 'Aftosa Bivalente', principioActivo: 'Virus inactivado', concentracion: '2 mL',
  unidad: 'ML', unidadOtra: null, presentacion: 'Frasco 50 dosis', fabricante: 'Lab X', enfermedadObjetivo: 'Fiebre aftosa',
  retiroLecheHoras: 0, retiroCarneDias: 21, estado: 'ACTIVO', creadoEn: '2026-12-01T10:00:00.000Z', actualizadoEn: '2026-12-01T10:00:00.000Z',
};
const MEDICAMENTO = {
  productoId: '8', tipo: 'MEDICAMENTO', nombreComercial: 'Oxitetraciclina LA', principioActivo: 'Oxitetraciclina', concentracion: '200 mg/mL',
  unidad: 'ML', unidadOtra: null, presentacion: 'Frasco 100 mL', fabricante: 'Lab Y', enfermedadObjetivo: null,
  retiroLecheHoras: 96, retiroCarneDias: null, estado: 'ACTIVO', creadoEn: '2026-12-01T10:00:00.000Z', actualizadoEn: '2026-12-01T10:00:00.000Z',
};
const ARCHIVADO = { ...MEDICAMENTO, productoId: '9', nombreComercial: 'Viejo', estado: 'ARCHIVADO' };
const PRODUCTOS = [VACUNA, MEDICAMENTO, ARCHIVADO];

const DIAG = {
  diagnosticoId: '1', animalId: '10', fechaDiagnostico: '2026-12-01', diagnostico: 'Mastitis clínica', sintomas: 'Ubre inflamada',
  severidad: 'MODERADA', profesional: 'Dra. Gómez', profesionalRegistro: 'MV-123', responsable: 'Juan', observaciones: null,
  estadoRegistro: 'ACTIVO', cierre: null, anulacion: null, registradoEn: '2026-12-01T12:00:00.000Z',
};
const TRAT = {
  tratamientoId: '2', animalId: '10', diagnosticoId: '1', motivo: 'Mastitis', productoId: '8', productoNombre: 'Oxitetraciclina LA',
  principioActivo: 'Oxitetraciclina', concentracion: '200 mg/mL', dosis: 20, unidad: 'ML', unidadOtra: null, via: 'INTRAMUSCULAR', viaOtra: null,
  frecuenciaHoras: 24, duracionDias: 3, fechaInicio: '2026-12-02', profesional: null, profesionalRegistro: null, responsable: 'Juan',
  observaciones: null, estadoRegistro: 'ACTIVO', cierre: null, anulacion: null, registradoEn: '2026-12-02T12:00:00.000Z',
  estado: 'EN_CURSO', finPrevisto: '2026-12-04',
};
const APL = {
  aplicacionId: '3', animalId: '10', tipo: 'MEDICAMENTO', tratamientoId: '2', productoId: '8', productoNombre: 'Oxitetraciclina LA',
  dosis: 20, unidad: 'ML', via: 'INTRAMUSCULAR', fechaAplicacion: '2026-12-03', horaAplicacion: '07:30', proximaDosis: null,
  retiro: { leche: { horas: 96, estado: 'REGISTRADO', origen: 'PRODUCTO', horasProducto: 96 }, carne: { dias: null, estado: 'DESCONOCIDO', origen: null, diasProducto: null }, ajusteMotivo: null },
  responsable: 'Juan', observaciones: null, estadoRegistro: 'ACTIVO', anulacion: null, registradoEn: '2026-12-03T12:00:00.000Z',
};

// ---------------------------------------------------------------------------
// Retiros: semántica EXACTA del backend
// ---------------------------------------------------------------------------

test('retiro: NULL = "Retiro desconocido", 0 = "Sin retiro declarado", > 0 = duración (leche horas, carne días)', () => {
  assert.equal(textoRetiro(null, 'leche'), TEXTO_RETIRO_DESCONOCIDO);
  assert.equal(textoRetiro(undefined, 'carne'), 'Retiro desconocido');
  assert.equal(textoRetiro(0, 'leche'), 'Sin retiro declarado');
  assert.equal(textoRetiro(0, 'carne'), TEXTO_SIN_RETIRO_DECLARADO);
  assert.equal(textoRetiro(72, 'leche'), '72 horas');
  assert.equal(textoRetiro(1, 'leche'), '1 hora');
  assert.equal(textoRetiro(21, 'carne'), '21 días');
  assert.equal(textoRetiro(1, 'carne'), '1 día');
});

test('retiro: describirRetiro usa el payload del servidor, muestra origen y referencia del catálogo solo si hubo ajuste', () => {
  const leche = describirRetiro({ horas: 96, estado: 'REGISTRADO', origen: 'PRODUCTO', horasProducto: 96 }, 'leche');
  assert.deepEqual(leche, { texto: '96 horas', origen: 'Producto (catálogo)', referenciaProducto: 'Catálogo: 96 horas', ajustado: false });
  const ajustada = describirRetiro({ dias: 30, estado: 'REGISTRADO', origen: 'PROFESIONAL', diasProducto: 21 }, 'carne');
  assert.equal(ajustada.texto, '30 días');
  assert.equal(ajustada.origen, 'Profesional');
  assert.equal(ajustada.ajustado, true);
  assert.equal(ajustada.referenciaProducto, 'Catálogo: 21 días');
  const desconocido = describirRetiro({ horas: null, estado: 'DESCONOCIDO', origen: null, horasProducto: 0 }, 'leche');
  assert.equal(desconocido.texto, 'Retiro desconocido');
  assert.equal(desconocido.origen, null);
  assert.equal(desconocido.ajustado, true, 'NULL frente a un 0 del catálogo es un ajuste (NULL nunca equivale a cero)');
  assert.equal(describirRetiro({ horas: 0, origen: 'MANUAL', horasProducto: null }, 'leche').origen, 'Manual');
});

test('retiro: modos de formulario -- DESCONOCIDO=null, CERO=0, VALOR=entero >= 1; nunca se confunden', () => {
  assert.equal(valorRetiro(MODOS_RETIRO.DESCONOCIDO, '5'), null);
  assert.equal(valorRetiro(MODOS_RETIRO.CERO, ''), 0);
  assert.equal(valorRetiro(MODOS_RETIRO.VALOR, '48'), 48);
  assert.ok(Number.isNaN(valorRetiro(MODOS_RETIRO.VALOR, '0')), '0 se declara con el modo CERO, no como duración');
  assert.ok(Number.isNaN(valorRetiro(MODOS_RETIRO.VALOR, '')));
  assert.ok(Number.isNaN(valorRetiro(MODOS_RETIRO.VALOR, '1.5')));
  assert.deepEqual(modoDesdeRetiro(null), { modo: 'DESCONOCIDO', valor: '' });
  assert.deepEqual(modoDesdeRetiro(0), { modo: 'CERO', valor: '' });
  assert.deepEqual(modoDesdeRetiro(12), { modo: 'VALOR', valor: '12' });
});

test('retiro: ningún texto de la UI certifica aptitud de consumo', () => {
  const prohibidos = /apto para consumo|leche apta|carne apta|libre de residuos|seguro para consumo/i;
  for (const [nombre, fuente] of [['modelo', modelo], ['panel', panel], ['formularios', formularios], ['campos', campos]]) {
    assert.doesNotMatch(fuente, prohibidos, nombre);
  }
});

// ---------------------------------------------------------------------------
// Roles x situación del animal
// ---------------------------------------------------------------------------

test('roles en animal ACTIVO EN_HATO: owner/admin todo; operador registra y cierra (no anula); lector solo lectura', () => {
  for (const rol of ROLES) {
    const a = accionesSanidad({ animal: animal(), rol, online: true });
    const operar = rol !== 'lector';
    assert.equal(a.registrarDiagnostico, operar, `${rol}.diag`);
    assert.equal(a.registrarTratamiento, operar, `${rol}.trat`);
    assert.equal(a.registrarAplicacion, operar, `${rol}.apl`);
    assert.equal(a.cerrar, operar, `${rol}.cerrar`);
    assert.equal(a.anular, rol === 'owner' || rol === 'admin', `${rol}.anular`);
    assert.equal(a.soloLectura, rol === 'lector', `${rol}.soloLectura`);
  }
  assert.ok(accionesSanidad({ animal: animal(), rol: 'lector', online: true }).avisos.includes(MENSAJE_SANIDAD_LECTOR));
  assert.equal(capacidadesDe('operador').registrarSanidad, true);
  assert.equal(capacidadesDe('operador').administrarSanidad, false);
});

test('SALIDO/MUERTO: owner/admin registran historia (diagnóstico/aplicación), nunca tratamiento nuevo; operador solo cierra', () => {
  for (const a of [salido, muerto]) {
    for (const rol of ['owner', 'admin']) {
      const r = accionesSanidad({ animal: a, rol, online: true });
      assert.equal(r.registrarDiagnostico, true, `${rol} ${a.estadoOperativo}`);
      assert.equal(r.registrarAplicacion, true);
      assert.equal(r.registrarTratamiento, false, 'nunca un tratamiento nuevo');
      assert.equal(r.cerrar, true);
      assert.equal(r.anular, true);
      assert.match(r.avisos.join(' '), /historia sanitaria/);
    }
    const op = accionesSanidad({ animal: a, rol: 'operador', online: true });
    assert.equal(op.registrarDiagnostico, false, 'operador: el backend rechazaría la historia');
    assert.equal(op.registrarAplicacion, false);
    assert.equal(op.registrarTratamiento, false);
    assert.equal(op.cerrar, true, 'cerrar un registro abierto sí está permitido');
    assert.equal(op.anular, false);
    const lector = accionesSanidad({ animal: a, rol: 'lector', online: true });
    assert.equal(lector.soloLectura, true);
  }
});

test('animal ANULADO: sanidad en solo lectura para todos los roles', () => {
  for (const rol of ROLES) {
    const r = accionesSanidad({ animal: anulado, rol, online: true });
    assert.equal(r.soloLectura, true, rol);
    assert.ok(r.avisos.includes(MENSAJE_SANIDAD_ANIMAL_ANULADO), rol);
  }
});

test('sin conexión: acciones visibles pero deshabilitadas con aviso (online-only, sin outbox)', () => {
  const r = accionesSanidad({ animal: animal(), rol: 'owner', online: false });
  assert.equal(r.habilitado, false);
  assert.equal(r.registrarDiagnostico, true);
  assert.ok(r.avisos.includes(MENSAJE_SANIDAD_OFFLINE));
});

test('límites de fecha: min = max(1990, nacimiento, ingreso); max = min(hoy, cierre del animal)', () => {
  assert.deepEqual(limitesFechaHecho(animal(), HOY), { min: '2024-01-10', max: HOY });
  assert.deepEqual(limitesFechaHecho(animal({ fechaIngreso: '2025-03-01' }), HOY), { min: '2025-03-01', max: HOY });
  assert.deepEqual(limitesFechaHecho(salido, HOY), { min: '2024-01-10', max: '2026-11-30' });
  assert.deepEqual(limitesFechaHecho(animal({ fechaNacimiento: null }), HOY).min, '1990-01-01');
});

test('acciones por registro: activo cerrable/anulable; anulado o cerrado no; dependientes activos bloquean la anulación', () => {
  const owner = accionesSanidad({ animal: animal(), rol: 'owner', online: true });
  const op = accionesSanidad({ animal: animal(), rol: 'operador', online: true });
  const listas = { tratamientos: [TRAT], aplicaciones: [APL] };
  const d = accionesRegistro('DIAGNOSTICO', DIAG, owner, listas);
  assert.equal(d.cerrar, true);
  assert.equal(d.anular, true);
  assert.match(d.bloqueoAnular, /tratamientos activos/);
  const t = accionesRegistro('TRATAMIENTO', TRAT, owner, listas);
  assert.match(t.bloqueoAnular, /aplicaciones activas/);
  assert.equal(accionesRegistro('TRATAMIENTO', TRAT, owner, { aplicaciones: [{ ...APL, estadoRegistro: 'ANULADO' }] }).bloqueoAnular, null);
  assert.equal(accionesRegistro('APLICACION', APL, owner).cerrar, false, 'una aplicación no se cierra');
  assert.equal(accionesRegistro('APLICACION', APL, op).anular, false, 'operador no anula');
  assert.deepEqual(accionesRegistro('DIAGNOSTICO', { ...DIAG, estadoRegistro: 'ANULADO' }, owner), { cerrar: false, anular: false, bloqueoAnular: null });
  assert.equal(accionesRegistro('DIAGNOSTICO', { ...DIAG, cierre: { resultado: 'RESUELTO', fecha: '2026-12-05' } }, owner).cerrar, false, 'cierre único');
});

// ---------------------------------------------------------------------------
// Presentación de estados (nunca se oculta un anulado)
// ---------------------------------------------------------------------------

test('estados visibles: diagnóstico ACTIVO/ANULADO/cierre; tratamiento EN_CURSO/FINALIZADO/SUSPENDIDO/ANULADO; aplicación ACTIVO/ANULADO', () => {
  assert.deepEqual(estadoDiagnostico(DIAG), { codigo: 'ACTIVO', etiqueta: 'Activo' });
  assert.deepEqual(estadoDiagnostico({ ...DIAG, estadoRegistro: 'ANULADO' }), { codigo: 'ANULADO', etiqueta: 'Anulado' });
  for (const [r, e] of [['RESUELTO', 'Resuelto'], ['CRONICO', 'Crónico'], ['DESCARTADO', 'Descartado'], ['OTRO', 'Otro']]) {
    assert.deepEqual(estadoDiagnostico({ ...DIAG, cierre: { resultado: r, fecha: '2026-12-05' } }), { codigo: r, etiqueta: `Cerrado: ${e}` });
  }
  for (const [estado, etiqueta] of [['EN_CURSO', 'En curso'], ['FINALIZADO', 'Finalizado'], ['SUSPENDIDO', 'Suspendido'], ['ANULADO', 'Anulado']]) {
    assert.deepEqual(estadoTratamientoVisible({ ...TRAT, estado }), { codigo: estado, etiqueta });
  }
  assert.deepEqual(estadoAplicacion(APL), { codigo: 'ACTIVO', etiqueta: 'Activo' });
  assert.deepEqual(estadoAplicacion({ ...APL, estadoRegistro: 'ANULADO' }), { codigo: 'ANULADO', etiqueta: 'Anulado' });
});

test('cierre visible: fecha, resultado y observaciones', () => {
  assert.deepEqual(filasCierre({ resultado: 'SUSPENDIDO', fecha: '2026-12-05', observaciones: 'Reacción adversa' }, 'TRATAMIENTO'), [
    ['Fecha de cierre', '05/12/2026'], ['Resultado', 'Suspendido'], ['Observaciones del cierre', 'Reacción adversa'],
  ]);
  assert.deepEqual(filasCierre({ resultado: 'CRONICO', fecha: '2026-12-05', observaciones: null }, 'DIAGNOSTICO'), [
    ['Fecha de cierre', '05/12/2026'], ['Resultado', 'Crónico'],
  ]);
  assert.deepEqual(filasCierre(null, 'DIAGNOSTICO'), []);
});

test('detalle: tratamiento muestra fin previsto DEL SERVIDOR y diagnóstico relacionado; aplicación su tratamiento', () => {
  const filas = Object.fromEntries(filasTratamiento(TRAT, { diagnosticos: [DIAG] }));
  assert.equal(filas['Fin previsto'], '04/12/2026');
  assert.equal(filas['Diagnóstico relacionado'], 'Mastitis clínica · 01/12/2026');
  assert.equal(filas['Origen del producto'], 'Catálogo sanitario');
  assert.equal(filas.Dosis, '20 mL');
  const filasA = Object.fromEntries(filasAplicacion(APL, { tratamientos: [TRAT] }));
  assert.match(filasA.Tratamiento, /^Mastitis · Oxitetraciclina LA/);
});

test('detalle: nunca expone actores ni ids técnicos de operación', () => {
  const textos = JSON.stringify([...filasTratamiento(TRAT), ...filasAplicacion(APL)]);
  assert.doesNotMatch(textos, /registrado_?por|anulado_?por|cierre_?por|clientOperationId|intent/i);
  for (const fuente of [panel, formularios]) {
    assert.doesNotMatch(fuente, /registradoPor|anuladoPor|cierrePor|registrado_por|anulado_por|cierre_por|intent_hash|intentHash|anulacion_client_operation_id|cierre_client_operation_id/);
    assert.doesNotMatch(fuente, /\{[^}]*clientOperationId[^}]*\}\s*<\//, 'no se pinta el clientOperationId');
  }
});

// ---------------------------------------------------------------------------
// Carga
// ---------------------------------------------------------------------------

test('carga: ok, vacío, 404, 403 y errores de red / 5xx traducidos', () => {
  const ok = estadoCargaSanidad({ ok: true, status: 200, data: { ok: true, animalId: '10', orden: 'ASCENDENTE', diagnosticos: [DIAG], tratamientos: [], aplicaciones: [] } });
  assert.equal(ok.status, 'ok');
  assert.equal(sanidadVacia(ok), false);
  const vacio = estadoCargaSanidad({ ok: true, status: 200, data: { diagnosticos: [], tratamientos: [], aplicaciones: [] } });
  assert.equal(sanidadVacia(vacio), true);
  assert.equal(estadoCargaSanidad({ ok: false, status: 404, data: { error: 'ANIMAL_NOT_FOUND' } }).status, 'not_found');
  assert.equal(estadoCargaSanidad({ ok: false, status: 403, data: { error: 'ROLE_FORBIDDEN' } }).mensaje, MENSAJE_SIN_PERMISOS);
  assert.equal(estadoCargaSanidad({ ok: false, status: 0, data: { error: 'NETWORK_ERROR' }, failure: 'NETWORK_ERROR' }).mensaje, MENSAJE_SIN_CONEXION);
  const s5 = estadoCargaSanidad({ ok: false, status: 500, data: { error: 'X', message: 'select * from agx' } });
  assert.equal(s5.status, 'error');
  assert.doesNotMatch(s5.mensaje, /select/);
});

// ---------------------------------------------------------------------------
// Diagnóstico: formulario + contrato backend
// ---------------------------------------------------------------------------

test('diagnóstico: validación local (fecha, diagnóstico y responsable obligatorios; límites)', () => {
  const limites = limitesFechaHecho(animal(), HOY);
  const vacio = validarDiagnostico(formInicialDiagnostico(HOY), limites);
  assert.equal(vacio.valido, false);
  assert.ok(vacio.errores.diagnostico && vacio.errores.responsable);
  const futuro = validarDiagnostico({ ...formInicialDiagnostico('2026-12-10'), diagnostico: 'X', responsable: 'Y' }, limites);
  assert.match(futuro.errores.fechaDiagnostico, /futura/);
  const antes = validarDiagnostico({ ...formInicialDiagnostico('2023-01-01'), diagnostico: 'X', responsable: 'Y' }, limites);
  assert.match(antes.errores.fechaDiagnostico, /anterior/);
  const cierreAnimal = validarDiagnostico({ ...formInicialDiagnostico('2026-12-05'), diagnostico: 'X', responsable: 'Y' }, limitesFechaHecho(salido, HOY));
  assert.match(cierreAnimal.errores.fechaDiagnostico, /cierre del animal/);
});

test('diagnóstico: el cuerpo armado por la UI lo acepta el validador REAL del backend (lista blanca)', () => {
  const form = {
    ...formInicialDiagnostico('2026-12-01'), diagnostico: '  Mastitis   clínica ', sintomas: 'Ubre\r\ninflamada', severidad: 'GRAVE',
    profesional: 'Dra. Gómez', profesionalRegistro: 'MV-1', responsable: 'Juan', observaciones: '',
  };
  assert.equal(validarDiagnostico(form, limitesFechaHecho(animal(), HOY)).valido, true);
  const body = conOperacion(buildDiagnosticoBody(form), 'a3c9a0d6-1b2c-4d5e-8f90-1234567890ab');
  assert.equal(body.diagnostico, 'Mastitis clínica');
  assert.equal(Object.hasOwn(body, 'observaciones'), false, 'vacío se omite');
  const v = validateCrearDiagnosticoBody(body, CTX);
  assert.equal(v.sintomas, 'Ubre\ninflamada');
  assert.equal(v.severidad, 'GRAVE');
});

test('identidadEsperada: se agrega solo con sesión real y nunca lleva organizacionId/rol del formulario', () => {
  const ident = { cuentaId: 'c-1', organizacionId: 'o-1' };
  const body = conOperacion({ x: 1 }, 'id', ident);
  assert.deepEqual(body.identidadEsperada, ident);
  assert.equal(Object.hasOwn(conOperacion({ x: 1 }, 'id', null), 'identidadEsperada'), false);
  assert.doesNotMatch(modelo, /organizacionId:\s*form|rol:\s*form/);
});

// ---------------------------------------------------------------------------
// Tratamiento
// ---------------------------------------------------------------------------

test('tratamiento CATÁLOGO: solo productos ACTIVOS compatibles; nunca envía campos snapshot; backend lo acepta', () => {
  assert.deepEqual(productosUsables(PRODUCTOS, 'MEDICAMENTO').map((p) => p.productoId), ['8']);
  assert.deepEqual(productosUsables(PRODUCTOS, 'VACUNACION').map((p) => p.productoId), ['7']);
  const form = {
    ...formInicialTratamiento('2026-12-02'), diagnosticoId: '1', motivo: 'Mastitis', productoModo: MODOS_PRODUCTO.CATALOGO, productoId: '8',
    productoNombre: 'ignorado', principioActivo: 'ignorado', dosis: '20', unidad: 'ML', via: 'INTRAMUSCULAR', frecuenciaHoras: '24', duracionDias: '3', responsable: 'Juan',
  };
  const v = validarTratamiento(form, { ...limitesFechaHecho(animal(), HOY), productos: PRODUCTOS, diagnosticos: [DIAG] });
  assert.equal(v.valido, true, JSON.stringify(v.errores));
  const body = buildTratamientoBody(form);
  for (const c of ['productoNombre', 'principioActivo', 'concentracion', 'presentacion', 'fabricante']) assert.equal(Object.hasOwn(body, c), false, c);
  assert.equal(body.productoId, '8');
  assert.equal(body.dosis, 20);
  const s = validateCrearTratamientoBody(conOperacion(body, 'a3c9a0d6-1b2c-4d5e-8f90-1234567890ab'), CTX);
  assert.equal(s.diagnosticoId, '1');
  assert.equal(s.frecuenciaHoras, 24);
});

test('tratamiento LIBRE: nombre obligatorio, principio activo y concentración opcionales; backend lo acepta', () => {
  const base = { ...formInicialTratamiento('2026-12-02'), motivo: 'Cojera', productoModo: MODOS_PRODUCTO.LIBRE, dosis: '2,5', unidad: 'OTRA', unidadOtra: 'sobre', via: 'ORAL', responsable: 'Ana' };
  assert.match(validarTratamiento(base, { ...limitesFechaHecho(animal(), HOY) }).errores.productoNombre, /nombre/);
  const form = { ...base, productoNombre: 'Producto casero', concentracion: '10%' };
  assert.equal(validarTratamiento(form, limitesFechaHecho(animal(), HOY)).valido, true);
  const body = buildTratamientoBody(form);
  assert.equal(body.dosis, 2.5);
  assert.equal(body.unidadOtra, 'sobre');
  assert.equal(Object.hasOwn(body, 'productoId'), false);
  const s = validateCrearTratamientoBody(conOperacion(body, 'a3c9a0d6-1b2c-4d5e-8f90-1234567890ab'), CTX);
  assert.equal(s.productoNombre, 'Producto casero');
});

test('tratamiento: producto archivado o de tipo incompatible se rechaza antes de enviar', () => {
  const base = { ...formInicialTratamiento('2026-12-02'), motivo: 'X', dosis: '1', unidad: 'ML', via: 'ORAL', responsable: 'Y' };
  assert.match(validarTratamiento({ ...base, productoId: '9' }, { ...limitesFechaHecho(animal(), HOY), productos: PRODUCTOS }).errores.productoId, /archivado/);
  assert.match(validarTratamiento({ ...base, productoId: '7' }, { ...limitesFechaHecho(animal(), HOY), productos: PRODUCTOS }).errores.productoId, /Medicamento u Otro/);
});

test('tratamiento: fechas incompatibles con el diagnóstico (motor compartido)', () => {
  const base = { ...formInicialTratamiento('2026-11-30'), diagnosticoId: '1', motivo: 'X', productoModo: 'LIBRE', productoNombre: 'P', dosis: '1', unidad: 'ML', via: 'ORAL', responsable: 'Y' };
  const ctx = { ...limitesFechaHecho(animal(), HOY), diagnosticos: [DIAG] };
  assert.equal(validarTratamiento(base, ctx).errores.fechaInicio, MENSAJES_ERROR_SANIDAD.FECHA_ANTERIOR_A_DIAGNOSTICO);
  const cerrado = { ...DIAG, cierre: { resultado: 'RESUELTO', fecha: '2026-12-03' } };
  assert.equal(validarTratamiento({ ...base, fechaInicio: '2026-12-05' }, { ...ctx, diagnosticos: [cerrado] }).errores.fechaInicio, MENSAJES_ERROR_SANIDAD.DIAGNOSTICO_CERRADO);
  const cronico = { ...DIAG, cierre: { resultado: 'CRONICO', fecha: '2026-12-03' } };
  assert.equal(validarTratamiento({ ...base, fechaInicio: '2026-12-05' }, { ...ctx, diagnosticos: [cronico] }).valido, true, 'CRONICO no acota');
  assert.equal(validarTratamiento({ ...base, fechaInicio: '2026-12-05' }, { ...ctx, diagnosticos: [{ ...DIAG, estadoRegistro: 'ANULADO' }] }).errores.diagnosticoId, MENSAJES_ERROR_SANIDAD.DIAGNOSTICO_ANULADO);
});

test('tratamiento: fin previsto derivado = inicio + duración - 1 (misma función que el servidor)', () => {
  assert.equal(finPrevistoForm({ fechaInicio: '2026-12-02', duracionDias: '3' }), '2026-12-04');
  assert.equal(finPrevistoForm({ fechaInicio: '2026-12-31', duracionDias: '1' }), '2026-12-31');
  assert.equal(finPrevistoForm({ fechaInicio: '2026-12-02', duracionDias: '' }), null);
  assert.equal(finPrevistoForm({ fechaInicio: '', duracionDias: '3' }), null);
});

test('dosis: coma o punto decimal, > 0 y máximo 4 decimales', () => {
  assert.equal(parsearDosis('2,5'), 2.5);
  assert.equal(parsearDosis('0.0001'), 0.0001);
  for (const malo of ['', '0', '-1', 'abc', '1.23456', '1,2,3']) assert.ok(Number.isNaN(parsearDosis(malo)), malo);
});

// ---------------------------------------------------------------------------
// Aplicación + retiros
// ---------------------------------------------------------------------------

const aplBase = (over = {}) => ({
  ...formInicialAplicacion('2026-12-03', 'VACUNACION'),
  dosis: '2', unidad: 'ML', via: 'SUBCUTANEA', responsable: 'Juan', ...over,
});

test('VACUNACION: enfermedad objetivo obligatoria y sin tratamiento; cambiar a VACUNACION limpia el tratamiento', () => {
  const ctx = { ...limitesFechaHecho(animal(), HOY), productos: PRODUCTOS, tratamientos: [TRAT] };
  const sinEnf = validarAplicacion(aplBase({ productoModo: 'LIBRE', productoNombre: 'Vacuna X' }), ctx);
  assert.match(sinEnf.errores.enfermedadObjetivo, /enfermedad objetivo/);
  const conTrat = validarAplicacion(aplBase({ productoModo: 'LIBRE', productoNombre: 'V', enfermedadObjetivo: 'Rabia', tratamientoId: '2' }), ctx);
  assert.match(conTrat.errores.tratamientoId, /vacunación/);
  const cambiado = cambiarTipoAplicacion({ ...aplBase({ tipo: 'MEDICAMENTO' }), tratamientoId: '2' }, 'VACUNACION', PRODUCTOS);
  assert.equal(cambiado.tratamientoId, '');
  const body = buildAplicacionBody({ ...aplBase({ productoModo: 'LIBRE', productoNombre: 'V', enfermedadObjetivo: 'Rabia' }), tratamientoId: '2' });
  assert.equal(Object.hasOwn(body, 'tratamientoId'), false, 'VACUNACION nunca envía tratamiento');
});

test('MEDICAMENTO: tratamiento opcional; fechas contra el tratamiento (motor compartido)', () => {
  const ctx = { ...limitesFechaHecho(animal(), HOY), productos: PRODUCTOS, tratamientos: [TRAT] };
  const base = aplBase({ tipo: 'MEDICAMENTO', productoModo: 'LIBRE', productoNombre: 'Antiparasitario' });
  assert.equal(validarAplicacion(base, ctx).valido, true, 'sin tratamiento es válido');
  assert.equal(validarAplicacion({ ...base, tratamientoId: '2', fechaAplicacion: '2026-12-01' }, ctx).errores.fechaAplicacion, MENSAJES_ERROR_SANIDAD.FECHA_ANTERIOR_A_TRATAMIENTO);
  const cerrado = { ...TRAT, cierre: { resultado: 'FINALIZADO', fecha: '2026-12-03' } };
  assert.equal(validarAplicacion({ ...base, tratamientoId: '2', fechaAplicacion: '2026-12-04' }, { ...ctx, tratamientos: [cerrado] }).errores.fechaAplicacion, MENSAJES_ERROR_SANIDAD.FECHA_POSTERIOR_A_CIERRE_TRATAMIENTO);
  assert.equal(validarAplicacion({ ...base, tratamientoId: '2' }, { ...ctx, tratamientos: [{ ...TRAT, estadoRegistro: 'ANULADO' }] }).errores.tratamientoId, MENSAJES_ERROR_SANIDAD.TRATAMIENTO_ANULADO);
});

test('aplicación CATÁLOGO: precarga retiros con origen PRODUCTO (NULL del catálogo = desconocido sin origen), enfermedad y unidad', () => {
  const form = aplicarProductoAlForm(aplBase({ unidad: '' }), VACUNA);
  assert.equal(form.productoId, '7');
  assert.equal(form.retiroLecheModo, 'CERO');
  assert.equal(form.retiroLecheOrigen, 'PRODUCTO');
  assert.equal(form.retiroCarneModo, 'VALOR');
  assert.equal(form.retiroCarneValor, '21');
  assert.equal(form.enfermedadObjetivo, 'Fiebre aftosa');
  assert.equal(form.unidad, 'ML');
  assert.equal(form.productoNombre, '', 'los datos de snapshot NO se copian al formulario');
  const med = aplicarProductoAlForm(aplBase({ tipo: 'MEDICAMENTO' }), MEDICAMENTO);
  assert.equal(med.retiroCarneModo, 'DESCONOCIDO');
  assert.equal(med.retiroCarneOrigen, '');
  assert.equal(retiroAjustado(form, VACUNA), false);
});

test('aplicación CATÁLOGO sin cambios en el retiro: backend + motor la aceptan; nunca envía snapshot ni retiro desconocido', () => {
  const form = aplicarProductoAlForm(aplBase({ tipo: 'MEDICAMENTO', productoModo: 'CATALOGO' }), MEDICAMENTO);
  const v = validarAplicacion(form, { ...limitesFechaHecho(animal(), HOY), productos: PRODUCTOS, tratamientos: [] });
  assert.equal(v.valido, true, JSON.stringify(v.errores));
  const body = buildAplicacionBody(form, PRODUCTOS);
  for (const c of ['productoNombre', 'principioActivo', 'concentracion', 'presentacion', 'fabricante']) assert.equal(Object.hasOwn(body, c), false, c);
  assert.equal(body.retiroLecheHoras, 96);
  assert.equal(body.retiroLecheOrigen, 'PRODUCTO');
  assert.equal(Object.hasOwn(body, 'retiroCarneDias'), false, 'NULL (desconocido) se omite: nunca 0');
  assert.equal(Object.hasOwn(body, 'retiroAjusteMotivo'), false);
  const s = validateCrearAplicacionBody(conOperacion(body, 'a3c9a0d6-1b2c-4d5e-8f90-1234567890ab'), CTX);
  assert.equal(reglaRetiros(s, snapshotProducto(MEDICAMENTO, s)), null);
});

// --- Origen del retiro (revisión 6B): el origen lo elige el usuario y nunca cambia solo.
const OP_ID = 'a3c9a0d6-1b2c-4d5e-8f90-1234567890ab';
const ctxApl = () => ({ ...limitesFechaHecho(animal(), HOY), productos: PRODUCTOS, tratamientos: [] });
const medCatalogo = () => aplicarProductoAlForm(aplBase({ tipo: 'MEDICAMENTO', productoModo: 'CATALOGO' }), MEDICAMENTO);
/** Cuerpo de la UI -> validador real del backend -> regla de retiros del motor compartido. */
function backendRetiros(form, producto) {
  const s = validateCrearAplicacionBody(conOperacion(buildAplicacionBody(form, PRODUCTOS), OP_ID), CTX);
  return reglaRetiros(s, snapshotProducto(producto, s));
}

test('retiro: producto + origen PRODUCTO + mismo valor => válido (UI y backend)', () => {
  const form = cambiarRetiro(medCatalogo(), 'Leche', 'Origen', 'PRODUCTO', MEDICAMENTO);
  assert.equal(form.retiroLecheOrigen, 'PRODUCTO');
  assert.equal(form.retiroLecheValor, '96');
  assert.equal(retiroFijadoAlProducto(form, MEDICAMENTO, 'Leche'), true);
  assert.equal(validarAplicacion(form, ctxApl()).valido, true);
  assert.equal(buildAplicacionBody(form, PRODUCTOS).retiroLecheHoras, 96);
  assert.equal(backendRetiros(form, MEDICAMENTO), null);
});

test('retiro: producto + origen PRODUCTO + valor distinto => no permitido (UI fija el valor; validación y backend lo rechazan)', () => {
  const form = medCatalogo();
  // La UI no deja editar: el cambio de valor/modo con origen PRODUCTO se ignora.
  assert.equal(cambiarRetiro(form, 'Leche', 'Valor', '120', MEDICAMENTO), form);
  assert.equal(cambiarRetiro(form, 'Leche', 'Modo', 'DESCONOCIDO', MEDICAMENTO), form);
  assert.equal(cambiarRetiro(form, 'Leche', 'Modo', 'CERO', MEDICAMENTO), form);
  // Estado forzado (p. ej. datos viejos): la validación y el backend lo rechazan.
  const distinto = { ...form, retiroLecheValor: '120' };
  assert.match(validarAplicacion(distinto, ctxApl()).errores.retiroLecheOrigen, /catálogo/);
  assert.equal(backendRetiros({ ...distinto, retiroAjusteMotivo: 'x' }, MEDICAMENTO).code, 'RETIRO_NO_COINCIDE_CON_PRODUCTO');
  // Volver a elegir PRODUCTO rellena de nuevo con el valor del catálogo.
  assert.equal(cambiarRetiro(distinto, 'Leche', 'Origen', 'PRODUCTO', MEDICAMENTO).retiroLecheValor, '96');
});

for (const origen of ['PROFESIONAL', 'MANUAL']) {
  test(`retiro: producto + origen ${origen} + valor distinto + motivo => válido; sin motivo => inválido`, () => {
    let form = cambiarRetiro(medCatalogo(), 'Leche', 'Origen', origen, MEDICAMENTO);
    assert.equal(form.retiroLecheOrigen, origen);
    assert.equal(retiroFijadoAlProducto(form, MEDICAMENTO, 'Leche'), false, 'valor editable');
    // Mismo valor que el catálogo con otro origen: no es ajuste, no exige motivo.
    assert.equal(retiroAjustado(form, MEDICAMENTO), false);
    assert.equal(validarAplicacion(form, ctxApl()).valido, true);
    assert.equal(backendRetiros(form, MEDICAMENTO), null);
    form = cambiarRetiro(form, 'Leche', 'Valor', '120', MEDICAMENTO);
    assert.equal(form.retiroLecheOrigen, origen, `${origen} nunca cambia solo`);
    assert.equal(form.retiroLecheValor, '120');
    assert.equal(retiroAjustado(form, MEDICAMENTO), true);
    // Sin motivo: inválido en la UI y en el backend.
    assert.match(validarAplicacion(form, ctxApl()).errores.retiroAjusteMotivo, /motivo del ajuste/);
    assert.equal(backendRetiros(form, MEDICAMENTO).code, 'RETIRO_AJUSTE_MOTIVO_REQUERIDO');
    // Con motivo: válido en la UI y en el backend.
    const conMotivo = { ...form, retiroAjusteMotivo: 'Indicación del veterinario' };
    assert.equal(validarAplicacion(conMotivo, ctxApl()).valido, true);
    const body = buildAplicacionBody(conMotivo, PRODUCTOS);
    assert.equal(body.retiroLecheHoras, 120);
    assert.equal(body.retiroLecheOrigen, origen);
    assert.equal(body.retiroAjusteMotivo, 'Indicación del veterinario');
    assert.equal(backendRetiros(conMotivo, MEDICAMENTO), null);
    // Pasar a 0 tampoco cambia el origen.
    assert.equal(cambiarRetiro(form, 'Leche', 'Modo', 'CERO', MEDICAMENTO).retiroLecheOrigen, origen);
  });
}

test('retiro: producto libre no ofrece origen PRODUCTO (solo Profesional / Manual o desconocido)', () => {
  const libre = aplBase({ tipo: 'MEDICAMENTO', productoModo: 'LIBRE', productoNombre: 'Libre' });
  assert.deepEqual(origenesRetiroDisponibles(libre, null, 'Leche'), ['PROFESIONAL', 'MANUAL']);
  // Aunque quede un productoId de un catálogo previo, en modo libre PRODUCTO no aplica.
  assert.deepEqual(origenesRetiroDisponibles({ ...libre, productoId: '8' }, MEDICAMENTO, 'Leche'), ['PROFESIONAL', 'MANUAL']);
  // Catálogo sin dato para ese retiro: tampoco.
  assert.deepEqual(origenesRetiroDisponibles(medCatalogo(), MEDICAMENTO, 'Carne'), ['PROFESIONAL', 'MANUAL']);
  assert.deepEqual(origenesRetiroDisponibles(medCatalogo(), MEDICAMENTO, 'Leche'), ['PRODUCTO', 'PROFESIONAL', 'MANUAL']);
  let form = cambiarRetiro(libre, 'Leche', 'Modo', 'VALOR', null);
  form = cambiarRetiro(form, 'Leche', 'Valor', '48', null);
  assert.equal(cambiarRetiro(form, 'Leche', 'Origen', 'PRODUCTO', null).retiroLecheOrigen, '', 'PRODUCTO no seleccionable');
  assert.match(validarAplicacion({ ...form, retiroLecheOrigen: 'PRODUCTO' }, limitesFechaHecho(animal(), HOY)).errores.retiroLecheOrigen, /catálogo/);
  // Sin origen elegido no se asigna ninguno automáticamente: hay que elegirlo.
  assert.equal(form.retiroLecheOrigen, '');
  assert.match(validarAplicacion(form, limitesFechaHecho(animal(), HOY)).errores.retiroLecheOrigen, /origen/);
  form = cambiarRetiro(form, 'Leche', 'Origen', 'MANUAL', null);
  assert.equal(validarAplicacion(form, limitesFechaHecho(animal(), HOY)).valido, true);
  assert.equal(backendRetiros(form, null), null);
});

test('retiro: NULL (desconocido) mantiene origen null y se omite; 0 no se confunde con NULL', () => {
  // NULL: sin valor y sin origen; el cuerpo no lleva ni valor ni origen.
  let form = cambiarRetiro(medCatalogo(), 'Leche', 'Origen', 'MANUAL', MEDICAMENTO);
  const desconocido = cambiarRetiro(form, 'Leche', 'Modo', 'DESCONOCIDO', MEDICAMENTO);
  assert.equal(desconocido.retiroLecheOrigen, '');
  assert.equal(desconocido.retiroLecheValor, '');
  const bodyNull = buildAplicacionBody({ ...desconocido, retiroAjusteMotivo: 'Sin dato del veterinario' }, PRODUCTOS);
  assert.equal(Object.hasOwn(bodyNull, 'retiroLecheHoras'), false);
  assert.equal(Object.hasOwn(bodyNull, 'retiroLecheOrigen'), false);
  // Desconocido frente a un retiro del catálogo también es un ajuste (igual que el backend).
  assert.equal(retiroAjustado(desconocido, MEDICAMENTO), true);
  assert.equal(backendRetiros(desconocido, MEDICAMENTO).code, 'RETIRO_AJUSTE_MOTIVO_REQUERIDO');
  assert.equal(backendRetiros({ ...desconocido, retiroAjusteMotivo: 'Sin dato del veterinario' }, MEDICAMENTO), null);
  // 0: se envía 0 con su origen, nunca se omite como NULL.
  form = cambiarRetiro(aplBase({ tipo: 'MEDICAMENTO', productoModo: 'LIBRE', productoNombre: 'Libre' }), 'Leche', 'Modo', 'CERO', null);
  assert.equal(form.retiroLecheOrigen, '', 'sin origen automático');
  form = cambiarRetiro(form, 'Leche', 'Origen', 'PROFESIONAL', null);
  const body = buildAplicacionBody(form);
  assert.equal(body.retiroLecheHoras, 0);
  assert.equal(body.retiroLecheOrigen, 'PROFESIONAL');
  assert.equal(Object.hasOwn(body, 'retiroCarneDias'), false);
  assert.equal(Object.hasOwn(body, 'retiroCarneOrigen'), false);
  const s = validateCrearAplicacionBody(conOperacion(body, OP_ID), CTX);
  assert.equal(s.retiroLecheHoras, 0);
  assert.equal(s.retiroCarneDias ?? null, null);
  assert.equal(reglaRetiros(s, snapshotProducto(null, s)), null);
  // Producto con retiro 0 en el catálogo: origen PRODUCTO con 0 es válido; desconocido es un ajuste.
  const vacuna = aplicarProductoAlForm(aplBase({ productoModo: 'CATALOGO' }), VACUNA);
  assert.equal(vacuna.retiroLecheModo, 'CERO');
  assert.equal(vacuna.retiroLecheOrigen, 'PRODUCTO');
  assert.equal(backendRetiros(vacuna, VACUNA), null);
});

test('UI de retiro: origen PRODUCTO bloquea modo y valor; opciones de origen filtradas por disponibilidad', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'SanidadCampos.jsx'), 'utf8');
  assert.match(src, /origenesRetiroDisponibles\(form, producto, clave\)/);
  assert.match(src, /retiroFijadoAlProducto\(form, producto, clave\)/);
  assert.equal((src.match(/disabled=\{disabled \|\| fijado\}/g) ?? []).length, 2, 'modo y valor bloqueados con PRODUCTO');
  const modelo = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sanidadModel.js'), 'utf8');
  assert.doesNotMatch(modelo, /Origen`\] = 'MANUAL'/, 'nunca se fuerza MANUAL automáticamente');
});

test('aplicación: próxima dosis posterior a la fecha; hora HH:MM', () => {
  const ctx = limitesFechaHecho(animal(), HOY);
  const base = aplBase({ tipo: 'MEDICAMENTO', productoModo: 'LIBRE', productoNombre: 'P' });
  assert.match(validarAplicacion({ ...base, proximaDosis: '2026-12-03' }, ctx).errores.proximaDosis, /posterior/);
  assert.equal(validarAplicacion({ ...base, proximaDosis: '2027-06-03', horaAplicacion: '07:30' }, ctx).valido, true);
  assert.match(validarAplicacion({ ...base, horaAplicacion: '7:3' }, ctx).errores.horaAplicacion, /HH:MM/);
});

// ---------------------------------------------------------------------------
// Cierre y anulación
// ---------------------------------------------------------------------------

test('cierre de diagnóstico: RESUELTO/CRONICO/DESCARTADO/OTRO; fecha >= diagnóstico; backend acepta el cuerpo', () => {
  for (const resultado of ['RESUELTO', 'CRONICO', 'DESCARTADO', 'OTRO']) {
    const form = { ...formInicialCierre('2026-12-05'), resultado };
    assert.equal(validarCierreSanidad('DIAGNOSTICO', form, DIAG, { max: HOY }).valido, true, resultado);
    const s = validateCerrarDiagnosticoBody(conOperacion(buildCierreSanidadBody(form), 'a3c9a0d6-1b2c-4d5e-8f90-1234567890ab'), CTX);
    assert.equal(s.resultado, resultado);
  }
  assert.equal(validarCierreSanidad('DIAGNOSTICO', { resultado: 'FINALIZADO', fecha: '2026-12-05' }, DIAG, { max: HOY }).errores.resultado, 'Selecciona el resultado.');
  assert.equal(validarCierreSanidad('DIAGNOSTICO', { resultado: 'RESUELTO', fecha: '2026-11-30' }, DIAG, { max: HOY }).errores.fecha, MENSAJES_ERROR_SANIDAD.FECHA_CIERRE_ANTERIOR_AL_INICIO);
});

test('cierre de tratamiento: FINALIZADO / SUSPENDIDO (exige observaciones); no antes de la última aplicación activa', () => {
  const sinObs = validarCierreSanidad('TRATAMIENTO', { resultado: 'SUSPENDIDO', fecha: '2026-12-05', observaciones: ' ' }, TRAT, { max: HOY, aplicaciones: [APL] });
  assert.match(sinObs.errores.observaciones, /exige observaciones/);
  assert.throws(() => validateCerrarTratamientoBody({ resultado: 'SUSPENDIDO', fecha: '2026-12-05', clientOperationId: 'a3c9a0d6-1b2c-4d5e-8f90-1234567890ab' }, CTX), (e) => e.code === 'OBSERVACIONES_REQUERIDAS');
  const ok = { resultado: 'SUSPENDIDO', fecha: '2026-12-05', observaciones: 'Reacción adversa' };
  assert.equal(validarCierreSanidad('TRATAMIENTO', ok, TRAT, { max: HOY, aplicaciones: [APL] }).valido, true);
  validateCerrarTratamientoBody(conOperacion(buildCierreSanidadBody(ok), 'a3c9a0d6-1b2c-4d5e-8f90-1234567890ab'), CTX);
  const antesApl = validarCierreSanidad('TRATAMIENTO', { resultado: 'FINALIZADO', fecha: '2026-12-02' }, TRAT, { max: HOY, aplicaciones: [APL] });
  assert.equal(antesApl.errores.fecha, MENSAJES_ERROR_SANIDAD.FECHA_CIERRE_ANTERIOR_A_APLICACION);
  assert.equal(validarCierreSanidad('TRATAMIENTO', { resultado: 'FINALIZADO', fecha: '2026-12-10' }, TRAT, { max: HOY }).errores.fecha.includes('futura'), true);
});

test('anulación: motivo obligatorio + confirmación explícita; backend acepta { motivo, clientOperationId }', () => {
  assert.match(validarMotivoAnulacion('  ', true), /motivo/);
  assert.match(validarMotivoAnulacion('Duplicado', false), /Confirma/);
  assert.equal(validarMotivoAnulacion('Duplicado', true), null);
  const s = validateAnularSanidadBody(conOperacion(buildAnularSanidadBody(' Registro duplicado '), 'a3c9a0d6-1b2c-4d5e-8f90-1234567890ab'));
  assert.equal(s.motivo, 'Registro duplicado');
});

// ---------------------------------------------------------------------------
// Idempotencia + resultados / errores 400-403-404-409
// ---------------------------------------------------------------------------

test('clientOperationId: misma intención -> mismo id; datos distintos -> nuevo; por (acción, registro); se descarta solo en definitivo', () => {
  let n = 0;
  const ops = crearOperacionesSanidad(() => `id-${++n}`);
  const firma = firmaSanidad('diagnostico', null, { a: 1 });
  const id1 = ops.idPara('diagnostico', null, firma);
  assert.equal(ops.idPara('diagnostico', null, firma), id1, 'doble clic / reintento');
  ops.resolver('diagnostico', null, { descartarOperacion: false });
  assert.equal(ops.idPara('diagnostico', null, firma), id1, 'incierto conserva');
  assert.notEqual(ops.idPara('diagnostico', null, firmaSanidad('diagnostico', null, { a: 2 })), id1, 'datos distintos');
  assert.notEqual(ops.idPara('anularDiagnostico', '1', firma), ops.idPara('anularDiagnostico', '2', firma), 'por registro');
  const id = ops.idPara('anularDiagnostico', '1', firma);
  ops.resolver('anularDiagnostico', '1', { descartarOperacion: true });
  assert.notEqual(ops.idPara('anularDiagnostico', '1', firma), id);
  assert.equal(crearOperacionesSanidad(() => null).idPara('x', null, 'f'), null, 'sin crypto.randomUUID no se envía');
});

test('resultado: 201, 200 yaExistia, red/5xx (incierto conserva id), sesión, CSRF', () => {
  for (const accion of Object.keys(ACCIONES_SANIDAD_UI)) {
    const clave = ACCIONES_SANIDAD_UI[accion].clave;
    const ok = resultadoSanidad(accion, { ok: true, status: 201, data: { ok: true, [clave]: {}, yaExistia: false } });
    assert.equal(ok.exito, true, accion);
    assert.equal(ok.descartarOperacion, true);
  }
  assert.match(resultadoSanidad('diagnostico', { ok: true, status: 200, data: { diagnostico: {}, yaExistia: true } }).mensaje, /no se duplicó/);
  const red = resultadoSanidad('aplicacion', { ok: false, status: 0, data: { error: 'NETWORK_ERROR' }, failure: 'NETWORK_ERROR' });
  assert.equal(red.tipo, 'INCIERTO');
  assert.equal(red.descartarOperacion, false);
  assert.equal(red.mensaje, MENSAJE_INCIERTO_SANIDAD);
  assert.match(resultadoSanidad('aplicacion', { ok: false, status: 500, data: { error: 'X' }, correlationId: '12345678-1234-4234-8234-123456789abc' }).mensaje, /12345678/);
  assert.equal(resultadoSanidad('aplicacion', { ok: false, status: 0, data: { error: 'CSRF_UNAVAILABLE' }, failure: 'REQUEST_NOT_SENT' }).tipo, 'NO_ENVIADO');
  assert.equal(resultadoSanidad('aplicacion', { ok: false, status: 401, data: { error: 'SESSION_REQUIRED' }, failure: 'SESSION_EXPIRED' }).tipo, 'SESION');
  assert.equal(resultadoSanidad('aplicacion', { ok: false, status: 403, data: { error: 'CSRF_INVALID' }, failure: 'CSRF_REJECTED' }).tipo, 'CSRF');
});

test('errores 400/403/404/409: mensajes de dominio (nunca el message crudo), campo marcado y recarga', () => {
  const r = (accion, status, error) => resultadoSanidad(accion, { ok: false, status, data: { error, message: 'detalle técnico SQL' } });
  const v400 = r('aplicacion', 400, 'RETIRO_AJUSTE_MOTIVO_REQUERIDO');
  assert.equal(v400.campo, 'retiroAjusteMotivo');
  assert.doesNotMatch(v400.mensaje, /SQL/);
  assert.equal(r('diagnostico', 400, 'INVALID_FECHA').campo, 'fechaDiagnostico');
  assert.equal(r('tratamiento', 409, 'FECHA_ANTERIOR_A_DIAGNOSTICO').campo, 'fechaInicio');
  assert.equal(r('cerrarTratamiento', 400, 'OBSERVACIONES_REQUERIDAS').campo, 'observaciones');
  const p403 = r('anularDiagnostico', 403, 'ROLE_FORBIDDEN');
  assert.equal(p403.tipo, 'PERMISOS');
  assert.equal(p403.mensaje, MENSAJE_SIN_PERMISOS);
  assert.equal(r('anularDiagnostico', 404, 'DIAGNOSTICO_NOT_FOUND').recargar, true);
  assert.equal(r('tratamiento', 404, 'PRODUCTO_NOT_FOUND').recargarProductos, true);
  for (const code of [
    'CLIENT_OPERATION_ID_REUSED', 'PRODUCTO_ARCHIVADO', 'PRODUCTO_TIPO_INCOMPATIBLE', 'DIAGNOSTICO_CERRADO', 'DIAGNOSTICO_ANULADO',
    'TRATAMIENTO_ANULADO', 'DIAGNOSTICO_CON_TRATAMIENTOS_ACTIVOS', 'TRATAMIENTO_CON_APLICACIONES_ACTIVAS', 'FECHA_POSTERIOR_A_CIERRE_ANIMAL',
    'FECHA_ANTERIOR_A_TRATAMIENTO', 'FECHA_POSTERIOR_A_CIERRE_TRATAMIENTO', 'FECHA_CIERRE_ANTERIOR_AL_INICIO', 'FECHA_CIERRE_ANTERIOR_A_APLICACION',
    'ANIMAL_YA_SALIDO', 'ANIMAL_YA_MUERTO', 'ANIMAL_ANULADO', 'DIAGNOSTICO_YA_CERRADO', 'TRATAMIENTO_YA_ANULADO', 'APLICACION_YA_ANULADA',
    'RETIRO_NO_COINCIDE_CON_PRODUCTO', 'IDENTIDAD_NO_COINCIDE',
  ]) {
    const res = r('aplicacion', 409, code);
    assert.equal(res.mensaje, MENSAJES_ERROR_SANIDAD[code], code);
    assert.ok(res.mensaje && !/SQL/.test(res.mensaje), code);
  }
  assert.equal(r('aplicacion', 409, 'ANIMAL_YA_MUERTO').recargar, true);
  assert.equal(r('aplicacion', 409, 'PRODUCTO_ARCHIVADO').recargarProductos, true);
  assert.equal(r('aplicacion', 409, 'PRODUCTO_ARCHIVADO').campo, 'productoId');
});

test('todos los códigos 4xx de dominio del backend tienen traducción', () => {
  const fuentes = [
    fs.readFileSync(path.resolve(GANADERIA_DIR, '../../../shared/ganaderia/engine/sanidadRegistro.js'), 'utf8'),
    fs.readFileSync(path.resolve(GANADERIA_DIR, '../../../server/services/ganaderia/sanidadValidation.js'), 'utf8'),
  ].join('\n');
  const codigos = new Set([...fuentes.matchAll(/'((?:INVALID|FECHA|ANIMAL|DIAGNOSTICO|TRATAMIENTO|APLICACION|PRODUCTO|RETIRO|VACUNACION|ENFERMEDAD|OBSERVACIONES|SNAPSHOT)_[A-Z_]+)'/g)].map((m) => m[1]));
  const ignorar = new Set(['SNAPSHOT_PREVALIDADO', 'INVALID_BODY', 'INVALID_SNAPSHOT', 'INVALID_ACTUALIZADO_EN_ESPERADO', 'INVALID_ESTADO', 'PRODUCTO_TIPO_INMUTABLE', 'INVALID_NOMBRE_COMERCIAL', 'PRODUCTO_DUPLICADO', 'PRODUCTO_MODIFICADO']);
  const faltan = [...codigos].filter((c) => !ignorar.has(c) && !c.endsWith('_') && !Object.hasOwn(MENSAJES_ERROR_SANIDAD, c));
  // Los códigos construidos dinámicamente (prefijo + sufijo) se cubren explícitamente:
  for (const c of ['DIAGNOSTICO_NOT_FOUND', 'TRATAMIENTO_NOT_FOUND', 'APLICACION_NOT_FOUND', 'DIAGNOSTICO_YA_CERRADO', 'TRATAMIENTO_YA_CERRADO',
    'DIAGNOSTICO_YA_ANULADO', 'TRATAMIENTO_YA_ANULADO', 'APLICACION_YA_ANULADA']) {
    assert.ok(Object.hasOwn(MENSAJES_ERROR_SANIDAD, c), c);
  }
  assert.deepEqual(faltan, []);
});

// ---------------------------------------------------------------------------
// Invariantes por fuente: API, panel y ficha
// ---------------------------------------------------------------------------

test('API: solo /api/ganaderia/* con el cliente autenticado (CSRF + credentials); nunca rutas legacy', () => {
  assert.match(api, /from '\.\.\/auth\/ganaderiaAuthedRequest\.js'/);
  assert.match(api, /\/animales\/\$\{encodeURIComponent\(animalId\)\}\/sanidad/);
  for (const ruta of ['/diagnosticos', '/tratamientos', '/aplicaciones', '/cerrar', '/anular', '/sanidad/productos']) assert.ok(api.includes(ruta), ruta);
  assert.doesNotMatch(api, /\/api\/(vacunaciones|tratamientos)\b|ganaderiaApi\.js|fetch\(/);
});

test('sin offline/sync: Sanidad no usa IndexedDB, outbox, service worker ni repositorio local', () => {
  const todo = [panel, formularios, campos, api, modelo].join('\n');
  assert.doesNotMatch(todo, /indexedDB|IndexedDB|outbox|encolar|serviceWorker|syncNow|repoOffline|localRepo/);
});

test('panel: un envío a la vez (guard + botón deshabilitado), estados loading/vacío/error/éxito y anulados visibles', () => {
  assert.match(panel, /if \(enviandoRef\.current\) return null;/);
  assert.match(formularios, /disabled=\{enviando \|\| deshabilitado\}/);
  assert.match(formularios, /aria-busy=\{enviando \? 'true' : undefined\}/);
  assert.match(panel, /TEXTO_CARGANDO_SANIDAD/);
  assert.match(panel, /TEXTO_SIN_DIAGNOSTICOS/);
  assert.match(panel, /TEXTO_SIN_TRATAMIENTOS/);
  assert.match(panel, /TEXTO_SIN_APLICACIONES/);
  assert.match(panel, />Reintentar</);
  assert.match(panel, /StatusMessage type="success"/);
  assert.match(panel, /Motivo de anulación/);
  assert.doesNotMatch(panel, /\.filter\([^)]*estadoRegistro\s*!==?\s*'ANULADO'/, 'nunca se ocultan los anulados del historial');
  assert.match(panel, /aria-labelledby="sanidad-diagnosticos"[\s\S]*aria-labelledby="sanidad-tratamientos"[\s\S]*aria-labelledby="sanidad-aplicaciones"/, 'tres secciones separadas');
});

test('panel: anulación con alertdialog, motivo obligatorio y confirmación explícita', () => {
  assert.match(formularios, /role="alertdialog"/);
  assert.match(formularios, /aria-modal="true"/);
  assert.match(formularios, /disabled=\{enviando \|\| deshabilitado \|\| !confirmado\}/);
  assert.match(panel, /validarMotivoAnulacion\(anulacion\.motivo, anulacion\.confirmado\)/);
});

test('panel: catálogo bloquea la edición del snapshot y muestra "Motivo del ajuste" solo si hay ajuste', () => {
  assert.match(campos, /aria-label="Datos del catálogo \(no editables\)"/);
  assert.match(campos, /\{catalogo \? \(/);
  assert.match(formularios, /\{ajustado \? \(\s*<CampoArea id=\{`\$\{p\}-retiroAjusteMotivo`\} label="Motivo del ajuste"/);
  assert.match(formularios, /\{!vacunacion \? \(\s*<CampoSelect\s+id=\{`\$\{p\}-tratamientoId`\}/, 'VACUNACION no muestra tratamiento');
});

test('ficha: pestaña Sanidad montada al abrirla, online, sin alimentar la Actividad (sin timeline sanitario)', () => {
  assert.match(detalle, /\{ id: 'sanidad', label: 'Sanidad' \}/);
  assert.match(detalle, /import HatoSanidadPanel from '\.\.\/sanidad\/HatoSanidadPanel\.jsx';/);
  assert.match(detalle, /if \(id === 'sanidad'\) setSanidadAbierta\(true\);/);
  assert.match(detalle, /<HatoSanidadPanel key=\{claveFicha\} animal=\{animal\} visible=\{pestana === 'sanidad'\} online=\{offline\.online\} \/>/);
  const bloque = detalle.match(/<HatoSanidadPanel[^>]*\/>/)[0];
  assert.doesNotMatch(bloque, /marcarActividad|onCambio|repoOffline/);
  // Pestañas previas intactas (regresión pesajes / reproducción / actividad).
  for (const id of ['resumen', 'pesajes', 'reproduccion', 'actividad']) assert.match(detalle, new RegExp(`\\{ id: '${id}'`));
});
