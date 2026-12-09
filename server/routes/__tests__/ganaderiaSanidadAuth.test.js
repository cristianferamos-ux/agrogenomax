// FASE 6A.2: garantías HTTP de /api/ganaderia/animales/:animalId/sanidad y
// /api/ganaderia/sanidad (servidor Express efímero real; sesión simulada;
// repositorio inyectado). RLS, transacciones, idempotencia y reglas reales:
// server/services/__tests__/sanidadIntegration.test.js y sanidadRutaIntegration.test.js.
import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import express from 'express';

import createGanaderiaAnimalSanidadRouter from '../ganaderiaAnimalSanidad.js';
import createGanaderiaSanidadRouter from '../ganaderiaSanidad.js';
import { getAgxAuthPool, __resetAgxAuthPoolForTests } from '../../db/agxAuthPool.js';
import { computeCsrfToken, hashSessionSecret, sessionCookieName } from '../../security/ganaderiaSession.js';
import { __resetAgxBusinessPoolForTests } from '../../db/agxBusinessPool.js';
import { getConfig, __resetValidationStateForTests } from '../../config/env.js';
import { errorHandler, notFound } from '../../middleware/errors.js';

const TEST_CSRF_SECRET = 'gwslZ1bKInXjQ0TLmMqWeV6vRAL2hONB6bTBqpAjVFs=';
const ALLOWED_ORIGIN = 'https://agrogenomax.com';
const FAKE_AUTH_CONNECTION_STRING = 'postgres://test:test@192.0.2.1:5432/never_connects';
const ORG_A = '00000000-0000-4000-8000-00000000000a';
const ORG_B = '00000000-0000-4000-8000-00000000000b';
const OP_ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const DIAG = Object.freeze({ clientOperationId: OP_ID, fechaDiagnostico: '2026-01-05', diagnostico: 'Cojera', responsable: 'Ana' });
const ANULAR = Object.freeze({ motivo: 'Duplicado', clientOperationId: OP_ID });
const PRODUCTO = Object.freeze({ clientOperationId: OP_ID, tipo: 'VACUNA', nombreComercial: 'Aftosa' });

const llamadas = [];
let respuesta = null;
function metodo(nombre) {
  return async (...args) => {
    llamadas.push({ nombre, args });
    if (respuesta instanceof Error) throw respuesta;
    return respuesta ?? { yaExistia: false };
  };
}
const NOMBRES_ANIMAL = ['obtenerSanidadAnimal', 'registrarDiagnosticoIdempotente', 'cerrarDiagnosticoIdempotente', 'anularDiagnosticoIdempotente',
  'registrarTratamientoIdempotente', 'cerrarTratamientoIdempotente', 'anularTratamientoIdempotente', 'registrarAplicacionIdempotente',
  'anularAplicacionIdempotente'];
const REPO_ANIMAL = Object.fromEntries(NOMBRES_ANIMAL.map((n) => [n, metodo(n)]));
const REPO_CATALOGO = Object.fromEntries(['listarProductos', 'crearProductoIdempotente', 'editarProducto'].map((n) => [n, metodo(n)]));

before(() => {
  delete process.env.DATABASE_URL;
  delete process.env.AGX_BUSINESS_DATABASE_URL;
});

beforeEach(() => {
  __resetAgxAuthPoolForTests();
  __resetAgxBusinessPoolForTests();
  __resetValidationStateForTests();
  getConfig({ APP_ENV: 'development' }, {});
  llamadas.length = 0;
  respuesta = null;
});

