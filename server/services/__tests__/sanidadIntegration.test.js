// FASE 6A.2 -- Sanidad individual contra un Postgres/PostGIS REAL (0000-0029)
// con el rol de aplicación agx_app (RLS + FORCE): catálogo, diagnósticos,
// tratamientos, aplicaciones, cierres, anulaciones, retiros y snapshot,
// situación del animal (ACTIVO / SALIDO / MUERTO / ANULADO) x rol, fechas,
// tenant, ausencia de ids técnicos, idempotencia (incluida la reutilización
// del operation id ENTRE tablas) y concurrencia.
//
// Los valores pasan por sanidadValidation.js (misma normalización que la ruta
// HTTP). Lee EXCLUSIVAMENTE AGX_BUSINESS_DATABASE_URL_TEST (agx_app),
// AGX_BUSINESS_QR_ADMIN_DATABASE_URL_TEST y
// AGX_BUSINESS_INTEGRATION_ADMIN_DATABASE_URL; se auto-omite si faltan o si
// 0029 no está aplicada (el runner convierte la omisión en fallo).
delete process.env.AGX_BUSINESS_DATABASE_URL;
delete process.env.AGX_BUSINESS_QR_ADMIN_DATABASE_URL;

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import pg from 'pg';
import { validateCorregirAnimalBody, validateCreateAnimalBody } from '../ganaderia/animalValidation.js';
import { validateCierreBody } from '../ganaderia/cierreValidation.js';
import {
  validateAnularSanidadBody,
  validateCerrarDiagnosticoBody,
  validateCerrarTratamientoBody,
  validateCrearAplicacionBody,
  validateCrearDiagnosticoBody,
  validateCrearProductoBody,
  validateCrearTratamientoBody,
  validateEditarProductoBody,
} from '../ganaderia/sanidadValidation.js';
import { resolveFechaHoyNegocio } from '../ganaderia/motorDescansoAuto/businessTimezone.js';

let dbAvailable = false;
let adminPool;
let appPool;
let animalesRepo;
let cierreRepo;
let repo;
let businessDb;
let qrAdminDb;

try {
  const testConnectionString = process.env.AGX_BUSINESS_DATABASE_URL_TEST;
  const adminConnectionString = process.env.AGX_BUSINESS_INTEGRATION_ADMIN_DATABASE_URL;
  const qrAdminConnectionString = process.env.AGX_BUSINESS_QR_ADMIN_DATABASE_URL_TEST;
  if (!testConnectionString || !adminConnectionString || !qrAdminConnectionString) throw new Error('conexiones de prueba no configuradas');
  process.env.AGX_BUSINESS_DATABASE_URL = testConnectionString;
  process.env.AGX_BUSINESS_QR_ADMIN_DATABASE_URL = qrAdminConnectionString;
  process.env.AGX_QR_TOKEN_ENCRYPTION_KEY = process.env.AGX_QR_TOKEN_ENCRYPTION_KEY_TEST || crypto.randomBytes(32).toString('base64');
  const { getConfig } = await import('../../config/env.js');
  getConfig({ APP_ENV: 'development' }, {});
  adminPool = new pg.Pool({ connectionString: adminConnectionString, max: 2 });
  appPool = new pg.Pool({ connectionString: testConnectionString, max: 2 });
  const check = await adminPool.query(`select to_regclass('agx.sanidad_aplicaciones') is not null as ok`);
  dbAvailable = check.rows[0].ok === true;
} catch {
  dbAvailable = false;
}

if (dbAvailable) {
  animalesRepo = await import('../ganaderia/animalesRepository.js');
  cierreRepo = await import('../ganaderia/cierreRepository.js');
  repo = await import('../ganaderia/sanidadRepository.js');
  businessDb = await import('../../db/agxBusinessPool.js');
  qrAdminDb = await import('../../db/agxQrAdminPool.js');
}

after(async () => {
  await adminPool?.end().catch(() => {});
  await appPool?.end().catch(() => {});
  businessDb?.closeAgxBusinessPool?.();
  await qrAdminDb?.closeAgxQrAdminPool?.();
});

const HOY = resolveFechaHoyNegocio();
const OPTS = { hoy: HOY, horaAhora: '23:59' };
const ACTOR = '00000000-0000-4000-8000-0000000000aa';
const OWNER = Object.freeze({ actorCuentaId: ACTOR, rol: 'owner' });
const ADMIN = Object.freeze({ actorCuentaId: ACTOR, rol: 'admin' });
const OPERADOR = Object.freeze({ actorCuentaId: ACTOR, rol: 'operador' });
const newOrg = () => crypto.randomUUID();
const op = () => crypto.randomUUID();

async function seedAnimal(org, extra = {}) {
  const predio = await adminPool.query(
    `insert into agx.predios (organizacion_id, nombre_predio, estado) values ($1, 'Predio 6A.2', 'ACTIVO') returning predio_id`,
    [org],
  );
  const body = validateCreateAnimalBody({
    clientOperationId: op(),
    predioId: String(predio.rows[0].predio_id),
    numeroVisual: `S-${crypto.randomUUID().slice(0, 8)}`,
    sexo: 'HEMBRA',
    nacimientoTipo: 'DESCONOCIDA',
    razaTipo: 'DESCONOCIDA',
    ...extra,
  }, { hoy: HOY });
  const { animal } = await animalesRepo.createAnimalIdempotente(org, body, { actorCuentaId: ACTOR });
  return animal.animalId;
}

async function expectSemantic(promise, code, status) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `se esperaba ${code}, llegó ${error.code}: ${error.message}`);
    if (status) assert.equal(error.status, status);
    return true;
  });
}

