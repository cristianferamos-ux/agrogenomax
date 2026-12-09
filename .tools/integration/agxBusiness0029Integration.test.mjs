// FASE 6A.1 -- integración REAL de 0029 (sanidad) con el runner y las migraciones
// reales. Cluster PostGIS 16 desechable PROPIO (npm run test:agx-migrations-integration).
// Base A: 0000-0028 + fixtures de agx_app -> 0029 -> invariantes -> rollback bloqueado.
// Base B: 0000-0029 vacía -> rollback -> huella = 0028 -> reaplicación.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { main as migrate } from '../agx-migrate.mjs';
import { normalizeSql, sanitizedPgEnv, sha256 } from '../agx-migrate-lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BUSINESS = process.env.AGX_MIG_0029_BUSINESS_ADMIN_URL;
const skip = !BUSINESS ? 'AGX_MIG_0029_BUSINESS_ADMIN_URL no configurada' : false;
if (BUSINESS && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(BUSINESS).hostname)) {
  throw new Error('la integración de 0029 solo admite loopback');
}

const MIG = path.join(ROOT, 'db/agx-business/migrations');
const UP = '0029_sanidad_foundation.sql';
const UP_CHECKSUM = sha256(normalizeSql(fs.readFileSync(path.join(MIG, UP), 'utf8')));
const ROLLBACK_SQL = normalizeSql(fs.readFileSync(path.join(MIG, '0029_sanidad_foundation_rollback.sql'), 'utf8'));
const secrets = {
  AGX_0029_APP_PW: crypto.randomBytes(16).toString('hex'),
  AGX_0029_QR_PW: crypto.randomBytes(16).toString('hex'),
};
const VARS = ['--var', 'agx_app_password=AGX_0029_APP_PW', '--var', 'agx_qr_admin_password=AGX_0029_QR_PW'];
const uuid = () => crypto.randomUUID();
const hash = () => `v1:${crypto.randomBytes(32).toString('hex')}`;
const [ORG_A, ORG_B, ACTOR] = [uuid(), uuid(), uuid()];
const ANULACION = ['estado_registro', 'anulado_por', 'anulado_at', 'motivo_anulacion', 'anulacion_client_operation_id'];
const CIERRE = ['cierre_resultado', 'cierre_fecha', 'cierre_observaciones', 'cierre_por', 'cierre_at', 'cierre_client_operation_id'];
const TABLAS = {
  sanidad_productos: 'producto_id',
  sanidad_diagnosticos: 'diagnostico_id',
  sanidad_tratamientos: 'tratamiento_id',
  sanidad_aplicaciones: 'aplicacion_id',
};
const HECHOS = Object.keys(TABLAS).slice(1);
const CERRABLES = HECHOS.slice(0, 2);
const EDITABLES = ['nombre_comercial', 'principio_activo', 'concentracion', 'unidad', 'unidad_otra', 'presentacion', 'fabricante',
  'enfermedad_objetivo', 'retiro_leche_horas', 'retiro_carne_dias', 'estado', 'actualizado_por', 'updated_at'];

function dbUrl(admin, db, user = null, password = null) {
  const u = new URL(admin);
  u.pathname = `/${db}`;
  if (user) { u.username = user; u.password = password; }
  return u.toString();
}

async function withClient(url, fn) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

const q = (url, sql, params) => withClient(url, (c) => c.query(sql, params));

async function createDb(prefix) {
  const name = `${prefix}_${crypto.randomBytes(3).toString('hex')}_test`;
  await q(BUSINESS, `create database ${name}`);
  return name;
}

async function run(args, url) {
  const env = { ...process.env, ...secrets, AGX_0029_URL: url };
  await migrate([...args, '--target', 'business', '--url-env', 'AGX_0029_URL'], { env, log: () => {} });
}

async function rejectsWithCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.message);
    return true;
  });
}

/** Error de Postgres esperado: SQLSTATE y (opcional) texto/constraint. */
async function pgRejects(promise, sqlstate, { message, constraint } = {}) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, sqlstate, error.message);
    if (message) assert.match(error.message, message);
    if (constraint) assert.equal(error.constraint, constraint);
    return true;
  });
}

function fingerprint(url) {
  const u = new URL(url);
  const res = spawnSync(process.env.PSQL_BIN || 'psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', 'schemas=agx', '-f', path.join(ROOT, 'db/verify/schema_fingerprint.sql')], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: sanitizedPgEnv(process.env, { PGHOST: u.hostname, PGPORT: u.port, PGUSER: u.username, PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1), PGCLIENTENCODING: 'UTF8' }),
  });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.replace(/\r/g, '').trim();
}

async function ledger(url) {
  return (await q(url, 'select version, filename, checksum_sha256, kind from agx_meta.schema_migrations order by version')).rows;
}

/** Campos mínimos válidos por tabla; cada prueba solo sobrescribe lo que le interesa. */
function base(tabla, org, animal) {
  const comun = { organizacion_id: org, client_operation_id: uuid(), intent_hash: hash() };
  if (tabla === 'sanidad_productos') {
    return { ...comun, tipo: 'MEDICAMENTO', nombre_comercial: `Producto ${uuid()}`, creado_por: ACTOR, actualizado_por: ACTOR };
  }
  const hecho = { ...comun, animal_id: animal, responsable: 'Responsable ficticio', registrado_por: ACTOR };
  const dosis = { producto_nombre: 'Producto libre', dosis: 5.5, unidad: 'ML', via: 'SUBCUTANEA' };
  if (tabla === 'sanidad_diagnosticos') return { ...hecho, fecha_diagnostico: '2026-10-01', diagnostico: 'Mastitis' };
  if (tabla === 'sanidad_tratamientos') return { ...hecho, ...dosis, motivo: 'Mastitis', fecha_inicio: '2026-10-01' };
  return { ...hecho, ...dosis, tipo: 'MEDICAMENTO', fecha_aplicacion: '2026-10-01' };
}