function startApp() {
  const app = express();
  app.use(express.json());
  const config = { appEnv: 'development', csrfServerSecret: TEST_CSRF_SECRET, allowedOrigins: [ALLOWED_ORIGIN] };
  app.use('/api/ganaderia/animales/:animalId/sanidad', createGanaderiaAnimalSanidadRouter({ ...config, repo: REPO_ANIMAL }));
  app.use('/api/ganaderia/sanidad', createGanaderiaSanidadRouter({ ...config, repo: REPO_CATALOGO }));
  app.use(notFound);
  app.use(errorHandler);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}/api/ganaderia` }));
  });
}

function wireFakeSession(organizacionId, rol) {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionSecret(rawToken);
  const pool = getAgxAuthPool({ AGX_AUTH_DATABASE_URL: FAKE_AUTH_CONNECTION_STRING });
  pool.query = async (text, params = []) => {
    if (text.includes('from agx.sesiones s') && params[0] === tokenHash) {
      return { rows: [{ sesion_id: 's', cuenta_id: 'cuenta-1', organizacion_id: organizacionId, fecha_expiracion: new Date(Date.now() + 60_000).toISOString(), fecha_revocacion: null, cuenta_estado: 'activa', email: 't@example.com', nombre: 'T' }] };
    }
    if (text.includes('fn_resolver_autorizacion_sesion') && params[0] === tokenHash) {
      return { rows: [{ sesion_id: 's', cuenta_id: 'cuenta-1', organizacion_id: organizacionId, rol }] };
    }
    return { rows: [] };
  };
  return rawToken;
}

async function call(method, path, body, { org = ORG_A, rol = 'owner', csrf = 'valid', headers: extra = {} } = {}) {
  const rawToken = org ? wireFakeSession(org, rol) : null;
  const ctx = await startApp();
  try {
    const headers = { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, ...extra };
    if (rawToken) headers.Cookie = `${sessionCookieName('development')}=${rawToken}`;
    if (rawToken && csrf === 'valid') headers['X-CSRF-Token'] = computeCsrfToken(rawToken, TEST_CSRF_SECRET);
    const response = await fetch(`${ctx.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: response.status, json, cache: response.headers.get('cache-control') };
  } finally {
    await new Promise((resolve) => ctx.server.close(resolve));
  }
}

const P = '/animales/7/sanidad';

describe('sesión y CSRF', () => {
  test('sin sesión -> 401 en lecturas y escrituras; el repositorio nunca se toca', async () => {
    for (const [m, path, body] of [['GET', P], ['POST', `${P}/diagnosticos`, DIAG], ['GET', '/sanidad/productos'],
      ['POST', '/sanidad/productos', PRODUCTO], ['PATCH', '/sanidad/productos/3', { fabricante: 'X' }]]) {
      const r = await call(m, path, body, { org: null });
      assert.equal(r.status, 401, `${m} ${path}`);
    }
    assert.equal(llamadas.length, 0);
  });
  test('mutación sin CSRF -> 403 (POST y PATCH)', async () => {
    for (const [m, path, body] of [['POST', `${P}/diagnosticos`, DIAG], ['POST', `${P}/aplicaciones/3/anular`, ANULAR],
      ['POST', '/sanidad/productos', PRODUCTO], ['PATCH', '/sanidad/productos/3', { fabricante: 'X', actualizadoEnEsperado: '2026-01-01T00:00:00Z' }]]) {
      const r = await call(m, path, body, { csrf: 'none' });
      assert.equal(r.status, 403, `${m} ${path}`);
      assert.match(r.json?.error ?? '', /CSRF/);
    }
    assert.equal(llamadas.length, 0);
  });
});

