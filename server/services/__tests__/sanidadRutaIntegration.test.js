// FASE 6A.2 -- contrato HTTP de Sanidad con rutas Express REALES y Postgres REAL
// (agx_app, RLS FORCE). Solo se simula la sesión (el plano de identidad no es
// parte de esta base): organización, cuenta y ROL salen de ella. Cubre 201/200,
// matriz de roles con datos reales (incluido SALIDO), CSRF, tenant (404 sin
// revelar existencia), ids técnicos ausentes y 409 de operationId reutilizado.
// Mismas variables que sanidadIntegration; se auto-omite si faltan o sin 0029.
delete process.env.AGX_BUSINESS_DATABASE_URL;
delete process.env.AGX_BUSINESS_QR_ADMIN_DATABASE_URL;

import { test, describe, after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import express from 'express';
import pg from 'pg';
import { computeCsrfToken, hashSessionSecret, sessionCookieName } from '../../security/ganaderiaSession.js';
import { getAgxAuthPool, __resetAgxAuthPoolForTests } from '../../db/agxAuthPool.js';
import { errorHandler, notFound } from '../../middleware/errors.js';

const CSRF = 'gwslZ1bKInXjQ0TLmMqWeV6vRAL2hONB6bTBqpAjVFs=';
const ORIGEN = 'https://agrogenomax.com';
const op = () => crypto.randomUUID();

let dbAvailable = false;
let adminPool;
let businessDb;
let qrAdminDb;
let crearRutaAnimal;
let crearRutaCatalogo;
let crearRutaSalida;

try {
  const app = process.env.AGX_BUSINESS_DATABASE_URL_TEST;
  const admin = process.env.AGX_BUSINESS_INTEGRATION_ADMIN_DATABASE_URL;
  const qrAdmin = process.env.AGX_BUSINESS_QR_ADMIN_DATABASE_URL_TEST;
  if (!app || !admin || !qrAdmin) throw new Error('conexiones de prueba no configuradas');
  process.env.AGX_BUSINESS_DATABASE_URL = app;
  process.env.AGX_BUSINESS_QR_ADMIN_DATABASE_URL = qrAdmin;
  process.env.AGX_QR_TOKEN_ENCRYPTION_KEY = process.env.AGX_QR_TOKEN_ENCRYPTION_KEY_TEST || crypto.randomBytes(32).toString('base64');
  const { getConfig } = await import('../../config/env.js');
  getConfig({ APP_ENV: 'development' }, {});
  adminPool = new pg.Pool({ connectionString: admin, max: 2 });
  dbAvailable = (await adminPool.query(`select to_regclass('agx.sanidad_aplicaciones') is not null as ok`)).rows[0].ok === true;
} catch {
  dbAvailable = false;
}

if (dbAvailable) {
  businessDb = await import('../../db/agxBusinessPool.js');
  qrAdminDb = await import('../../db/agxQrAdminPool.js');
  crearRutaAnimal = (await import('../../routes/ganaderiaAnimalSanidad.js')).default;
  crearRutaCatalogo = (await import('../../routes/ganaderiaSanidad.js')).default;
  crearRutaSalida = (await import('../../routes/ganaderiaAnimalCierre.js')).default;
}

const sesiones = new Map();
let servidor;
let baseUrl;

function nuevaSesion(organizacionId, rol, cuentaId = crypto.randomUUID()) {
  const token = crypto.randomBytes(32).toString('base64url');
  sesiones.set(hashSessionSecret(token), { cuentaId, organizacionId, rol });
  return { token, cuentaId, organizacionId };
}

before(async () => {
  if (!dbAvailable) return;
  __resetAgxAuthPoolForTests();
  const auth = getAgxAuthPool({ AGX_AUTH_DATABASE_URL: 'postgres://test:test@192.0.2.1:5432/never_connects' });
  auth.query = async (text, params = []) => {
    const s = sesiones.get(params[0]);
    if (!s) return { rows: [] };
    if (text.includes('from agx.sesiones s')) {
      return { rows: [{ sesion_id: 's', cuenta_id: s.cuentaId, organizacion_id: s.organizacionId, fecha_expiracion: new Date(Date.now() + 60_000).toISOString(), fecha_revocacion: null, cuenta_estado: 'activa', email: 'qa@example.test', nombre: 'QA' }] };
    }
    if (text.includes('fn_resolver_autorizacion_sesion')) {
      return { rows: [{ sesion_id: 's', cuenta_id: s.cuentaId, organizacion_id: s.organizacionId, rol: s.rol }] };
    }
    return { rows: [] };
  };
  const app = express();
  app.use(express.json());
  const config = { appEnv: 'development', csrfServerSecret: CSRF, allowedOrigins: [ORIGEN] };
  app.use('/api/ganaderia/animales/:animalId/sanidad', crearRutaAnimal(config));
  app.use('/api/ganaderia/animales/:animalId/salida', crearRutaSalida({ ...config, tipo: 'SALIDA' }));
  app.use('/api/ganaderia/sanidad', crearRutaCatalogo(config));
  app.use(notFound);
  app.use(errorHandler);
  await new Promise((resolve) => { servidor = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${servidor.address().port}/api/ganaderia`;
});

after(async () => {
  await new Promise((resolve) => (servidor ? servidor.close(resolve) : resolve()));
  await adminPool?.end().catch(() => {});
  businessDb?.closeAgxBusinessPool?.();
  await qrAdminDb?.closeAgxQrAdminPool?.();
  __resetAgxAuthPoolForTests();
});

async function http(ruta, sesion, { method = 'GET', body, csrf = true } = {}) {
  const res = await fetch(`${baseUrl}${ruta}`, {
    method,
    headers: {
      Origin: ORIGEN,
      ...(sesion ? { Cookie: `${sessionCookieName('development')}=${sesion.token}` } : {}),
      ...(sesion && csrf ? { 'X-CSRF-Token': computeCsrfToken(sesion.token, CSRF) } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, data, text };
}

async function escenario() {
  const org = crypto.randomUUID();
  const { rows: [p] } = await adminPool.query(`insert into agx.predios (organizacion_id, nombre_predio, estado) values ($1, 'Predio ruta 6A.2', 'ACTIVO') returning predio_id`, [org]);
  const { rows: [a] } = await adminPool.query(
    `insert into agx.animales (organizacion_id, predio_id, sexo, client_operation_id, creation_intent_hash, numero_visual, nacimiento_tipo, raza_tipo)
     values ($1, $2, 'HEMBRA', gen_random_uuid(), 'v1:' || repeat('a', 64), $3, 'DESCONOCIDA', 'DESCONOCIDA') returning animal_id::text as animal_id`,
    [org, p.predio_id, `RS-${op().slice(0, 8)}`],
  );
  return {
    org,
    animalId: a.animal_id,
    owner: nuevaSesion(org, 'owner'),
    admin: nuevaSesion(org, 'admin'),
    operador: nuevaSesion(org, 'operador'),
    lector: nuevaSesion(org, 'lector'),
    base: `/animales/${a.animal_id}/sanidad`,
  };
}

const DIAG = { fechaDiagnostico: '2026-03-10', diagnostico: 'Neumonía', responsable: 'Luis' };
const MED = { tipo: 'MEDICAMENTO', productoNombre: 'Florfenicol', dosis: 20, unidad: 'ML', via: 'SUBCUTANEA', fechaAplicacion: '2026-03-10', responsable: 'Luis' };
const TECNICOS = /registradoPor|registrado_por|anuladoPor|anulado_por|cierrePor|cierre_por|creadoPor|creado_por|actualizadoPor|actualizado_por|clientOperationId|client_operation_id|intentHash|intent_hash/;

describe('FASE 6A.2: contrato HTTP de Sanidad (Express + Postgres real)', { skip: !dbAvailable && 'Postgres de prueba con 0029 no disponible' }, () => {
  test('alta 201 / reintento 200 / reutilización 409; respuesta sin ids técnicos ni actor', async () => {
    const e = await escenario();
    const body = { ...DIAG, clientOperationId: op() };
    const r1 = await http(`${e.base}/diagnosticos`, e.operador, { method: 'POST', body });
    assert.equal(r1.status, 201, r1.text);
    const r2 = await http(`${e.base}/diagnosticos`, e.operador, { method: 'POST', body });
    assert.deepEqual([r2.status, r2.data.yaExistia, r2.data.diagnostico.diagnosticoId], [200, true, r1.data.diagnostico.diagnosticoId]);
    const r3 = await http(`${e.base}/aplicaciones`, e.operador, { method: 'POST', body: { ...MED, clientOperationId: body.clientOperationId } });
    assert.deepEqual([r3.status, r3.data.error], [409, 'CLIENT_OPERATION_ID_REUSED']);
    const get = await http(e.base, e.lector);
    assert.equal(get.status, 200);
    for (const t of [r1.text, r2.text, get.text]) {
      assert.doesNotMatch(t, TECNICOS);
      assert.ok(!t.includes(e.operador.cuentaId));
      assert.ok(!t.includes(body.clientOperationId));
    }
  });

  test('roles desde la sesión: lector no escribe; operador no anula ni gestiona catálogo; admin sí', async () => {
    const e = await escenario();
    const r = await http(`${e.base}/aplicaciones`, e.operador, { method: 'POST', body: { ...MED, clientOperationId: op() } });
    const id = r.data.aplicacion.aplicacionId;
    assert.equal((await http(`${e.base}/aplicaciones`, e.lector, { method: 'POST', body: { ...MED, clientOperationId: op() } })).status, 403);
    const anularOp = await http(`${e.base}/aplicaciones/${id}/anular`, e.operador, { method: 'POST', body: { motivo: 'x', clientOperationId: op() } });
    assert.deepEqual([anularOp.status, anularOp.data], [403, { error: 'ROLE_FORBIDDEN' }]);
    const prodOp = await http('/sanidad/productos', e.operador, { method: 'POST', body: { tipo: 'OTRO', nombreComercial: 'X', clientOperationId: op() } });
    assert.equal(prodOp.status, 403);
    assert.equal((await http('/sanidad/productos', e.lector)).status, 200);
    const anularAdm = await http(`${e.base}/aplicaciones/${id}/anular`, e.admin, { method: 'POST', body: { motivo: 'Duplicada', clientOperationId: op() } });
    assert.deepEqual([anularAdm.status, anularAdm.data.aplicacion.estadoRegistro], [200, 'ANULADO']);
  });

  test('catálogo HTTP: crear 201, PATCH archivar 200, tipo inmutable 400, otra org 404', async () => {
    const e = await escenario();
    const c = await http('/sanidad/productos', e.admin, { method: 'POST', body: { tipo: 'VACUNA', nombreComercial: 'Carbón sintomático', clientOperationId: op() } });
    assert.equal(c.status, 201, c.text);
    assert.doesNotMatch(c.text, TECNICOS);
    const p = c.data.producto;
    const tipo = await http(`/sanidad/productos/${p.productoId}`, e.owner, { method: 'PATCH', body: { tipo: 'MEDICAMENTO', actualizadoEnEsperado: p.actualizadoEn } });
    assert.deepEqual([tipo.status, tipo.data.error], [400, 'PRODUCTO_TIPO_INMUTABLE']);
    const arch = await http(`/sanidad/productos/${p.productoId}`, e.owner, { method: 'PATCH', body: { estado: 'ARCHIVADO', actualizadoEnEsperado: p.actualizadoEn } });
    assert.deepEqual([arch.status, arch.data.producto.estado], [200, 'ARCHIVADO']);
    assert.equal((await http('/sanidad/productos', e.lector)).data.productos.length, 0);
    const otra = await escenario();
    const ajeno = await http(`/sanidad/productos/${p.productoId}`, otra.owner, { method: 'PATCH', body: { fabricante: 'X', actualizadoEnEsperado: p.actualizadoEn } });
    assert.deepEqual([ajeno.status, ajeno.data.error], [404, 'PRODUCTO_NOT_FOUND']);
  });

  test('tenant: animal y registro de otra organización -> 404 indistinguible de inexistente', async () => {
    const a = await escenario();
    const b = await escenario();
    const d = await http(`${a.base}/diagnosticos`, a.owner, { method: 'POST', body: { ...DIAG, clientOperationId: op() } });
    const ajeno = await http(a.base, b.owner);
    const inexistente = await http('/animales/987654321098/sanidad', b.owner);
    assert.deepEqual([ajeno.status, ajeno.data], [inexistente.status, inexistente.data]);
    assert.equal(ajeno.status, 404);
    const cerrarAjeno = await http(`${b.base}/diagnosticos/${d.data.diagnostico.diagnosticoId}/cerrar`, b.owner,
      { method: 'POST', body: { resultado: 'RESUELTO', fecha: '2026-03-11', clientOperationId: op() } });
    assert.deepEqual([cerrarAjeno.status, cerrarAjeno.data.error], [404, 'DIAGNOSTICO_NOT_FOUND']);
  });

  test('CSRF obligatorio en mutaciones con sesión real; organizacionId del cuerpo rechazado', async () => {
    const e = await escenario();
    const sin = await http(`${e.base}/diagnosticos`, e.owner, { method: 'POST', body: { ...DIAG, clientOperationId: op() }, csrf: false });
    assert.equal(sin.status, 403);
    const foraneo = await http(`${e.base}/diagnosticos`, e.owner, { method: 'POST', body: { ...DIAG, clientOperationId: op(), organizacionId: crypto.randomUUID() } });
    assert.deepEqual([foraneo.status, foraneo.data.error], [400, 'FORBIDDEN_FIELDS']);
    assert.equal((await adminPool.query('select count(*)::int as n from agx.sanidad_diagnosticos where animal_id = $1', [e.animalId])).rows[0].n, 0);
  });

  test('SALIDO vía HTTP: admin registra historia; operador 409; la salida respeta el último hecho', async () => {
    const e = await escenario();
    await http(`${e.base}/aplicaciones`, e.operador, { method: 'POST', body: { ...MED, fechaAplicacion: '2026-04-10', clientOperationId: op() } });
    const temprana = await http(`/animales/${e.animalId}/salida`, e.owner, { method: 'POST', body: { fechaSalida: '2026-04-09', motivoSalida: 'VENTA', clientOperationId: op() } });
    assert.deepEqual([temprana.status, temprana.data.error], [400, 'INVALID_FECHA']);
    const sal = await http(`/animales/${e.animalId}/salida`, e.owner, { method: 'POST', body: { fechaSalida: '2026-04-30', motivoSalida: 'VENTA', clientOperationId: op() } });
    assert.equal(sal.status, 201, sal.text);
    const operador = await http(`${e.base}/diagnosticos`, e.operador, { method: 'POST', body: { ...DIAG, fechaDiagnostico: '2026-04-20', clientOperationId: op() } });
    assert.deepEqual([operador.status, operador.data.error], [409, 'ANIMAL_YA_SALIDO']);
    const admin = await http(`${e.base}/diagnosticos`, e.admin, { method: 'POST', body: { ...DIAG, fechaDiagnostico: '2026-04-20', clientOperationId: op() } });
    assert.equal(admin.status, 201, admin.text);
    const posterior = await http(`${e.base}/diagnosticos`, e.admin, { method: 'POST', body: { ...DIAG, fechaDiagnostico: '2026-05-01', clientOperationId: op() } });
    assert.deepEqual([posterior.status, posterior.data.error], [409, 'FECHA_POSTERIOR_A_CIERRE_ANIMAL']);
  });
});