async function insertar(c, tabla, fila) {
  const k = Object.keys(fila);
  const r = await c.query(
    `insert into agx.${tabla} (${k.join(', ')}) values (${k.map((_, i) => `$${i + 1}`).join(', ')}) returning ${TABLAS[tabla]}::text as id`,
    k.map((x) => fila[x]),
  );
  return r.rows[0].id;
}

async function actualizar(c, tabla, id, cambios) {
  const k = Object.keys(cambios);
  return c.query(`update agx.${tabla} set ${k.map((x, i) => `${x} = $${i + 2}`).join(', ')} where ${TABLAS[tabla]} = $1`, [id, ...k.map((x) => cambios[x])]);
}

const anulacion = (extra = {}) => ({
  estado_registro: 'ANULADO', anulado_por: ACTOR, anulado_at: '2026-11-01T10:00:00Z', motivo_anulacion: 'Error', anulacion_client_operation_id: uuid(), ...extra,
});
const cierre = (tabla, extra = {}) => ({
  cierre_resultado: tabla === 'sanidad_diagnosticos' ? 'RESUELTO' : 'FINALIZADO', cierre_fecha: '2026-10-05', cierre_por: ACTOR,
  cierre_at: '2026-10-05T10:00:00Z', cierre_client_operation_id: uuid(), ...extra,
});
const futuro = (minutos = 1) => new Date(Date.now() + minutos * 60_000);