describe('tenant, actor y rol SOLO desde la sesión', () => {
  test('organizacionId / rol / actor en el cuerpo -> 400 FORBIDDEN_FIELDS sin tocar el repositorio', async () => {
    for (const extra of [{ organizacionId: ORG_B }, { rol: 'owner' }, { registradoPor: 'x' }, { intentHash: 'v1:x' }]) {
      const r = await call('POST', `${P}/diagnosticos`, { ...DIAG, ...extra }, { rol: 'operador' });
      assert.equal(r.status, 400);
      assert.equal(r.json.error, 'FORBIDDEN_FIELDS');
    }
    assert.equal(llamadas.length, 0);
  });
  test('la modalidad SNAPSHOT_PREVALIDADO no es activable por HTTP: campos de fuente/snapshot -> FORBIDDEN_FIELDS', async () => {
    const MED = { clientOperationId: OP_ID, tipo: 'MEDICAMENTO', productoId: '5', dosis: 1, unidad: 'ML', via: 'ORAL',
      fechaAplicacion: '2026-01-05', responsable: 'Ana' };
    const valores = { productoNombre: 'X', principioActivo: null, concentracion: null, presentacion: null, fabricante: null,
      enfermedadObjetivo: null, retiroLecheHorasProducto: null, retiroCarneDiasProducto: null };
    for (const extra of [{ snapshot: { fuente: 'SNAPSHOT_PREVALIDADO', valores } }, { snapshotFuente: 'SNAPSHOT_PREVALIDADO' },
      { fuente: 'SNAPSHOT_PREVALIDADO' }, { retiroLecheHorasProducto: 72 }]) {
      for (const ruta of [`${P}/aplicaciones`, `${P}/tratamientos`]) {
        const r = await call('POST', ruta, { ...MED, ...extra }, { rol: 'owner' });
        assert.deepEqual([r.status, r.json.error], [400, 'FORBIDDEN_FIELDS'], `${ruta} ${Object.keys(extra)}`);
      }
    }
    assert.equal(llamadas.length, 0);
    // Con un cuerpo válido, el repositorio recibe SOLO actor y rol: nunca una fuente de snapshot.
    const ok = await call('POST', `${P}/aplicaciones`, MED);
    assert.equal(ok.status, 201);
    assert.deepEqual(llamadas[0].args[3], { actorCuentaId: 'cuenta-1', rol: 'owner' });
  });

  test('el repositorio recibe org, cuenta y rol de la sesión', async () => {
    const r = await call('POST', `${P}/diagnosticos`, DIAG, { org: ORG_B, rol: 'operador' });
    assert.equal(r.status, 201);
    const [{ nombre, args }] = llamadas;
    assert.equal(nombre, 'registrarDiagnosticoIdempotente');
    assert.equal(args[0], ORG_B);
    assert.equal(args[1], '7');
    assert.deepEqual(args[3], { actorCuentaId: 'cuenta-1', rol: 'operador' });
  });
  test('cabeceras de rol del cliente no cambian la autorización', async () => {
    const r = await call('POST', `${P}/diagnosticos/3/anular`, ANULAR, { rol: 'operador', headers: { 'X-Rol': 'owner', 'X-Role': 'admin' } });
    assert.equal(r.status, 403);
    assert.deepEqual(r.json, { error: 'ROLE_FORBIDDEN' });
  });
  test('identidadEsperada distinta -> 409 antes del repositorio; igual -> se descarta y registra', async () => {
    const otra = await call('POST', `${P}/diagnosticos`, { ...DIAG, identidadEsperada: { cuentaId: 'otra', organizacionId: ORG_A } });
    assert.equal(otra.status, 409);
    assert.equal(otra.json.error, 'IDENTIDAD_NO_COINCIDE');
    assert.equal(llamadas.length, 0);
    const propia = await call('POST', `${P}/diagnosticos`, { ...DIAG, identidadEsperada: { cuentaId: 'cuenta-1', organizacionId: ORG_A } });
    assert.equal(propia.status, 201);
    assert.equal(llamadas[0].args[2].identidadEsperada, undefined);
  });
});

describe('matriz de permisos (lector solo lee; operador no anula ni gestiona catálogo)', () => {
  const casos = [
    ['POST', `${P}/diagnosticos`, DIAG, ['owner', 'admin', 'operador']],
    ['POST', `${P}/diagnosticos/3/cerrar`, { clientOperationId: OP_ID, resultado: 'RESUELTO', fecha: '2026-01-06' }, ['owner', 'admin', 'operador']],
    ['POST', `${P}/tratamientos/3/cerrar`, { clientOperationId: OP_ID, resultado: 'FINALIZADO', fecha: '2026-01-06' }, ['owner', 'admin', 'operador']],
    ['POST', `${P}/diagnosticos/3/anular`, ANULAR, ['owner', 'admin']],
    ['POST', `${P}/tratamientos/3/anular`, ANULAR, ['owner', 'admin']],
    ['POST', `${P}/aplicaciones/3/anular`, ANULAR, ['owner', 'admin']],
    ['POST', '/sanidad/productos', PRODUCTO, ['owner', 'admin']],
    ['PATCH', '/sanidad/productos/3', { fabricante: 'X', actualizadoEnEsperado: '2026-01-01T00:00:00Z' }, ['owner', 'admin']],
    ['GET', '/sanidad/productos', undefined, ['owner', 'admin', 'operador', 'lector']],
    ['GET', `${P}/aplicaciones`, undefined, ['owner', 'admin', 'operador', 'lector']],
  ];
  for (const [m, path, body, permitidos] of casos) {
    test(`${m} ${path}`, async () => {
      for (const rol of ['owner', 'admin', 'operador', 'lector']) {
        respuesta = m === 'GET' ? { animalId: '7', orden: 'ASCENDENTE', aplicaciones: [] } : null;
        const r = await call(m, path, body, { rol });
        if (permitidos.includes(rol)) assert.ok(r.status < 300, `${rol}: ${r.status} ${r.json?.error}`);
        else assert.deepEqual([r.status, r.json], [403, { error: 'ROLE_FORBIDDEN' }], rol);
      }
    });
  }
});