async function comoApp(org, sql, params = []) {
  const client = await appPool.connect();
  try {
    await client.query('begin');
    if (org) await client.query(`select set_config('app.current_org_id', $1, true)`, [org]);
    const r = await client.query(sql, params);
    await client.query('commit');
    return r;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// --- atajos (cuerpo -> validación -> repositorio) ---
const vProd = (body) => validateCrearProductoBody({ clientOperationId: op(), ...body });
const crearProducto = (org, body) => repo.crearProductoIdempotente(org, vProd(body), { actorCuentaId: ACTOR });
const editarProducto = (org, productoId, body) => repo.editarProducto(org, productoId, validateEditarProductoBody(body), { actorCuentaId: ACTOR });

const DIAG = Object.freeze({ fechaDiagnostico: '2026-03-10', diagnostico: 'Mastitis clínica', responsable: 'Ana Pérez' });
const TRAT = Object.freeze({ motivo: 'Mastitis', productoNombre: 'Penicilina G', dosis: 10, unidad: 'ML', via: 'INTRAMUSCULAR',
  fechaInicio: '2026-03-10', duracionDias: 5, frecuenciaHoras: 24, responsable: 'Ana Pérez' });
const VACUNA = Object.freeze({ tipo: 'VACUNACION', productoNombre: 'Aftosa bivalente', enfermedadObjetivo: 'Fiebre aftosa', dosis: 2,
  unidad: 'ML', via: 'SUBCUTANEA', fechaAplicacion: '2026-03-10', responsable: 'Ana Pérez' });
const MEDICAMENTO = Object.freeze({ tipo: 'MEDICAMENTO', productoNombre: 'Oxitetraciclina', dosis: 15, unidad: 'ML', via: 'INTRAMUSCULAR',
  fechaAplicacion: '2026-03-11', responsable: 'Ana Pérez' });

const vDiag = (body) => validateCrearDiagnosticoBody({ clientOperationId: op(), ...body }, OPTS);
const vTrat = (body) => validateCrearTratamientoBody({ clientOperationId: op(), ...body }, OPTS);
const vApl = (body) => validateCrearAplicacionBody({ clientOperationId: op(), ...body }, OPTS);
const diag = (org, a, body = DIAG, s = OWNER) => repo.registrarDiagnosticoIdempotente(org, a, vDiag(body), s);
const trat = (org, a, body = TRAT, s = OWNER) => repo.registrarTratamientoIdempotente(org, a, vTrat(body), s);
const apl = (org, a, body = MEDICAMENTO, s = OWNER) => repo.registrarAplicacionIdempotente(org, a, vApl(body), s);
const vCierreD = (body) => validateCerrarDiagnosticoBody({ clientOperationId: op(), resultado: 'RESUELTO', ...body }, OPTS);
const vCierreT = (body) => validateCerrarTratamientoBody({ clientOperationId: op(), resultado: 'FINALIZADO', ...body }, OPTS);
const vAnular = (body = {}) => validateAnularSanidadBody({ clientOperationId: op(), motivo: 'Error de digitación', ...body });
const cerrarDiag = (org, a, id, body, s = OWNER) => repo.cerrarDiagnosticoIdempotente(org, a, id, vCierreD(body), s);
const cerrarTrat = (org, a, id, body, s = OWNER) => repo.cerrarTratamientoIdempotente(org, a, id, vCierreT(body), s);
const anularDiag = (org, a, id, s = OWNER) => repo.anularDiagnosticoIdempotente(org, a, id, vAnular(), s);
const anularTrat = (org, a, id, s = OWNER) => repo.anularTratamientoIdempotente(org, a, id, vAnular(), s);
const anularApl = (org, a, id, s = OWNER) => repo.anularAplicacionIdempotente(org, a, id, vAnular(), s);
const salida = (org, a, fecha) => cierreRepo.registrarCierreIdempotente(org, a, validateCierreBody('SALIDA', {
  fechaSalida: fecha, motivoSalida: 'VENTA', clientOperationId: op(),
}, { hoy: HOY }), { actorCuentaId: ACTOR });
const muerte = (org, a, fecha) => cierreRepo.registrarCierreIdempotente(org, a, validateCierreBody('MUERTE', {
  fechaMuerte: fecha, causaMuerte: 'ENFERMEDAD', clientOperationId: op(),
}, { hoy: HOY }), { actorCuentaId: ACTOR });

const TECNICOS = /registradoPor|registrado_por|anuladoPor|anulado_por|cierrePor|cierre_por|creadoPor|creado_por|actualizadoPor|actualizado_por|clientOperationId|client_operation_id|intentHash|intent_hash/;

describe('FASE 6A.2: sanidad individual (PostgreSQL real, agx_app)', { skip: !dbAvailable && 'Postgres de prueba con 0029 no disponible' }, () => {
  describe('catálogo', () => {
    test('crear, listar ACTIVO por defecto, reintento idempotente y API sin ids técnicos', async () => {
      const org = newOrg();
      const value = vProd({ tipo: 'VACUNA', nombreComercial: 'Aftosa  Bivalente', enfermedadObjetivo: 'Fiebre aftosa', retiroLecheHoras: 0, retiroCarneDias: 21 });
      const a = await repo.crearProductoIdempotente(org, value, { actorCuentaId: ACTOR });
      assert.equal(a.yaExistia, false);
      assert.equal(a.producto.nombreComercial, 'Aftosa Bivalente');
      assert.equal(a.producto.estado, 'ACTIVO');
      const b = await repo.crearProductoIdempotente(org, value, { actorCuentaId: ACTOR });
      assert.deepEqual([b.yaExistia, b.producto.productoId], [true, a.producto.productoId]);
      await expectSemantic(repo.crearProductoIdempotente(org, { ...value, nombreComercial: 'Otro' }, { actorCuentaId: ACTOR }), 'CLIENT_OPERATION_ID_REUSED', 409);
      const lista = await repo.listarProductos(org);
      assert.equal(lista.length, 1);
      assert.doesNotMatch(JSON.stringify(lista), TECNICOS);
      assert.ok(!JSON.stringify(lista).includes(ACTOR));
    });

    test('editar campos permitidos con precondición; sinCambios; PRODUCTO_MODIFICADO; tipo inmutable en la base', async () => {
      const org = newOrg();
      const { producto } = await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Oxitetraciclina LA', retiroCarneDias: 28 });
      const r = await editarProducto(org, producto.productoId, { actualizadoEnEsperado: producto.actualizadoEn, fabricante: 'Lab X', retiroCarneDias: 30 });
      assert.equal(r.sinCambios, false);
      assert.equal(r.producto.fabricante, 'Lab X');
      assert.equal(r.producto.retiroCarneDias, 30);
      assert.ok(r.producto.actualizadoEn > producto.actualizadoEn);
      const igual = await editarProducto(org, producto.productoId, { actualizadoEnEsperado: producto.actualizadoEn, fabricante: 'Lab X' });
      assert.equal(igual.sinCambios, true);
      await expectSemantic(editarProducto(org, producto.productoId, { actualizadoEnEsperado: producto.actualizadoEn, fabricante: 'Lab Y' }),
        'PRODUCTO_MODIFICADO', 409);
      await expectSemantic(editarProducto(org, producto.productoId, { actualizadoEnEsperado: r.producto.actualizadoEn, unidad: 'OTRA' }),
        'INVALID_UNIDAD', 400);
      // agx_app no tiene UPDATE sobre tipo (grant por columna) y el guard lo impide incluso a un superusuario.
      await assert.rejects(comoApp(org, `update agx.sanidad_productos set tipo = 'VACUNA' where producto_id = $1`, [producto.productoId]),
        (e) => e.code === '42501');
      await assert.rejects(adminPool.query(`update agx.sanidad_productos set tipo = 'VACUNA' where producto_id = $1`, [producto.productoId]),
        (e) => e.code === '23514');
    });

    test('archivar: fuera del listado normal, no usable en registros nuevos, restaurable', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { producto } = await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Ivermectina 1%' });
      const arch = await editarProducto(org, producto.productoId, { actualizadoEnEsperado: producto.actualizadoEn, estado: 'ARCHIVADO' });
      assert.equal(arch.producto.estado, 'ARCHIVADO');
      assert.equal((await repo.listarProductos(org)).length, 0);
      assert.equal((await repo.listarProductos(org, { estado: 'TODOS' })).length, 1);
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, productoNombre: undefined, productoId: producto.productoId }), 'PRODUCTO_ARCHIVADO', 409);
      await expectSemantic(trat(org, animal, { ...TRAT, productoNombre: undefined, productoId: producto.productoId }), 'PRODUCTO_ARCHIVADO', 409);
      const rest = await editarProducto(org, producto.productoId, { actualizadoEnEsperado: arch.producto.actualizadoEn, estado: 'ACTIVO' });
      assert.equal(rest.producto.estado, 'ACTIVO');
      assert.equal((await apl(org, animal, { ...MEDICAMENTO, productoNombre: undefined, productoId: producto.productoId })).yaExistia, false);
    });

    test('duplicado normalizado (mayúsculas/espacios) por tipo; archivado libera el nombre; reactivar choca', async () => {
      const org = newOrg();
      const { producto } = await crearProducto(org, { tipo: 'VACUNA', nombreComercial: 'Aftosa X', concentracion: '2 ml' });
      await expectSemantic(crearProducto(org, { tipo: 'VACUNA', nombreComercial: ' aftosa   x ', concentracion: '2  ML' }), 'PRODUCTO_DUPLICADO', 409);
      await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Aftosa X', concentracion: '2 ml' });
      await crearProducto(org, { tipo: 'VACUNA', nombreComercial: 'Aftosa X', concentracion: '5 ml' });
      await editarProducto(org, producto.productoId, { actualizadoEnEsperado: producto.actualizadoEn, estado: 'ARCHIVADO' });
      await crearProducto(org, { tipo: 'VACUNA', nombreComercial: 'AFTOSA X', concentracion: '2 ml' });
      const archivado = (await repo.listarProductos(org, { estado: 'ARCHIVADO' }))[0];
      await expectSemantic(editarProducto(org, archivado.productoId, { actualizadoEnEsperado: archivado.actualizadoEn, estado: 'ACTIVO' }),
        'PRODUCTO_DUPLICADO', 409);
    });

    test('cross-tenant: otra organización no ve, no edita ni usa el producto; puede tener el mismo nombre', async () => {
      const [orgA, orgB] = [newOrg(), newOrg()];
      const animalB = await seedAnimal(orgB);
      const { producto } = await crearProducto(orgA, { tipo: 'VACUNA', nombreComercial: 'Rabia', enfermedadObjetivo: 'Rabia' });
      assert.equal((await repo.listarProductos(orgB, { estado: 'TODOS' })).length, 0);
      await expectSemantic(editarProducto(orgB, producto.productoId, { actualizadoEnEsperado: producto.actualizadoEn, fabricante: 'X' }),
        'PRODUCTO_NOT_FOUND', 404);
      await expectSemantic(apl(orgB, animalB, { ...VACUNA, productoNombre: undefined, productoId: producto.productoId }), 'PRODUCTO_NOT_FOUND', 404);
      await crearProducto(orgB, { tipo: 'VACUNA', nombreComercial: 'Rabia' });
    });

    test('el historial guarda snapshot: editar el catálogo nunca reescribe aplicaciones ni tratamientos', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { producto } = await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Enroflox', principioActivo: 'Enrofloxacina',
        concentracion: '10%', presentacion: 'Frasco 100 ml', fabricante: 'Lab A', retiroLecheHoras: 72, retiroCarneDias: 14 });
      const t = (await trat(org, animal, { ...TRAT, productoNombre: undefined, productoId: producto.productoId })).tratamiento;
      const a = (await apl(org, animal, { ...MEDICAMENTO, productoNombre: undefined, productoId: producto.productoId,
        retiroLecheHoras: 72, retiroLecheOrigen: 'PRODUCTO', retiroCarneDias: 14, retiroCarneOrigen: 'PRODUCTO' })).aplicacion;
      assert.deepEqual([t.productoNombre, t.principioActivo, t.concentracion], ['Enroflox', 'Enrofloxacina', '10%']);
      assert.deepEqual([a.presentacion, a.fabricante, a.retiro.leche.horasProducto, a.retiro.carne.diasProducto], ['Frasco 100 ml', 'Lab A', 72, 14]);
      await editarProducto(org, producto.productoId, { actualizadoEnEsperado: producto.actualizadoEn, nombreComercial: 'Enroflox Plus',
        fabricante: 'Lab B', retiroLecheHoras: 96, retiroCarneDias: 21 });
      const s = await repo.obtenerSanidadAnimal(org, animal);
      assert.equal(s.tratamientos[0].productoNombre, 'Enroflox');
      assert.deepEqual([s.aplicaciones[0].productoNombre, s.aplicaciones[0].fabricante], ['Enroflox', 'Lab A']);
      assert.deepEqual([s.aplicaciones[0].retiro.leche.horas, s.aplicaciones[0].retiro.leche.horasProducto], [72, 72]);
    });
  });

  describe('fuente del snapshot (interna; la ruta HTTP solo usa CATALOGO_ACTUAL)', () => {
    const PREVIO = Object.freeze({
      productoNombre: 'Enroflox', principioActivo: 'Enrofloxacina', concentracion: '10%', presentacion: 'Frasco 100 ml',
      fabricante: 'Lab A', enfermedadObjetivo: null, retiroLecheHorasProducto: 72, retiroCarneDiasProducto: 14,
    });
    const prevalidado = (valores = PREVIO) => ({ fuente: 'SNAPSHOT_PREVALIDADO', valores });

    test('SNAPSHOT_PREVALIDADO se persiste tal cual aunque el catálogo vigente haya cambiado o esté archivado', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { producto } = await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Enroflox', retiroLecheHoras: 72, retiroCarneDias: 14 });
      const editado = await editarProducto(org, producto.productoId, { actualizadoEnEsperado: producto.actualizadoEn,
        nombreComercial: 'Enroflox Plus', fabricante: 'Lab B', retiroLecheHoras: 96, retiroCarneDias: 21 });
      await editarProducto(org, producto.productoId, { actualizadoEnEsperado: editado.producto.actualizadoEn, estado: 'ARCHIVADO' });

      const entradaA = vApl({ ...MEDICAMENTO, productoNombre: undefined, productoId: producto.productoId,
        retiroLecheHoras: 72, retiroLecheOrigen: 'PRODUCTO', retiroCarneDias: 14, retiroCarneOrigen: 'PRODUCTO' });
      const a = await repo.registrarAplicacionIdempotente(org, animal, entradaA, { ...OPERADOR, snapshot: prevalidado() });
      assert.deepEqual(
        [a.aplicacion.productoNombre, a.aplicacion.fabricante, a.aplicacion.presentacion, a.aplicacion.retiro.leche.horasProducto,
          a.aplicacion.retiro.carne.diasProducto, a.aplicacion.retiro.leche.origen],
        ['Enroflox', 'Lab A', 'Frasco 100 ml', 72, 14, 'PRODUCTO'],
      );
      const t = await repo.registrarTratamientoIdempotente(org, animal,
        vTrat({ ...TRAT, productoNombre: undefined, productoId: producto.productoId }), { ...OWNER, snapshot: prevalidado() });
      assert.deepEqual([t.tratamiento.productoNombre, t.tratamiento.principioActivo, t.tratamiento.concentracion], ['Enroflox', 'Enrofloxacina', '10%']);

      // Reintento con el mismo snapshot -> yaExistia; mismo id con otro snapshot -> 409.
      assert.equal((await repo.registrarAplicacionIdempotente(org, animal, entradaA, { ...OPERADOR, snapshot: prevalidado() })).yaExistia, true);
      await expectSemantic(repo.registrarAplicacionIdempotente(org, animal, entradaA,
        { ...OPERADOR, snapshot: prevalidado({ ...PREVIO, fabricante: 'Lab C' }) }), 'CLIENT_OPERATION_ID_REUSED', 409);
      // y la misma operación online (catálogo vigente) es OTRA intención.
      await expectSemantic(repo.registrarAplicacionIdempotente(org, animal, entradaA, OPERADOR), 'CLIENT_OPERATION_ID_REUSED', 409);
      // CATALOGO_ACTUAL sigue rechazando el producto archivado.
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, productoNombre: undefined, productoId: producto.productoId }), 'PRODUCTO_ARCHIVADO', 409);
    });

    test('SNAPSHOT_PREVALIDADO: reglas de retiro y forma siguen; productoId de otra organización -> 404', async () => {
      const [org, orgB] = [newOrg(), newOrg()];
      const animal = await seedAnimal(org);
      const { producto } = await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Enroflox' });
      const base = { ...MEDICAMENTO, productoNombre: undefined, productoId: producto.productoId };
      await expectSemantic(repo.registrarAplicacionIdempotente(org, animal,
        vApl({ ...base, retiroLecheHoras: 48, retiroLecheOrigen: 'PRODUCTO', retiroCarneDias: 14, retiroCarneOrigen: 'PRODUCTO' }),
        { ...OWNER, snapshot: prevalidado() }), 'RETIRO_NO_COINCIDE_CON_PRODUCTO', 409);
      await expectSemantic(repo.registrarAplicacionIdempotente(org, animal, vApl(base), { ...OWNER, snapshot: prevalidado() }),
        'RETIRO_AJUSTE_MOTIVO_REQUERIDO', 400);
      await expectSemantic(repo.registrarAplicacionIdempotente(org, animal, vApl(base),
        { ...OWNER, snapshot: prevalidado({ ...PREVIO, productoNombre: undefined }) }), 'INVALID_SNAPSHOT', 400);
      await expectSemantic(repo.registrarAplicacionIdempotente(org, animal, vApl(MEDICAMENTO), { ...OWNER, snapshot: prevalidado() }),
        'INVALID_SNAPSHOT', 400);
      const animalB = await seedAnimal(orgB);
      const sinRetiro = { ...PREVIO, retiroLecheHorasProducto: null, retiroCarneDiasProducto: null };
      await expectSemantic(repo.registrarAplicacionIdempotente(orgB, animalB, vApl(base), { ...OWNER, snapshot: prevalidado(sinRetiro) }),
        'PRODUCTO_NOT_FOUND', 404);
      assert.equal((await adminPool.query('select count(*)::int as n from agx.sanidad_aplicaciones where animal_id = $1', [animalB])).rows[0].n, 0);
    });
  });

  describe('diagnósticos', () => {
    test('crear ACTIVO; cerrar una sola vez; reintento del cierre; cierre anterior al diagnóstico', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { diagnostico: d } = await diag(org, animal, { ...DIAG, severidad: 'MODERADA', sintomas: 'Leche con grumos' });
      assert.deepEqual([d.estadoRegistro, d.cierre, d.anulacion, d.severidad], ['ACTIVO', null, null, 'MODERADA']);
      await expectSemantic(cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-03-09' }), 'FECHA_CIERRE_ANTERIOR_AL_INICIO', 409);
      const v = vCierreD({ fecha: '2026-03-20', observaciones: 'Alta' });
      const c = await repo.cerrarDiagnosticoIdempotente(org, animal, d.diagnosticoId, v, OPERADOR);
      assert.deepEqual([c.yaExistia, c.diagnostico.cierre.resultado, c.diagnostico.cierre.fecha], [false, 'RESUELTO', '2026-03-20']);
      assert.equal((await repo.cerrarDiagnosticoIdempotente(org, animal, d.diagnosticoId, v, OPERADOR)).yaExistia, true);
      await expectSemantic(cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-03-21' }), 'DIAGNOSTICO_YA_CERRADO', 409);
      await expectSemantic(repo.cerrarDiagnosticoIdempotente(org, animal, d.diagnosticoId, { ...v, resultado: 'CRONICO' }, OWNER),
        'CLIENT_OPERATION_ID_REUSED', 409);
    });

    test('anular: terminal, conserva el cierre, reintento idempotente; con tratamiento ACTIVO se bloquea', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { diagnostico: d } = await diag(org, animal);
      const { tratamiento: t } = await trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId });
      await expectSemantic(anularDiag(org, animal, d.diagnosticoId), 'DIAGNOSTICO_CON_TRATAMIENTOS_ACTIVOS', 409);
      await cerrarTrat(org, animal, t.tratamientoId, { fecha: '2026-03-12' });
      await expectSemantic(anularDiag(org, animal, d.diagnosticoId), 'DIAGNOSTICO_CON_TRATAMIENTOS_ACTIVOS', 409);
      await anularTrat(org, animal, t.tratamientoId);
      await cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-03-15' });
      const v = vAnular({ motivo: 'Animal equivocado' });
      const r = await repo.anularDiagnosticoIdempotente(org, animal, d.diagnosticoId, v, ADMIN);
      assert.deepEqual([r.diagnostico.estadoRegistro, r.diagnostico.anulacion.motivo, r.diagnostico.cierre.fecha], ['ANULADO', 'Animal equivocado', '2026-03-15']);
      assert.equal((await repo.anularDiagnosticoIdempotente(org, animal, d.diagnosticoId, v, ADMIN)).yaExistia, true);
      await expectSemantic(anularDiag(org, animal, d.diagnosticoId), 'DIAGNOSTICO_YA_ANULADO', 409);
      await expectSemantic(cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-03-16' }), 'DIAGNOSTICO_ANULADO', 409);
      await expectSemantic(trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId }), 'DIAGNOSTICO_ANULADO', 409);
    });

    test('no DELETE ni edición de contenido (agx_app sin privilegio; guard para superusuario)', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { diagnostico: d } = await diag(org, animal);
      await assert.rejects(comoApp(org, 'delete from agx.sanidad_diagnosticos where diagnostico_id = $1', [d.diagnosticoId]), (e) => e.code === '42501');
      await assert.rejects(comoApp(org, `update agx.sanidad_diagnosticos set diagnostico = 'x' where diagnostico_id = $1`, [d.diagnosticoId]),
        (e) => e.code === '42501');
      await assert.rejects(adminPool.query('delete from agx.sanidad_diagnosticos where diagnostico_id = $1', [d.diagnosticoId]), (e) => e.code === '23514');
    });
  });

  describe('tratamientos', () => {
    test('producto libre: snapshot del texto; estado EN_CURSO y fin previsto derivados', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { tratamiento: t } = await trat(org, animal, { ...TRAT, principioActivo: 'Bencilpenicilina' }, OPERADOR);
      assert.deepEqual([t.productoId, t.productoNombre, t.principioActivo, t.dosis, t.estado, t.finPrevisto],
        [null, 'Penicilina G', 'Bencilpenicilina', 10, 'EN_CURSO', '2026-03-14']);
    });

    test('producto del catálogo (MEDICAMENTO/OTRO); una VACUNA no es tratamiento', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const med = (await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Meloxicam', principioActivo: 'Meloxicam', concentracion: '2%' })).producto;
      const otro = (await crearProducto(org, { tipo: 'OTRO', nombreComercial: 'Pomada cicatrizante' })).producto;
      const vac = (await crearProducto(org, { tipo: 'VACUNA', nombreComercial: 'Carbón' })).producto;
      const t = (await trat(org, animal, { ...TRAT, productoNombre: undefined, productoId: med.productoId, dosis: 2.5 })).tratamiento;
      assert.deepEqual([t.productoId, t.productoNombre, t.concentracion, t.dosis], [med.productoId, 'Meloxicam', '2%', 2.5]);
      await trat(org, animal, { ...TRAT, productoNombre: undefined, productoId: otro.productoId, via: 'TOPICA' });
      await expectSemantic(trat(org, animal, { ...TRAT, productoNombre: undefined, productoId: vac.productoId }), 'PRODUCTO_TIPO_INCOMPATIBLE', 409);
    });

    test('diagnóstico opcional: de otro animal 404, fecha anterior 409', async () => {
      const org = newOrg();
      const [animal, otro] = [await seedAnimal(org), await seedAnimal(org)];
      const { diagnostico: d } = await diag(org, animal);
      const { diagnostico: dOtro } = await diag(org, otro);
      await expectSemantic(trat(org, animal, { ...TRAT, diagnosticoId: dOtro.diagnosticoId }), 'DIAGNOSTICO_NOT_FOUND', 404);
      await expectSemantic(trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId, fechaInicio: '2026-03-09' }), 'FECHA_ANTERIOR_A_DIAGNOSTICO', 409);
    });

    for (const resultado of ['RESUELTO', 'DESCARTADO', 'OTRO']) {
      test(`diagnóstico cerrado ${resultado}: tratamiento posterior al cierre 409; anterior / mismo día permitido`, async () => {
        const org = newOrg();
        const animal = await seedAnimal(org);
        const { diagnostico: d } = await diag(org, animal);
        await cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-03-12', resultado });
        await expectSemantic(trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId, fechaInicio: '2026-03-13' }), 'DIAGNOSTICO_CERRADO', 409);
        assert.equal((await trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId, fechaInicio: '2026-03-12' })).tratamiento.diagnosticoId, d.diagnosticoId);
        assert.equal((await trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId, fechaInicio: '2026-03-11' })).tratamiento.diagnosticoId, d.diagnosticoId);
      });
    }

    test('diagnóstico cerrado CRONICO: tratamiento posterior al cierre permitido (demás reglas siguen)', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { diagnostico: d } = await diag(org, animal);
      await cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-03-12', resultado: 'CRONICO' });
      const t = (await trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId, fechaInicio: '2026-06-01' }, OPERADOR)).tratamiento;
      assert.deepEqual([t.diagnosticoId, t.estado], [d.diagnosticoId, 'EN_CURSO']);
      await expectSemantic(trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId, fechaInicio: '2026-03-09' }), 'FECHA_ANTERIOR_A_DIAGNOSTICO', 409);
      await salida(org, animal, '2026-06-30');
      await expectSemantic(trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId, fechaInicio: '2026-06-15' }), 'ANIMAL_YA_SALIDO', 409);
    });

    test('cierre FINALIZADO >= última aplicación ACTIVA; SUSPENDIDO; cierre único', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { tratamiento: t } = await trat(org, animal);
      const a1 = (await apl(org, animal, { ...MEDICAMENTO, tratamientoId: t.tratamientoId, fechaAplicacion: '2026-03-10' })).aplicacion;
      const a2 = (await apl(org, animal, { ...MEDICAMENTO, tratamientoId: t.tratamientoId, fechaAplicacion: '2026-03-13' })).aplicacion;
      assert.equal(a1.tratamientoId, t.tratamientoId);
      await expectSemantic(cerrarTrat(org, animal, t.tratamientoId, { fecha: '2026-03-12' }), 'FECHA_CIERRE_ANTERIOR_A_APLICACION', 409);
      await anularApl(org, animal, a2.aplicacionId);
      const c = await cerrarTrat(org, animal, t.tratamientoId, { fecha: '2026-03-12' }, OPERADOR);
      assert.deepEqual([c.tratamiento.estado, c.tratamiento.cierre.fecha], ['FINALIZADO', '2026-03-12']);
      await expectSemantic(cerrarTrat(org, animal, t.tratamientoId, { fecha: '2026-03-13' }), 'TRATAMIENTO_YA_CERRADO', 409);
      // tras el cierre: aplicaciones solo hasta la fecha de cierre
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, tratamientoId: t.tratamientoId, fechaAplicacion: '2026-03-13' }),
        'FECHA_POSTERIOR_A_CIERRE_TRATAMIENTO', 409);
      await apl(org, animal, { ...MEDICAMENTO, tratamientoId: t.tratamientoId, fechaAplicacion: '2026-03-12' });

      const { tratamiento: t2 } = await trat(org, animal);
      const s = await cerrarTrat(org, animal, t2.tratamientoId, { resultado: 'SUSPENDIDO', fecha: '2026-03-11', observaciones: 'Reacción adversa' });
      assert.deepEqual([s.tratamiento.estado, s.tratamiento.cierre.observaciones], ['SUSPENDIDO', 'Reacción adversa']);
    });

    test('anular: bloqueado con aplicaciones ACTIVAS; luego terminal; aplicaciones nuevas rechazadas', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { tratamiento: t } = await trat(org, animal);
      const { aplicacion: a } = await apl(org, animal, { ...MEDICAMENTO, tratamientoId: t.tratamientoId });
      await expectSemantic(anularTrat(org, animal, t.tratamientoId), 'TRATAMIENTO_CON_APLICACIONES_ACTIVAS', 409);
      await anularApl(org, animal, a.aplicacionId);
      const r = await anularTrat(org, animal, t.tratamientoId);
      assert.equal(r.tratamiento.estado, 'ANULADO');
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, tratamientoId: t.tratamientoId }), 'TRATAMIENTO_ANULADO', 409);
      await expectSemantic(cerrarTrat(org, animal, t.tratamientoId, { fecha: '2026-03-12' }), 'TRATAMIENTO_ANULADO', 409);
    });
  });

  describe('aplicaciones y retiros', () => {
    test('vacunación: enfermedad obligatoria (enviada o del catálogo); sin tratamiento; tipo de producto', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const conEnf = (await crearProducto(org, { tipo: 'VACUNA', nombreComercial: 'Brucelosis RB51', enfermedadObjetivo: 'Brucelosis' })).producto;
      const sinEnf = (await crearProducto(org, { tipo: 'VACUNA', nombreComercial: 'Polivalente' })).producto;
      const med = (await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Albendazol' })).producto;
      const v = (await apl(org, animal, { ...VACUNA, productoNombre: undefined, enfermedadObjetivo: undefined, productoId: conEnf.productoId })).aplicacion;
      assert.deepEqual([v.tipo, v.enfermedadObjetivo, v.tratamientoId], ['VACUNACION', 'Brucelosis', null]);
      await expectSemantic(apl(org, animal, { ...VACUNA, productoNombre: undefined, enfermedadObjetivo: undefined, productoId: sinEnf.productoId }),
        'ENFERMEDAD_OBJETIVO_REQUERIDA', 400);
      await expectSemantic(apl(org, animal, { ...VACUNA, enfermedadObjetivo: undefined }), 'ENFERMEDAD_OBJETIVO_REQUERIDA', 400);
      await expectSemantic(apl(org, animal, { ...VACUNA, productoNombre: undefined, productoId: med.productoId }), 'PRODUCTO_TIPO_INCOMPATIBLE', 409);
      assert.equal((await apl(org, animal, { ...VACUNA, proximaDosis: '2027-09-10' })).aplicacion.proximaDosis, '2027-09-10');
    });

    test('medicamento independiente o ligado; fecha antes del inicio del tratamiento -> 409', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const libre = (await apl(org, animal, { ...MEDICAMENTO, horaAplicacion: '07:30' })).aplicacion;
      assert.deepEqual([libre.tratamientoId, libre.horaAplicacion], [null, '07:30']);
      const { tratamiento: t } = await trat(org, animal, { ...TRAT, fechaInicio: '2026-03-11' });
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, tratamientoId: t.tratamientoId, fechaAplicacion: '2026-03-10' }),
        'FECHA_ANTERIOR_A_TRATAMIENTO', 409);
      const otro = await seedAnimal(org);
      await expectSemantic(apl(org, otro, { ...MEDICAMENTO, tratamientoId: t.tratamientoId }), 'TRATAMIENTO_NOT_FOUND', 404);
    });

    test('retiros NULL / 0 / > 0 se guardan tal cual (NULL nunca es 0)', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const desconocido = (await apl(org, animal)).aplicacion;
      const cero = (await apl(org, animal, { ...MEDICAMENTO, retiroLecheHoras: 0, retiroLecheOrigen: 'MANUAL', retiroCarneDias: 0, retiroCarneOrigen: 'MANUAL' })).aplicacion;
      const dur = (await apl(org, animal, { ...MEDICAMENTO, retiroLecheHoras: 96, retiroLecheOrigen: 'PROFESIONAL', retiroCarneDias: 28, retiroCarneOrigen: 'PROFESIONAL' })).aplicacion;
      assert.deepEqual([desconocido.retiro.leche.horas, desconocido.retiro.leche.estado, desconocido.retiro.carne.estado], [null, 'DESCONOCIDO', 'DESCONOCIDO']);
      assert.deepEqual([cero.retiro.leche.horas, cero.retiro.leche.estado], [0, 'SIN_RETIRO_DECLARADO']);
      assert.deepEqual([dur.retiro.carne.dias, dur.retiro.carne.estado, dur.retiro.carne.origen], [28, 'REGISTRADO', 'PROFESIONAL']);
      const db = await adminPool.query(
        `select aplicacion_id::text as id, retiro_leche_horas, retiro_carne_dias from agx.sanidad_aplicaciones where animal_id = $1 order by aplicacion_id`,
        [animal],
      );
      assert.deepEqual(db.rows.map((r) => [r.retiro_leche_horas, r.retiro_carne_dias]), [[null, null], [0, 0], [96, 28]]);
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, retiroLecheHoras: 12 }), 'INVALID_RETIRO_ORIGEN', 400);
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, retiroLecheHoras: 12, retiroLecheOrigen: 'PRODUCTO' }), 'INVALID_RETIRO_ORIGEN', 400);
    });

    test('snapshot de retiro del catálogo; origen PRODUCTO debe coincidir; ajuste exige motivo', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { producto } = await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Tilosina', retiroLecheHoras: 96, retiroCarneDias: 21 });
      const base = { ...MEDICAMENTO, productoNombre: undefined, productoId: producto.productoId };
      await expectSemantic(apl(org, animal, { ...base, retiroLecheHoras: 72, retiroLecheOrigen: 'PRODUCTO', retiroCarneDias: 21, retiroCarneOrigen: 'PRODUCTO' }),
        'RETIRO_NO_COINCIDE_CON_PRODUCTO', 409);
      await expectSemantic(apl(org, animal, { ...base, retiroLecheHoras: 120, retiroLecheOrigen: 'PROFESIONAL', retiroCarneDias: 21, retiroCarneOrigen: 'PRODUCTO' }),
        'RETIRO_AJUSTE_MOTIVO_REQUERIDO', 400);
      await expectSemantic(apl(org, animal, base), 'RETIRO_AJUSTE_MOTIVO_REQUERIDO', 400);
      const ok = (await apl(org, animal, { ...base, retiroLecheHoras: 120, retiroLecheOrigen: 'PROFESIONAL', retiroCarneDias: 21,
        retiroCarneOrigen: 'PRODUCTO', retiroAjusteMotivo: 'Dosis doble indicada por el veterinario' })).aplicacion;
      assert.deepEqual([ok.retiro.leche.horas, ok.retiro.leche.horasProducto, ok.retiro.carne.origen, ok.retiro.ajusteMotivo],
        [120, 96, 'PRODUCTO', 'Dosis doble indicada por el veterinario']);
    });

    test('anular aplicación: terminal; no DELETE', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { aplicacion: a } = await apl(org, animal);
      const r = await anularApl(org, animal, a.aplicacionId, ADMIN);
      assert.deepEqual([r.aplicacion.estadoRegistro, r.aplicacion.anulacion.motivo], ['ANULADO', 'Error de digitación']);
      await expectSemantic(anularApl(org, animal, a.aplicacionId), 'APLICACION_YA_ANULADA', 409);
      await assert.rejects(comoApp(org, 'delete from agx.sanidad_aplicaciones where aplicacion_id = $1', [a.aplicacionId]), (e) => e.code === '42501');
    });
  });

  describe('situación del animal y fechas', () => {
    test('fechas anteriores al nacimiento o al ingreso -> 400 INVALID_FECHA', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org, { nacimientoTipo: 'EXACTA', fechaNacimiento: '2025-01-10', origenTipo: 'COMPRADO', fechaIngreso: '2025-06-01' });
      await expectSemantic(diag(org, animal, { ...DIAG, fechaDiagnostico: '2025-01-09' }), 'INVALID_FECHA', 400);
      await expectSemantic(trat(org, animal, { ...TRAT, fechaInicio: '2025-05-31' }), 'INVALID_FECHA', 400);
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2025-05-31' }), 'INVALID_FECHA', 400);
      await apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2025-06-01' });
    });

    test('SALIDO: owner/admin registran historia <= salida; operador no; tratamiento nuevo nunca; cerrar existente sí', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { tratamiento: t } = await trat(org, animal, { ...TRAT, fechaInicio: '2026-03-01' });
      const { diagnostico: d } = await diag(org, animal, { ...DIAG, fechaDiagnostico: '2026-03-01' });
      await salida(org, animal, '2026-04-30');
      assert.equal((await diag(org, animal, { ...DIAG, fechaDiagnostico: '2026-04-30' }, ADMIN)).yaExistia, false);
      assert.equal((await apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2026-04-20' }, OWNER)).yaExistia, false);
      await expectSemantic(diag(org, animal, { ...DIAG, fechaDiagnostico: '2026-05-01' }, OWNER), 'FECHA_POSTERIOR_A_CIERRE_ANIMAL', 409);
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2026-04-20' }, OPERADOR), 'ANIMAL_YA_SALIDO', 409);
      await expectSemantic(diag(org, animal, DIAG, OPERADOR), 'ANIMAL_YA_SALIDO', 409);
      await expectSemantic(trat(org, animal, { ...TRAT, fechaInicio: '2026-04-01' }, OWNER), 'ANIMAL_YA_SALIDO', 409);
      await expectSemantic(cerrarTrat(org, animal, t.tratamientoId, { fecha: '2026-05-01' }, OPERADOR), 'FECHA_POSTERIOR_A_CIERRE_ANIMAL', 409);
      assert.equal((await cerrarTrat(org, animal, t.tratamientoId, { fecha: '2026-04-30' }, OPERADOR)).tratamiento.estado, 'FINALIZADO');
      assert.equal((await cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-04-15' }, OPERADOR)).diagnostico.cierre.fecha, '2026-04-15');
      assert.equal((await anularTrat(org, animal, t.tratamientoId, ADMIN)).tratamiento.estado, 'ANULADO');
    });

    test('MUERTO: mismas reglas', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      await muerte(org, animal, '2026-04-30');
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2026-04-29' }, OPERADOR), 'ANIMAL_YA_MUERTO', 409);
      await expectSemantic(trat(org, animal, TRAT, ADMIN), 'ANIMAL_YA_MUERTO', 409);
      await expectSemantic(apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2026-05-01' }, ADMIN), 'FECHA_POSTERIOR_A_CIERRE_ANIMAL', 409);
      assert.equal((await apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2026-04-29' }, ADMIN)).yaExistia, false);
    });

    test('ANULADO: ninguna escritura sanitaria nueva (ni cierre ni anulación)', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { diagnostico: d } = await diag(org, animal);
      const { tratamiento: t } = await trat(org, animal);
      await animalesRepo.anularAnimal(org, animal, { motivo: 'Duplicado', actorCuentaId: ACTOR });
      await expectSemantic(diag(org, animal), 'ANIMAL_ANULADO', 409);
      await expectSemantic(trat(org, animal), 'ANIMAL_ANULADO', 409);
      await expectSemantic(apl(org, animal), 'ANIMAL_ANULADO', 409);
      await expectSemantic(cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-03-12' }), 'ANIMAL_ANULADO', 409);
      await expectSemantic(anularTrat(org, animal, t.tratamientoId), 'ANIMAL_ANULADO', 409);
      assert.equal((await repo.obtenerSanidadAnimal(org, animal)).diagnosticos.length, 1);
    });

    test('salida/muerte no antes del último hecho sanitario ACTIVO (los ANULADOS no cuentan)', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { aplicacion: a } = await apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2026-05-10' });
      const { diagnostico: d } = await diag(org, animal, { ...DIAG, fechaDiagnostico: '2026-05-01' });
      await cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-05-12' });
      await expectSemantic(salida(org, animal, '2026-05-11'), 'INVALID_FECHA', 400);
      await anularDiag(org, animal, d.diagnosticoId);
      await expectSemantic(muerte(org, animal, '2026-05-09'), 'INVALID_FECHA', 400);
      await anularApl(org, animal, a.aplicacionId);
      assert.equal((await muerte(org, animal, '2026-05-09')).animal.estadoOperativo, 'MUERTO');
    });

    test('corregir nacimiento/ingreso posterior al primer hecho sanitario ACTIVO -> 409', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      await apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2026-02-01' });
      const corregir = async (body) => {
        const actual = await animalesRepo.getAnimal(org, animal);
        return animalesRepo.corregirAnimal(org, animal, validateCorregirAnimalBody({
          fechaActualizacionEsperada: actual.fechaActualizacion, ...body,
        }, { hoy: HOY }), { actorCuentaId: ACTOR });
      };
      await expectSemantic(corregir({ nacimientoTipo: 'EXACTA', fechaNacimiento: '2026-02-02', edadAproximadaMeses: null }),
        'HISTORIAL_SANITARIO_FECHA_INCOMPATIBLE', 409);
      await expectSemantic(corregir({ origenTipo: 'COMPRADO', procedencia: null, fechaIngreso: '2026-02-02' }), 'HISTORIAL_SANITARIO_FECHA_INCOMPATIBLE', 409);
      assert.equal((await corregir({ nacimientoTipo: 'EXACTA', fechaNacimiento: '2026-02-01', edadAproximadaMeses: null })).sinCambios, false);
    });
  });

  describe('tenant, RLS e ids técnicos', () => {
    test('otra organización: animal y registros indistinguibles de inexistentes (404)', async () => {
      const [orgA, orgB] = [newOrg(), newOrg()];
      const animalA = await seedAnimal(orgA);
      const { diagnostico: d } = await diag(orgA, animalA);
      const { tratamiento: t } = await trat(orgA, animalA);
      const { aplicacion: a } = await apl(orgA, animalA);
      assert.equal(await repo.obtenerSanidadAnimal(orgB, animalA), null);
      await expectSemantic(diag(orgB, animalA), 'ANIMAL_NOT_FOUND', 404);
      await expectSemantic(cerrarDiag(orgB, animalA, d.diagnosticoId, { fecha: '2026-03-12' }), 'ANIMAL_NOT_FOUND', 404);
      await expectSemantic(anularApl(orgB, animalA, a.aplicacionId), 'ANIMAL_NOT_FOUND', 404);
      const animalB = await seedAnimal(orgB);
      await expectSemantic(cerrarTrat(orgB, animalB, t.tratamientoId, { fecha: '2026-03-12' }), 'TRATAMIENTO_NOT_FOUND', 404);
      await expectSemantic(apl(orgB, animalB, { ...MEDICAMENTO, tratamientoId: t.tratamientoId }), 'TRATAMIENTO_NOT_FOUND', 404);
      await expectSemantic(trat(orgB, animalB, { ...TRAT, diagnosticoId: d.diagnosticoId }), 'DIAGNOSTICO_NOT_FOUND', 404);
    });

    test('RLS FORCE: agx_app solo ve su organización; sin contexto no ve ni inserta nada', async () => {
      const [orgA, orgB] = [newOrg(), newOrg()];
      const animalA = await seedAnimal(orgA);
      await diag(orgA, animalA);
      for (const tabla of ['sanidad_diagnosticos', 'sanidad_productos']) {
        assert.equal((await comoApp(orgB, `select count(*)::int as n from agx.${tabla} where organizacion_id = $1`, [orgA])).rows[0].n, 0);
        assert.equal((await comoApp(null, `select count(*)::int as n from agx.${tabla}`)).rows[0].n, 0);
      }
      assert.equal((await comoApp(orgA, 'select count(*)::int as n from agx.sanidad_diagnosticos where animal_id = $1', [animalA])).rows[0].n, 1);
      await assert.rejects(comoApp(orgB, `insert into agx.sanidad_productos (organizacion_id, tipo, nombre_comercial, creado_por, actualizado_por,
        client_operation_id, intent_hash) values ($1, 'OTRO', 'X', $2, $2, gen_random_uuid(), 'v1:' || repeat('a', 64))`, [orgA, ACTOR]), (e) => e.code === '42501');
    });

    test('la API nunca expone actores, operation ids ni intent_hash', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const { producto } = await crearProducto(org, { tipo: 'MEDICAMENTO', nombreComercial: 'Florfenicol' });
      const { diagnostico: d } = await diag(org, animal);
      const { tratamiento: t } = await trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId, productoNombre: undefined, productoId: producto.productoId });
      const { aplicacion: a } = await apl(org, animal, { ...MEDICAMENTO, tratamientoId: t.tratamientoId, fechaAplicacion: '2026-03-10' });
      await anularApl(org, animal, a.aplicacionId);
      await cerrarTrat(org, animal, t.tratamientoId, { fecha: '2026-03-11' });
      await cerrarDiag(org, animal, d.diagnosticoId, { fecha: '2026-03-11' });
      const json = JSON.stringify([await repo.obtenerSanidadAnimal(org, animal), await repo.listarProductos(org)]);
      assert.doesNotMatch(json, TECNICOS);
      assert.ok(!json.includes(ACTOR));
      assert.doesNotMatch(json, /v1:[0-9a-f]{64}/);
      const ops = (await adminPool.query(
        `select client_operation_id::text as a, cierre_client_operation_id::text as b from agx.sanidad_tratamientos where tratamiento_id = $1`,
        [t.tratamientoId],
      )).rows[0];
      assert.ok(!json.includes(ops.a) && !json.includes(ops.b));
    });
  });

  describe('idempotencia', () => {
    test('misma operación + misma intención -> yaExistia sin duplicar; otra intención u otro animal -> 409', async () => {
      const org = newOrg();
      const [animal, otro] = [await seedAnimal(org), await seedAnimal(org)];
      const value = vApl(MEDICAMENTO);
      const a = await repo.registrarAplicacionIdempotente(org, animal, value, OWNER);
      const b = await repo.registrarAplicacionIdempotente(org, animal, value, OPERADOR);
      assert.deepEqual([b.yaExistia, b.aplicacion.aplicacionId], [true, a.aplicacion.aplicacionId]);
      await expectSemantic(repo.registrarAplicacionIdempotente(org, animal, { ...value, dosis: 16 }, OWNER), 'CLIENT_OPERATION_ID_REUSED', 409);
      await expectSemantic(repo.registrarAplicacionIdempotente(org, otro, value, OWNER), 'CLIENT_OPERATION_ID_REUSED', 409);
      assert.equal((await adminPool.query('select count(*)::int as n from agx.sanidad_aplicaciones where animal_id = $1', [animal])).rows[0].n, 1);
    });

    test('reutilización del operation id ENTRE tablas y acciones -> 409 CLIENT_OPERATION_ID_REUSED', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const id = op();
      const { diagnostico: d } = await repo.registrarDiagnosticoIdempotente(org, animal,
        validateCrearDiagnosticoBody({ ...DIAG, clientOperationId: id }, OPTS), OWNER);
      const { tratamiento: t } = await trat(org, animal);
      const { aplicacion: a } = await apl(org, animal);
      const conId = (fn) => (body) => ({ ...fn(body), clientOperationId: id });
      const intentos = [
        () => repo.crearProductoIdempotente(org, { ...vProd({ tipo: 'OTRO', nombreComercial: 'X' }), clientOperationId: id }, { actorCuentaId: ACTOR }),
        () => repo.registrarTratamientoIdempotente(org, animal, conId(vTrat)(TRAT), OWNER),
        () => repo.registrarAplicacionIdempotente(org, animal, conId(vApl)(MEDICAMENTO), OWNER),
        () => repo.cerrarDiagnosticoIdempotente(org, animal, d.diagnosticoId, conId(vCierreD)({ fecha: '2026-03-12' }), OWNER),
        () => repo.cerrarTratamientoIdempotente(org, animal, t.tratamientoId, conId(vCierreT)({ fecha: '2026-03-12' }), OWNER),
        () => repo.anularTratamientoIdempotente(org, animal, t.tratamientoId, conId(vAnular)({}), OWNER),
        () => repo.anularAplicacionIdempotente(org, animal, a.aplicacionId, conId(vAnular)({}), OWNER),
        () => repo.anularDiagnosticoIdempotente(org, animal, d.diagnosticoId, conId(vAnular)({}), OWNER),
      ];
      for (const intento of intentos) await expectSemantic(intento(), 'CLIENT_OPERATION_ID_REUSED', 409);

      // id de un cierre reutilizado para anular (mismo registro) y para cerrar otro registro
      const idCierre = op();
      await repo.cerrarTratamientoIdempotente(org, animal, t.tratamientoId, { ...vCierreT({ fecha: '2026-03-12' }), clientOperationId: idCierre }, OWNER);
      await expectSemantic(repo.anularTratamientoIdempotente(org, animal, t.tratamientoId, { ...vAnular(), clientOperationId: idCierre }, OWNER),
        'CLIENT_OPERATION_ID_REUSED', 409);
      await expectSemantic(repo.cerrarDiagnosticoIdempotente(org, animal, d.diagnosticoId, { ...vCierreD({ fecha: '2026-03-12' }), clientOperationId: idCierre }, OWNER),
        'CLIENT_OPERATION_ID_REUSED', 409);
      // y el reintento exacto del cierre sigue siendo idempotente
      assert.equal((await repo.cerrarTratamientoIdempotente(org, animal, t.tratamientoId,
        { ...vCierreT({ fecha: '2026-03-12' }), clientOperationId: idCierre }, OWNER)).yaExistia, true);
    });

    test('concurrencia: N reintentos simultáneos de la misma alta -> 1 fila', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const value = vDiag(DIAG);
      const res = await Promise.all(Array.from({ length: 6 }, () => repo.registrarDiagnosticoIdempotente(org, animal, value, OWNER)));
      assert.equal(res.filter((r) => !r.yaExistia).length, 1);
      assert.equal(new Set(res.map((r) => r.diagnostico.diagnosticoId)).size, 1);
      assert.equal((await adminPool.query('select count(*)::int as n from agx.sanidad_diagnosticos where animal_id = $1', [animal])).rows[0].n, 1);
    });

    test('concurrencia: mismo id en dos tablas a la vez -> una gana, la otra 409', async () => {
      const org = newOrg();
      const animal = await seedAnimal(org);
      const id = op();
      const res = await Promise.allSettled([
        repo.registrarDiagnosticoIdempotente(org, animal, { ...vDiag(DIAG), clientOperationId: id }, OWNER),
        repo.registrarAplicacionIdempotente(org, animal, { ...vApl(MEDICAMENTO), clientOperationId: id }, OWNER),
      ]);
      assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(res.find((r) => r.status === 'rejected').reason.code, 'CLIENT_OPERATION_ID_REUSED');
    });

    test('concurrencia: anular diagnóstico vs tratamiento nuevo sobre él -> nunca ambos', async () => {
      for (let i = 0; i < 4; i += 1) {
        const org = newOrg();
        const animal = await seedAnimal(org);
        const { diagnostico: d } = await diag(org, animal);
        const [anul, nuevo] = await Promise.allSettled([
          anularDiag(org, animal, d.diagnosticoId),
          trat(org, animal, { ...TRAT, diagnosticoId: d.diagnosticoId }),
        ]);
        assert.ok(!(anul.status === 'fulfilled' && nuevo.status === 'fulfilled'), 'ambos aplicados');
        if (anul.status === 'fulfilled') assert.equal(nuevo.reason.code, 'DIAGNOSTICO_ANULADO');
        else assert.equal(anul.reason.code, 'DIAGNOSTICO_CON_TRATAMIENTOS_ACTIVOS');
      }
    });

    test('concurrencia: salida vs aplicación posterior -> nunca un hecho posterior a la salida', async () => {
      for (let i = 0; i < 4; i += 1) {
        const org = newOrg();
        const animal = await seedAnimal(org);
        const [sal, ap] = await Promise.allSettled([
          salida(org, animal, '2026-06-01'),
          apl(org, animal, { ...MEDICAMENTO, fechaAplicacion: '2026-06-02' }, OWNER),
        ]);
        assert.ok(!(sal.status === 'fulfilled' && ap.status === 'fulfilled'), 'salida anterior a un hecho sanitario activo');
        if (sal.status === 'fulfilled') assert.equal(ap.reason.code, 'FECHA_POSTERIOR_A_CIERRE_ANIMAL');
        else assert.equal(sal.reason.code, 'INVALID_FECHA');
      }
    });
  });
});