describe('0029 sanidad (integración real)', { skip }, () => {
  let urlA;
  let appA;
  let antesFp;
  const ids = {};

  async function app(org, fn) {
    return withClient(appA, async (c) => {
      await c.query('begin');
      try {
        await c.query("select set_config('app.current_org_id', $1, true)", [org]);
        const out = await fn(c);
        await c.query('commit');
        return out;
      } catch (error) {
        await c.query('rollback');
        throw error;
      }
    });
  }
  /** agx_app inserta en la organización A (o la indicada). */
  const ins = (tabla, extra = {}, org = ORG_A) => app(org, (c) => insertar(c, tabla, { ...base(tabla, org, org === ORG_A ? ids.animalA : ids.animalB), ...extra }));
  const upd = (tabla, id, cambios, org = ORG_A) => app(org, (c) => actualizar(c, tabla, id, cambios));
  const root = (fn) => withClient(urlA, fn);
  const check = (tabla, extra, sufijo) => pgRejects(ins(tabla, extra), '23514', { constraint: `${tabla}_${sufijo}_check` });

  before(async () => {
    urlA = dbUrl(BUSINESS, await createDb('agx_0029a'));
    appA = dbUrl(BUSINESS, new URL(urlA).pathname.slice(1), 'agx_app', secrets.AGX_0029_APP_PW);
    await run(['up', '--fresh', '--to', '28', ...VARS], urlA);
    for (const [org, key] of [[ORG_A, 'A'], [ORG_B, 'B']]) {
      await app(org, async (c) => {
        const predio = (await c.query('insert into agx.predios (organizacion_id, nombre_predio) values ($1, $2) returning predio_id', [org, `Predio 0029 ${key}`])).rows[0].predio_id;
        for (const n of key === 'A' ? ['', '2'] : ['']) {
          ids[`animal${key}${n}`] = (await c.query(
            `insert into agx.animales (organizacion_id, predio_id, sexo, numero_visual, client_operation_id, creation_intent_hash)
             values ($1, $2, 'HEMBRA', $3, $4, $5) returning animal_id::text as id`, [org, predio, `${key}${n}-0029`, uuid(), hash()])).rows[0].id;
        }
      });
    }
    antesFp = fingerprint(urlA).split('\n');
  });

  test('upgrade 0028 -> 0029: ledger 29 -> 30; nada previo cambia', async () => {
    assert.equal((await ledger(urlA)).length, 29);
    await run(['up', '--version', '29'], urlA);
    const l = await ledger(urlA);
    assert.equal(l.length, 30);
    assert.deepEqual(l.at(-1), { version: 29, filename: UP, checksum_sha256: UP_CHECKSUM, kind: 'aplicada' });
    await rejectsWithCode(run(['up', '--version', '29'], urlA), 'AGX_MIGRATE_OUT_OF_ORDER');
    const despues = fingerprint(urlA).split('\n');
    const nuevas = new Set(despues);
    assert.deepEqual(antesFp.filter((x) => !nuevas.has(x)), [], 'ninguna línea previa desaparece ni cambia');
    const previas = new Set(antesFp);
    const agregadas = despues.filter((x) => !previas.has(x));
    assert.ok(agregadas.length > 0);
    assert.deepEqual(agregadas.filter((x) => !x.includes('sanidad_')), [], 'solo objetos sanidad_*');
  });

  test('cuatro tablas vacías (sin backfill) y sin tabla ni columna masiva', async () => {
    const { rows } = await q(urlA, "select tablename from pg_tables where schemaname = 'agx' and tablename like 'sanidad%' order by 1");
    assert.deepEqual(rows.map((r) => r.tablename), Object.keys(TABLAS).sort());
    for (const t of Object.keys(TABLAS)) assert.equal((await q(urlA, `select count(*)::int as n from agx.${t}`)).rows[0].n, 0);
    assert.equal((await q(urlA, "select count(*)::int as n from information_schema.columns where table_schema = 'agx' and column_name like '%masiva%' and table_name like 'sanidad%'")).rows[0].n, 0);
  });

  test('agx_app registra en las cuatro tablas, también sin producto del catálogo', async () => {
    ids.producto = await ins('sanidad_productos', { retiro_leche_horas: 72, retiro_carne_dias: 28 });
    ids.diagnostico = await ins('sanidad_diagnosticos');
    ids.tratamiento = await ins('sanidad_tratamientos', { diagnostico_id: ids.diagnostico, producto_id: ids.producto });
    const aplicacion = await ins('sanidad_aplicaciones', { tratamiento_id: ids.tratamiento, producto_id: ids.producto });
    const r = (await q(urlA, 'select estado_registro, retiro_leche_horas from agx.sanidad_aplicaciones where aplicacion_id = $1', [aplicacion])).rows[0];
    assert.deepEqual(r, { estado_registro: 'ACTIVO', retiro_leche_horas: null });
    await ins('sanidad_aplicaciones', { tipo: 'VACUNACION', enfermedad_objetivo: 'Enfermedad ficticia' });
  });

  test('vacunación: exige enfermedad, nombre, dosis, unidad, vía y fecha; no exige producto_id; no cuelga de tratamiento', async () => {
    const v = { tipo: 'VACUNACION', enfermedad_objetivo: 'X' };
    await check('sanidad_aplicaciones', { ...v, enfermedad_objetivo: null }, 'vacunacion');
    await check('sanidad_aplicaciones', { ...v, tratamiento_id: ids.tratamiento }, 'vacunacion');
    for (const col of ['producto_nombre', 'dosis', 'unidad', 'via', 'fecha_aplicacion']) {
      await pgRejects(ins('sanidad_aplicaciones', { ...v, [col]: null }), '23502');
    }
    await ins('sanidad_aplicaciones', { ...v, producto_id: ids.producto });
  });

  test('columnas obligatorias exactas en cada tabla', async () => {
    const req = {
      sanidad_productos: ['organizacion_id', 'tipo', 'nombre_comercial', 'estado', 'creado_por', 'actualizado_por', 'created_at', 'updated_at', 'client_operation_id', 'intent_hash'],
      sanidad_diagnosticos: ['fecha_diagnostico', 'diagnostico'],
      sanidad_tratamientos: ['motivo', 'producto_nombre', 'dosis', 'unidad', 'via', 'fecha_inicio'],
      sanidad_aplicaciones: ['tipo', 'producto_nombre', 'dosis', 'unidad', 'via', 'fecha_aplicacion'],
    };
    for (const t of HECHOS) req[t].push('organizacion_id', 'animal_id', 'responsable', 'registrado_por', 'registrado_at', 'client_operation_id', 'intent_hash', 'estado_registro');
    for (const [t, esperadas] of Object.entries(req)) {
      const { rows } = await q(urlA, "select column_name from information_schema.columns where table_schema = 'agx' and table_name = $1 and is_nullable = 'NO'", [t]);
      assert.deepEqual(rows.map((r) => r.column_name).sort(), [...esperadas, TABLAS[t]].sort(), t);
    }
  });

  test('CHECK de listas y OTRA', async () => {
    await check('sanidad_productos', { tipo: 'X' }, 'tipo');
    await check('sanidad_productos', { unidad: 'X' }, 'unidad');
    await check('sanidad_productos', { unidad: 'OTRA' }, 'unidad_otra');
    await check('sanidad_productos', { unidad_otra: 'frasco' }, 'unidad_otra');
    for (const tipo of ['VACUNA', 'MEDICAMENTO', 'OTRO']) await ins('sanidad_productos', { tipo });
    await check('sanidad_aplicaciones', { tipo: 'X' }, 'tipo');
    await check('sanidad_diagnosticos', { severidad: 'X' }, 'severidad');
    for (const severidad of ['LEVE', 'MODERADA', 'GRAVE']) await ins('sanidad_diagnosticos', { severidad });
    for (const t of ['sanidad_tratamientos', 'sanidad_aplicaciones']) {
      await check(t, { unidad: 'X' }, 'unidad');
      await check(t, { via: 'X' }, 'via');
      await check(t, { unidad: 'OTRA' }, 'unidad_otra');
      await check(t, { unidad_otra: 'frasco' }, 'unidad_otra');
      await check(t, { via: 'OTRA' }, 'via_otra');
      await check(t, { via_otra: 'x' }, 'via_otra');
      await ins(t, { unidad: 'OTRA', unidad_otra: 'frasco', via: 'OTRA', via_otra: 'x' });
      for (const unidad of ['ML', 'MG', 'G', 'UI', 'DOSIS', 'TABLETA', 'BOLO']) await ins(t, { unidad });
      for (const via of ['SUBCUTANEA', 'INTRAMUSCULAR', 'INTRAVENOSA', 'ORAL', 'TOPICA', 'INTRAMAMARIA', 'INTRAUTERINA', 'INTRANASAL', 'OCULAR']) await ins(t, { via });
    }
  });

  test('CHECK de cantidades y fechas (incluye NaN e infinito)', async () => {
    for (const t of ['sanidad_tratamientos', 'sanidad_aplicaciones']) {
      for (const dosis of [0, -1, 'NaN']) await check(t, { dosis }, 'dosis');
    }
    for (const v of [0, 8761]) await check('sanidad_tratamientos', { frecuencia_horas: v }, 'frecuencia');
    for (const v of [0, 3651]) await check('sanidad_tratamientos', { duracion_dias: v }, 'duracion');
    await ins('sanidad_tratamientos', { frecuencia_horas: 8760, duracion_dias: 3650 });
    for (const [t, col] of [['sanidad_diagnosticos', 'fecha_diagnostico'], ['sanidad_tratamientos', 'fecha_inicio'], ['sanidad_aplicaciones', 'fecha_aplicacion']]) {
      for (const f of ['1989-12-31', 'infinity']) await check(t, { [col]: f }, 'fecha');
      await ins(t, { [col]: '1990-01-01' });
    }
    for (const f of ['2026-10-01', 'infinity']) await check('sanidad_aplicaciones', { proxima_dosis: f }, 'proxima_dosis');
    await ins('sanidad_aplicaciones', { proxima_dosis: '2026-10-02', fecha_vencimiento_producto: '2027-01-01', hora_aplicacion: '08:30' });
    for (const f of ['1989-12-31', 'infinity']) await check('sanidad_aplicaciones', { fecha_vencimiento_producto: f }, 'vencimiento');
    await check('sanidad_productos', { updated_at: 'infinity' }, 'updated_at');
  });

  test('CHECK de textos: ninguno vacío o en blanco; límites; hash', async () => {
    const fuera = new Set(['tipo', 'estado', 'severidad', 'unidad', 'via', 'intent_hash', 'estado_registro', 'motivo_anulacion',
      'cierre_resultado', 'cierre_observaciones', 'retiro_leche_origen', 'retiro_carne_origen']);
    for (const t of Object.keys(TABLAS)) {
      const { rows } = await q(urlA, `select column_name from information_schema.columns where table_schema = 'agx' and table_name = $1
        and data_type in ('text', 'character varying')`, [t]);
      for (const { column_name: col } of rows.filter((r) => !fuera.has(r.column_name))) {
        for (const vacio of ['', ' \t\n']) {
          const extra = { [col]: vacio };
          if (col === 'unidad_otra') extra.unidad = 'OTRA';
          if (col === 'via_otra') extra.via = 'OTRA';
          await check(t, extra, 'textos');
        }
      }
      for (const h of ['v1:abc', `v2:${'a'.repeat(64)}`, `v1:${'A'.repeat(64)}`]) await check(t, { intent_hash: h }, 'intent_hash');
    }
    for (const t of HECHOS) {
      await check(t, { observaciones: 'x'.repeat(501) }, 'observaciones');
      await ins(t, { observaciones: 'x'.repeat(500) });
    }
    await check('sanidad_diagnosticos', { sintomas: 'x'.repeat(1001) }, 'sintomas');
    await ins('sanidad_diagnosticos', { sintomas: 'x'.repeat(1000) });
  });

  test('retiro: NULL (desconocido) y 0 (sin retiro declarado) son distintos y ambos válidos', async () => {
    const id = await ins('sanidad_aplicaciones', { retiro_leche_horas: 0, retiro_leche_origen: 'MANUAL' });
    const r = (await q(urlA, 'select retiro_leche_horas as l, retiro_carne_dias as c, retiro_carne_origen as o from agx.sanidad_aplicaciones where aplicacion_id = $1', [id])).rows[0];
    assert.deepEqual(r, { l: 0, c: null, o: null });
    for (const [k, col, max] of [['leche', 'retiro_leche_horas', 8760], ['carne', 'retiro_carne_dias', 3650]]) {
      const origen = `retiro_${k}_origen`;
      await check('sanidad_aplicaciones', { [col]: 0 }, `retiro_${k}_origen`);
      await check('sanidad_aplicaciones', { [origen]: 'MANUAL' }, `retiro_${k}_origen`);
      await check('sanidad_aplicaciones', { [col]: 1, [origen]: 'X' }, `retiro_${k}_origen`);
      for (const v of [-1, max + 1]) {
        await check('sanidad_aplicaciones', { [col]: v, [origen]: 'MANUAL' }, 'retiro_rango');
        await check('sanidad_aplicaciones', { producto_id: ids.producto, retiro_ajuste_motivo: 'x', [`${col}_producto`]: v }, 'retiro_rango');
        await check('sanidad_productos', { [col]: v }, 'retiro_rango');
      }
      await ins('sanidad_aplicaciones', { [col]: max, [origen]: 'PROFESIONAL' });
    }
  });

  test('retiro: producto libre nunca admite origen PRODUCTO ni snapshot; con producto exige coincidencia', async () => {
    for (const [k, col] of [['leche', 'retiro_leche_horas'], ['carne', 'retiro_carne_dias']]) {
      const origen = `retiro_${k}_origen`;
      const snap = `${col}_producto`;
      const p = { producto_id: ids.producto };
      await check('sanidad_aplicaciones', { [col]: 5, [origen]: 'PRODUCTO' }, `retiro_${k}_origen`);
      await check('sanidad_aplicaciones', { [snap]: 5, retiro_ajuste_motivo: 'x' }, 'retiro_snapshot');
      for (const o of ['MANUAL', 'PROFESIONAL']) await ins('sanidad_aplicaciones', { [col]: 5, [origen]: o });
      await check('sanidad_aplicaciones', { ...p, [col]: 5, [origen]: 'PRODUCTO' }, `retiro_${k}_origen`);
      await check('sanidad_aplicaciones', { ...p, [col]: 5, [snap]: 6, [origen]: 'PRODUCTO', retiro_ajuste_motivo: 'x' }, `retiro_${k}_origen`);
      for (const v of [0, 5]) await ins('sanidad_aplicaciones', { ...p, [col]: v, [snap]: v, [origen]: 'PRODUCTO' });
      // Apartarse del catálogo (otro valor o desconocido) exige motivo.
      await check('sanidad_aplicaciones', { ...p, [col]: 5, [snap]: 6, [origen]: 'MANUAL' }, 'retiro_ajuste');
      await check('sanidad_aplicaciones', { ...p, [snap]: 6 }, 'retiro_ajuste');
      await ins('sanidad_aplicaciones', { ...p, [col]: 5, [snap]: 6, [origen]: 'PROFESIONAL', retiro_ajuste_motivo: 'Indicación' });
      await ins('sanidad_aplicaciones', { ...p, [snap]: 6, retiro_ajuste_motivo: 'Sin dato fiable' });
      // Sin dato en el catálogo no hay ajuste que justificar.
      await ins('sanidad_aplicaciones', { ...p, [col]: 5, [origen]: 'MANUAL' });
    }
  });

  test('snapshot: editar y archivar el producto no altera la aplicación', async () => {
    const id = await ins('sanidad_aplicaciones', { producto_id: ids.producto, producto_nombre: 'Nombre original', retiro_leche_horas: 72, retiro_leche_horas_producto: 72, retiro_leche_origen: 'PRODUCTO' });
    const leer = async () => (await q(urlA, 'select to_jsonb(a) as j from agx.sanidad_aplicaciones a where aplicacion_id = $1', [id])).rows[0].j;
    const antes = await leer();
    await upd('sanidad_productos', ids.producto, { nombre_comercial: 'Otro nombre', retiro_leche_horas: 1, estado: 'ARCHIVADO', updated_at: futuro() });
    assert.deepEqual(await leer(), antes);
  });

  test('catálogo normalizado: equivalentes ACTIVO rechazados', async () => {
    const dup = (extra) => pgRejects(ins('sanidad_productos', extra), '23505', { constraint: 'sanidad_productos_activo_normalizado_key' });
    ids.iver = await ins('sanidad_productos', { nombre_comercial: 'Ivermectina' }); // concentración y presentación NULL
    await dup({ nombre_comercial: ' ivermectina ' });
    await dup({ nombre_comercial: 'IVERMECTINA' });
    await dup({ nombre_comercial: '\tIvermectina\n' });
    await ins('sanidad_productos', { nombre_comercial: 'Ivermectina', concentracion: '1 %' });
    await dup({ nombre_comercial: 'ivermectina', concentracion: ' 1  % ' }); // presentación NULL vs NULL
    await ins('sanidad_productos', { nombre_comercial: 'Ivermectina', presentacion: 'Frasco 50 ml' });
    await dup({ nombre_comercial: 'ivermectina', presentacion: 'FRASCO  50 ML' }); // concentración NULL vs NULL
    await ins('sanidad_productos', { nombre_comercial: 'Ivermectina', concentracion: '1 %', presentacion: 'Frasco 50 ml' });
    await ins('sanidad_productos', { nombre_comercial: 'Ivermectina', tipo: 'OTRO' });
  });

  test('catálogo: otra organización permitida; ARCHIVADO + nuevo ACTIVO permitido; reactivar duplicado rechazado', async () => {
    await ins('sanidad_productos', { nombre_comercial: 'Ivermectina' }, ORG_B);
    await upd('sanidad_productos', ids.iver, { estado: 'ARCHIVADO', updated_at: futuro(1) });
    await ins('sanidad_productos', { nombre_comercial: 'Ivermectina' });
    await pgRejects(upd('sanidad_productos', ids.iver, { estado: 'ACTIVO', updated_at: futuro(2) }), '23505', { constraint: 'sanidad_productos_activo_normalizado_key' });
  });

  test('guard del catálogo: nace ACTIVO, identidad inmutable, updated_at avanza, estado válido (superusuario)', async () => {
    const t = 'sanidad_productos';
    const id = await ins(t);
    await root(async (c) => {
      await pgRejects(insertar(c, t, { ...base(t, ORG_A), estado: 'ARCHIVADO' }), '23514', { message: /se registra ACTIVO/ });
      for (const [col, v] of [['producto_id', 999999], ['organizacion_id', ORG_B], ['tipo', 'VACUNA'], ['creado_por', uuid()], ['created_at', '2020-01-01'], ['client_operation_id', uuid()], ['intent_hash', hash()]]) {
        await pgRejects(actualizar(c, t, id, { [col]: v, updated_at: futuro() }), '23514', { message: /inmutables/ });
      }
      await pgRejects(actualizar(c, t, id, { fabricante: 'x' }), '23514', { message: /debe avanzar/ });
      await pgRejects(actualizar(c, t, id, { estado: 'X', updated_at: futuro() }), '23514', { constraint: 'sanidad_productos_estado_check' });
    });
  });

  test('tipo inmutable: cualquier cambio rechazado por el guard (superusuario) y sin grant para agx_app', async () => {
    const t = 'sanidad_productos';
    const tipos = ['VACUNA', 'MEDICAMENTO', 'OTRO'];
    await root(async (c) => {
      for (const desde of tipos) {
        const id = await ins(t, { tipo: desde, ...(desde === 'VACUNA' ? { enfermedad_objetivo: 'X' } : {}) });
        for (const hacia of tipos.filter((x) => x !== desde)) {
          await pgRejects(actualizar(c, t, id, { tipo: hacia, updated_at: futuro() }), '23514', { message: /tipo y origen del producto son inmutables/ });
        }
        assert.equal((await q(urlA, `select tipo from agx.${t} where producto_id = $1`, [id])).rows[0].tipo, desde);
      }
    });
    const vacuna = await ins(t, { tipo: 'VACUNA' });
    await pgRejects(upd(t, vacuna, { tipo: 'MEDICAMENTO', updated_at: futuro() }), '42501');
    const medicamento = await ins(t, { tipo: 'MEDICAMENTO' });
    await pgRejects(upd(t, medicamento, { tipo: 'OTRO', updated_at: futuro() }), '42501');
  });

  test('catálogo editable: nombre, retiro y fabricante si updated_at avanza; archivar y crear el tipo correcto; snapshots intactos', async () => {
    const t = 'sanidad_productos';
    const mal = await ins(t, { tipo: 'MEDICAMENTO', nombre_comercial: 'Vacuna mal clasificada', retiro_leche_horas: 48, retiro_carne_dias: 10, fabricante: 'Lab A' });
    const apl = await ins('sanidad_aplicaciones', {
      producto_id: mal, producto_nombre: 'Vacuna mal clasificada', fabricante: 'Lab A',
      retiro_leche_horas: 48, retiro_leche_horas_producto: 48, retiro_leche_origen: 'PRODUCTO',
      retiro_carne_dias: 10, retiro_carne_dias_producto: 10, retiro_carne_origen: 'PRODUCTO',
    });
    const leerApl = async () => (await q(urlA, 'select to_jsonb(a) as j from agx.sanidad_aplicaciones a where aplicacion_id = $1', [apl])).rows[0].j;
    const antes = await leerApl();
    const editado = { nombre_comercial: 'Vacuna mal clasificada (corregida)', retiro_leche_horas: 0, retiro_carne_dias: 21, fabricante: 'Lab B', actualizado_por: uuid() };
    await pgRejects(upd(t, mal, editado), '23514', { message: /debe avanzar/ });
    assert.equal((await upd(t, mal, { ...editado, updated_at: futuro(1) })).rowCount, 1);
    const p = (await q(urlA, `select nombre_comercial, retiro_leche_horas, retiro_carne_dias, fabricante, tipo from agx.${t} where producto_id = $1`, [mal])).rows[0];
    assert.deepEqual(p, { nombre_comercial: editado.nombre_comercial, retiro_leche_horas: 0, retiro_carne_dias: 21, fabricante: 'Lab B', tipo: 'MEDICAMENTO' });
    assert.equal((await upd(t, mal, { estado: 'ARCHIVADO', updated_at: futuro(2) })).rowCount, 1);
    const correcto = await ins(t, { tipo: 'VACUNA', nombre_comercial: 'Vacuna mal clasificada (corregida)', enfermedad_objetivo: 'Enfermedad ficticia' });
    const filas = (await q(urlA, `select producto_id::text as id, tipo, estado from agx.${t} where producto_id in ($1, $2) order by producto_id`, [mal, correcto])).rows;
    assert.deepEqual(filas, [{ id: mal, tipo: 'MEDICAMENTO', estado: 'ARCHIVADO' }, { id: correcto, tipo: 'VACUNA', estado: 'ACTIVO' }]);
    assert.deepEqual(await leerApl(), antes);
  });

  for (const t of Object.keys(TABLAS)) {
    test(`${t}: DELETE falla incluso como superusuario; agx_app sin DELETE ni TRUNCATE`, async () => {
      const id = await ins(t);
      await pgRejects(q(urlA, `delete from agx.${t} where ${TABLAS[t]} = $1`, [id]), '23514', { message: /no admite DELETE/ });
      await pgRejects(app(ORG_A, (c) => c.query(`delete from agx.${t}`)), '42501');
      await pgRejects(app(ORG_A, (c) => c.query(`truncate agx.${t}`)), '42501');
    });

    test(`${t}: grants exactos, RLS ENABLE + FORCE, dueño y secuencia`, async () => {
      const r = (await q(urlA, `select relrowsecurity as e, relforcerowsecurity as f, pg_get_userbyid(relowner) as o from pg_class where oid = 'agx.${t}'::regclass`)).rows[0];
      assert.deepEqual(r, { e: true, f: true, o: 'agx_owner' });
      const pol = (await q(urlA, "select policyname, cmd, qual, with_check from pg_policies where schemaname = 'agx' and tablename = $1", [t])).rows;
      assert.equal(pol.length, 1);
      assert.equal(pol[0].policyname, `${t}_tenant_isolation`);
      assert.equal(pol[0].cmd, 'ALL');
      assert.match(pol[0].qual, /app\.current_org_id/);
      assert.equal(pol[0].qual, pol[0].with_check);
      const tab = (await q(urlA, "select grantee, privilege_type as p from information_schema.table_privileges where table_schema = 'agx' and table_name = $1 and grantee <> 'agx_owner' order by 1, 2", [t])).rows;
      assert.deepEqual(tab, [{ grantee: 'agx_app', p: 'INSERT' }, { grantee: 'agx_app', p: 'SELECT' }]);
      const cols = (await q(urlA, "select column_name from information_schema.column_privileges where table_schema = 'agx' and table_name = $1 and grantee = 'agx_app' and privilege_type = 'UPDATE'", [t])).rows.map((x) => x.column_name);
      let esperadas = EDITABLES;
      if (t !== 'sanidad_productos') esperadas = CERRABLES.includes(t) ? [...ANULACION, ...CIERRE] : ANULACION;
      assert.deepEqual(cols.sort(), [...esperadas].sort());
      const s = (await q(urlA, `select pg_get_userbyid(relowner) as o, has_sequence_privilege('agx_app', oid, 'USAGE') as u,
        has_sequence_privilege('agx_app', oid, 'SELECT') as s, has_sequence_privilege('agx_app', oid, 'UPDATE') as w
        from pg_class where oid = 'agx.${t}_${TABLAS[t]}_seq'::regclass`)).rows[0];
      assert.deepEqual(s, { o: 'agx_owner', u: true, s: true, w: false });
      const fn = (await q(urlA, `select pg_get_userbyid(proowner) as o, prosecdef as d from pg_proc where oid = 'agx.fn_${t}_guard'::regproc`)).rows[0];
      assert.deepEqual(fn, { o: 'agx_owner', d: false });
    });

    test(`${t}: tenant -- otra organización no lee, escribe ni inserta; sin organización no ve nada`, async () => {
      const id = await ins(t);
      const contar = (c) => c.query(`select 1 from agx.${t} where ${TABLAS[t]} = $1`, [id]);
      assert.equal((await app(ORG_A, contar)).rowCount, 1);
      assert.equal((await app(ORG_B, contar)).rowCount, 0);
      assert.equal((await withClient(appA, contar)).rowCount, 0);
      const cambio = t === 'sanidad_productos' ? { fabricante: 'x', updated_at: futuro() } : anulacion();
      assert.equal((await upd(t, id, cambio, ORG_B)).rowCount, 0);
      await pgRejects(app(ORG_B, (c) => insertar(c, t, base(t, ORG_A, ids.animalA))), '42501', { message: /row-level security/ });
    });

    test(`${t}: client_operation_id único por organización; otra organización independiente`, async () => {
      const op = uuid();
      await ins(t, { client_operation_id: op });
      await pgRejects(ins(t, { client_operation_id: op }), '23505', { constraint: `${t}_org_client_operation_key` });
      await ins(t, { client_operation_id: op }, ORG_B);
    });
  }

  for (const t of HECHOS) {
    test(`${t}: nace ACTIVO; anular es terminal (superusuario)`, async () => {
      const id = await ins(t);
      await root(async (c) => {
        await pgRejects(insertar(c, t, { ...base(t, ORG_A, ids.animalA), ...anulacion() }), '23514', { message: /nace ACTIVO/ });
        assert.equal((await upd(t, id, anulacion())).rowCount, 1);
        await pgRejects(actualizar(c, t, id, { estado_registro: 'ACTIVO', anulado_por: null, anulado_at: null, motivo_anulacion: null, anulacion_client_operation_id: null }), '23514', { message: /ANULADO es inmutable/ });
        await pgRejects(actualizar(c, t, id, { motivo_anulacion: 'Otro' }), '23514', { message: /ANULADO es inmutable/ });
      });
    });

    test(`${t}: anulación incompleta, en blanco o > 500 falla; ACTIVO con datos de anulación falla`, async () => {
      const id = await ins(t);
      const consistencia = { constraint: `${t}_anulacion_consistency_check` };
      for (const col of ANULACION.slice(1)) await pgRejects(upd(t, id, anulacion({ [col]: null })), '23514', consistencia);
      for (const m of ['', ' \t', 'x'.repeat(501)]) await pgRejects(upd(t, id, anulacion({ motivo_anulacion: m })), '23514', consistencia);
      await pgRejects(ins(t, { motivo_anulacion: 'x' }), '23514', consistencia);
      await upd(t, id, anulacion({ motivo_anulacion: 'x'.repeat(500) }));
    });

    test(`${t}: anulacion_client_operation_id único parcial por organización`, async () => {
      const op = uuid();
      await upd(t, await ins(t), anulacion({ anulacion_client_operation_id: op }));
      const otro = await ins(t);
      await pgRejects(upd(t, otro, anulacion({ anulacion_client_operation_id: op })), '23505', { constraint: `${t}_org_anulacion_operation_key` });
      await upd(t, await ins(t, {}, ORG_B), anulacion({ anulacion_client_operation_id: op }), ORG_B);
    });

    test(`${t}: cada columna de contenido es inmutable (superusuario, también al anular o cerrar)`, async () => {
      const id = await ins(t);
      const mutables = new Set([...ANULACION, ...CIERRE]);
      const { rows } = await q(urlA, "select column_name as c, data_type as d from information_schema.columns where table_schema = 'agx' and table_name = $1", [t]);
      const valor = { bigint: 987654, uuid: uuid(), date: '2020-02-02', integer: 77, numeric: 77, text: 'CAMBIO', 'character varying': 'CAMBIO', 'timestamp with time zone': '2020-02-02', 'time without time zone': '03:03' };
      const contenido = rows.filter((r) => !mutables.has(r.c));
      assert.ok(contenido.length >= 14);
      await root(async (c) => {
        for (const r of contenido) {
          assert.ok(valor[r.d] !== undefined, r.d);
          const variantes = [{}, anulacion(), ...(CERRABLES.includes(t) ? [cierre(t)] : [])];
          for (const v of variantes) await pgRejects(actualizar(c, t, id, { ...v, [r.c]: valor[r.d] }), '23514', { message: /contenido es inmutable/ });
        }
      });
      await pgRejects(upd(t, id, { responsable: 'x' }), '42501');
    });

    test(`${t}: FK de animal -- organización ajena e inexistente rechazadas (superusuario)`, async () => {
      await root(async (c) => {
        for (const animal of [ids.animalB, 99999999]) {
          await pgRejects(insertar(c, t, base(t, ORG_A, animal)), '23503', { constraint: `${t}_animal_organizacion_fkey` });
        }
      });
    });
  }

  for (const t of CERRABLES) {
    test(`${t}: nace sin cierre; cierre único; cerrar y luego anular conserva el cierre`, async () => {
      await root((c) => pgRejects(insertar(c, t, { ...base(t, ORG_A, ids.animalA), ...cierre(t) }), '23514', { message: /nace sin cierre/ }));
      const id = await ins(t);
      await root((c) => pgRejects(actualizar(c, t, id, { ...cierre(t), ...anulacion() }), '23514', { message: /operaciones distintas/ }));
      const op = uuid();
      assert.equal((await upd(t, id, cierre(t, { cierre_client_operation_id: op }))).rowCount, 1);
      await root(async (c) => {
        await pgRejects(actualizar(c, t, id, { cierre_observaciones: 'x' }), '23514', { message: /cierre es único/ });
        await pgRejects(actualizar(c, t, id, Object.fromEntries(CIERRE.map((k) => [k, null]))), '23514', { message: /cierre es único/ });
        await pgRejects(actualizar(c, t, id, { ...anulacion(), cierre_fecha: '2026-10-06' }), '23514', { message: /cierre es único/ });
      });
      await upd(t, id, anulacion());
      const r = (await q(urlA, `select estado_registro as e, cierre_client_operation_id as op, cierre_resultado is not null as c from agx.${t} where ${TABLAS[t]} = $1`, [id])).rows[0];
      assert.deepEqual(r, { e: 'ANULADO', op, c: true });
      await root((c) => pgRejects(actualizar(c, t, id, { cierre_observaciones: 'x' }), '23514', { message: /ANULADO es inmutable/ }));
      const sinCierre = await ins(t);
      await upd(t, sinCierre, anulacion());
      await pgRejects(upd(t, sinCierre, cierre(t)), '23514', { message: /ANULADO es inmutable/ });
    });

    test(`${t}: CHECK de cierre y cierre_client_operation_id único parcial`, async () => {
      const id = await ins(t);
      const malo = (extra, sufijo) => pgRejects(upd(t, id, cierre(t, extra)), '23514', { constraint: `${t}_${sufijo}_check` });
      for (const col of ['cierre_resultado', 'cierre_fecha', 'cierre_por', 'cierre_at', 'cierre_client_operation_id']) await malo({ [col]: null }, 'cierre_consistency');
      for (const o of ['', ' \t', 'x'.repeat(501)]) await malo({ cierre_observaciones: o }, 'cierre_consistency');
      await malo({ cierre_resultado: 'X' }, 'cierre_resultado');
      for (const f of ['2026-09-30', 'infinity']) await malo({ cierre_fecha: f }, 'cierre_fecha');
      const op = uuid();
      await upd(t, id, cierre(t, { cierre_fecha: '2026-10-01', cierre_observaciones: 'ok', cierre_client_operation_id: op }));
      const otro = await ins(t);
      await pgRejects(upd(t, otro, cierre(t, { cierre_client_operation_id: op })), '23505', { constraint: `${t}_org_cierre_operation_key` });
      await upd(t, await ins(t, {}, ORG_B), cierre(t, { cierre_client_operation_id: op }), ORG_B);
      await pgRejects(upd(t, otro, { estado_registro: 'ACTIVO' }), '23514', { message: /solo se admite cerrar una vez o anular/ });
      const resultados = t === 'sanidad_diagnosticos' ? ['RESUELTO', 'CRONICO', 'DESCARTADO', 'OTRO'] : ['FINALIZADO', 'SUSPENDIDO'];
      for (const r of resultados) await upd(t, await ins(t), cierre(t, { cierre_resultado: r, cierre_observaciones: 'x' }));
    });
  }

  test('SUSPENDIDO exige observación; aplicación ACTIVO -> ACTIVO falla', async () => {
    const trat = await ins('sanidad_tratamientos');
    await pgRejects(upd('sanidad_tratamientos', trat, cierre('sanidad_tratamientos', { cierre_resultado: 'SUSPENDIDO' })), '23514', { constraint: 'sanidad_tratamientos_suspendido_check' });
    const apl = await ins('sanidad_aplicaciones');
    await pgRejects(upd('sanidad_aplicaciones', apl, { estado_registro: 'ACTIVO' }), '23514', { message: /ACTIVO -> ANULADO/ });
  });

  test('FK de dependencias: otro animal, otra organización e inexistente rechazados (superusuario)', async () => {
    const diag2 = await ins('sanidad_diagnosticos', { animal_id: ids.animalA2 });
    const trat2 = await ins('sanidad_tratamientos', { animal_id: ids.animalA2 });
    const diagB = await ins('sanidad_diagnosticos', {}, ORG_B);
    const tratB = await ins('sanidad_tratamientos', {}, ORG_B);
    const prodB = await ins('sanidad_productos', {}, ORG_B);
    await root(async (c) => {
      const mal = (t, extra, fk) => pgRejects(insertar(c, t, { ...base(t, ORG_A, ids.animalA), ...extra }), '23503', { constraint: `${t}_${fk}_fkey` });
      for (const id of [diag2, diagB, 99999999]) await mal('sanidad_tratamientos', { diagnostico_id: id }, 'diagnostico');
      for (const id of [trat2, tratB, 99999999]) await mal('sanidad_aplicaciones', { tratamiento_id: id }, 'tratamiento');
      for (const id of [prodB, 99999999]) {
        await mal('sanidad_tratamientos', { producto_id: id }, 'producto');
        await mal('sanidad_aplicaciones', { producto_id: id }, 'producto');
      }
    });
  });

  test('índices exactos de 0029', async () => {
    const { rows } = await q(urlA, "select indexname from pg_indexes where schemaname = 'agx' and tablename like 'sanidad%'");
    assert.deepEqual(rows.map((r) => r.indexname).sort(), [
      ...Object.keys(TABLAS).map((t) => `${t}_pkey`),
      ...Object.keys(TABLAS).map((t) => `${t}_org_client_operation_key`),
      ...HECHOS.map((t) => `${t}_id_animal_org_unique`),
      ...HECHOS.map((t) => `${t}_org_anulacion_operation_key`),
      ...HECHOS.map((t) => `${t}_animal_fecha_idx`),
      ...CERRABLES.map((t) => `${t}_org_cierre_operation_key`),
      'sanidad_productos_id_org_unique', 'sanidad_productos_activo_normalizado_key', 'sanidad_productos_org_updated_idx',
      'sanidad_tratamientos_en_curso_idx', 'sanidad_tratamientos_diagnostico_idx',
      'sanidad_aplicaciones_tratamiento_idx', 'sanidad_aplicaciones_proxima_dosis_idx', 'sanidad_aplicaciones_retiro_idx',
    ].sort());
  });

  describe('rollback', () => {
    let urlB;
    let urlRef;
    before(async () => {
      urlRef = dbUrl(BUSINESS, await createDb('agx_0029ref'));
      urlB = dbUrl(BUSINESS, await createDb('agx_0029b'));
      await run(['up', '--fresh', '--to', '28', ...VARS], urlRef);
      await run(['up', '--fresh', '--to', '29', ...VARS], urlB);
    });

    for (const t of Object.keys(TABLAS)) {
      test(`una sola fila en ${t} bloquea el rollback (runner y SQL); nada cambia`, async () => {
        const url = dbUrl(BUSINESS, await createDb('agx_0029r'));
        await run(['up', '--fresh', '--to', '29', ...VARS], url);
        await withClient(url, async (c) => {
          const predio = (await c.query("insert into agx.predios (organizacion_id, nombre_predio) values ($1, 'P') returning predio_id", [ORG_A])).rows[0].predio_id;
          const animal = (await c.query(`insert into agx.animales (organizacion_id, predio_id, sexo, numero_visual, client_operation_id, creation_intent_hash)
            values ($1, $2, 'HEMBRA', 'R', $3, $4) returning animal_id`, [ORG_A, predio, uuid(), hash()])).rows[0].animal_id;
          await insertar(c, t, base(t, ORG_A, animal));
          await c.query('begin');
          await pgRejects(c.query(ROLLBACK_SQL), 'P0001', { message: /forward-only/ });
          await c.query('rollback');
        });
        await rejectsWithCode(run(['rollback', '--version', '29', '--confirm-rollback', '29'], url), 'AGX_MIGRATE_ROLLBACK_PRECONDITION');
        assert.equal((await ledger(url)).length, 30);
        assert.equal((await q(url, `select count(*)::int as n from agx.${t}`)).rows[0].n, 1);
      });
    }

    test('rollback vacío deja el esquema idéntico a 0028; se puede reaplicar', async () => {
      const con29 = fingerprint(urlB);
      await run(['rollback', '--version', '29', '--confirm-rollback', '29'], urlB);
      assert.equal((await ledger(urlB)).length, 29);
      assert.equal(fingerprint(urlB), fingerprint(urlRef));
      await run(['up', '--version', '29'], urlB);
      assert.equal((await ledger(urlB)).at(-1).checksum_sha256, UP_CHECKSUM);
      assert.equal(fingerprint(urlB), con29);
      assert.equal(fingerprint(urlA), con29, 'upgrade y construcción desde cero producen el mismo esquema');
    });
  });
});