describe('contratos HTTP', () => {
  test('ids de ruta inválidos -> 400 sin tocar el repositorio', async () => {
    const casos = [
      ['GET', '/animales/abc/sanidad', undefined, 'INVALID_ANIMAL_ID'],
      ['POST', `${P}/diagnosticos/0/cerrar`, {}, 'INVALID_DIAGNOSTICO_ID'],
      ['POST', `${P}/tratamientos/x/anular`, ANULAR, 'INVALID_TRATAMIENTO_ID'],
      ['POST', `${P}/aplicaciones/-1/anular`, ANULAR, 'INVALID_APLICACION_ID'],
      ['PATCH', '/sanidad/productos/1e3', { fabricante: 'X' }, 'INVALID_PRODUCTO_ID'],
    ];
    for (const [m, path, body, code] of casos) {
      const r = await call(m, path, body);
      assert.equal(r.status, 400, path);
      assert.equal(r.json.error, code, path);
    }
    assert.equal(llamadas.length, 0);
  });
  test('alta 201; reintento idempotente 200; cierre/anulación 200; no-store', async () => {
    respuesta = { diagnostico: { diagnosticoId: '1' }, yaExistia: false };
    let r = await call('POST', `${P}/diagnosticos`, DIAG);
    assert.equal(r.status, 201);
    assert.equal(r.cache, 'no-store');
    respuesta = { diagnostico: { diagnosticoId: '1' }, yaExistia: true };
    r = await call('POST', `${P}/diagnosticos`, DIAG);
    assert.equal(r.status, 200);
    respuesta = { diagnostico: { diagnosticoId: '1' }, yaExistia: false };
    r = await call('POST', `${P}/diagnosticos/1/anular`, ANULAR);
    assert.equal(r.status, 200);
    assert.equal(llamadas.at(-1).args[2], '1');
  });
  test('GET animal invisible -> 404 ANIMAL_NOT_FOUND', async () => {
    respuesta = null;
    REPO_ANIMAL.obtenerSanidadAnimal = async () => null;
    try {
      const r = await call('GET', P);
      assert.deepEqual([r.status, r.json], [404, { error: 'ANIMAL_NOT_FOUND' }]);
    } finally {
      REPO_ANIMAL.obtenerSanidadAnimal = metodo('obtenerSanidadAnimal');
    }
  });
  test('GET por tipo pide solo esa parte', async () => {
    respuesta = { animalId: '7', orden: 'ASCENDENTE', tratamientos: [] };
    await call('GET', `${P}/tratamientos`);
    assert.deepEqual(llamadas[0].args[2], { partes: ['tratamientos'] });
  });
  test('errores semánticos del repositorio pasan con su status y code; sin stack', async () => {
    respuesta = Object.assign(new Error('Esta operación ya fue registrada con datos distintos.'), { status: 409, code: 'CLIENT_OPERATION_ID_REUSED' });
    const r = await call('POST', `${P}/diagnosticos`, DIAG);
    assert.equal(r.status, 409);
    assert.deepEqual(Object.keys(r.json).sort(), ['error', 'message']);
    assert.equal(r.json.error, 'CLIENT_OPERATION_ID_REUSED');
  });
  test('error no semántico -> 5xx genérico sin detalles internos', async () => {
    respuesta = new Error('relation "agx.sanidad_x" does not exist at character 42');
    const r = await call('POST', `${P}/diagnosticos`, DIAG);
    assert.ok(r.status >= 500);
    assert.doesNotMatch(JSON.stringify(r.json), /relation|character|agx\./);
  });
  test('PATCH tipo -> 400 PRODUCTO_TIPO_INMUTABLE', async () => {
    const r = await call('PATCH', '/sanidad/productos/3', { tipo: 'MEDICAMENTO', actualizadoEnEsperado: '2026-01-01T00:00:00Z' });
    assert.deepEqual([r.status, r.json.error], [400, 'PRODUCTO_TIPO_INMUTABLE']);
  });
});
