// FASE 6A.1 -- política de contenido de 0029 (sin base de datos). La integración
// (agxBusiness0029Integration) ejercita el contrato en PostgreSQL real.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TARGETS, auditMigration, destructiveTargets, listMigrations, normalizeSql, psqlVariables, sha256 } from '../agx-migrate-lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DIR = path.join(ROOT, TARGETS.business.dir);
const UP = '0029_sanidad_foundation.sql';
const DOWN = '0029_sanidad_foundation_rollback.sql';
const read = (f) => normalizeSql(fs.readFileSync(path.join(DIR, f), 'utf8'));
const TABLAS = ['agx.sanidad_aplicaciones', 'agx.sanidad_diagnosticos', 'agx.sanidad_productos', 'agx.sanidad_tratamientos'];

test('0029: versión exacta tras 0028, con rollback', () => {
  const m = listMigrations(DIR, 'business').find((x) => x.version === 29);
  assert.equal(m?.filename, UP);
  assert.equal(m.rollback?.filename, DOWN);
});

test('0029 y su rollback: SQL puro, sin variables ni control de transacción', () => {
  for (const f of [UP, DOWN]) {
    const content = read(f);
    assert.equal(content.includes(String.fromCharCode(92)), false, `${f} contiene barra invertida`);
    assert.deepEqual(psqlVariables(content), []);
    assert.deepEqual(auditMigration({ content, filename: f, checksum: sha256(content), target: 'business' }).metas, []);
    assert.doesNotMatch(content, /agx_migrate_/i);
  }
});

test('0029: exactamente cuatro tablas; nada masivo, sin backfill ni cambios a tablas previas', () => {
  const sql = read(UP);
  const codigo = sql.replace(/^\s*--.*$/gm, '');
  assert.deepEqual([...codigo.matchAll(/create table (agx\.[a-z_]+)/g)].map((m) => m[1]).sort(), TABLAS);
  assert.doesNotMatch(codigo, /masiva/i);
  assert.doesNotMatch(codigo, /insert into|\bdrop\b|on delete|security definer/i);
  assert.ok([...codigo.matchAll(/alter table (agx\.[a-z_]+)/g)].every((m) => TABLAS.includes(m[1])));
  assert.deepEqual([...new Set([...codigo.matchAll(/references (agx\.[a-z_]+)/g)].map((m) => m[1]))].sort(),
    ['agx.animales', 'agx.sanidad_diagnosticos', 'agx.sanidad_productos', 'agx.sanidad_tratamientos']);
  assert.doesNotMatch(codigo, /grant[^;]*(delete|truncate|all privileges)/i);
  assert.match(sql, /FORWARD-ONLY EN PRODUCCIÓN/);
});

test('0029: sanidad_productos.tipo es inmutable (guard) y no se concede UPDATE sobre él', () => {
  const sql = read(UP);
  const grant = /grant update \(([^)]*)\) on agx\.sanidad_productos to agx_app;/.exec(sql);
  assert.ok(grant, 'grant de catálogo presente');
  const cols = grant[1].split(',').map((c) => c.trim());
  assert.deepEqual(cols, ['nombre_comercial', 'principio_activo', 'concentracion', 'unidad', 'unidad_otra', 'presentacion', 'fabricante',
    'enfermedad_objetivo', 'retiro_leche_horas', 'retiro_carne_dias', 'estado', 'actualizado_por', 'updated_at']);
  for (const lado of ['new', 'old']) {
    assert.match(sql, new RegExp(`row\\(${lado}\\.producto_id, ${lado}\\.organizacion_id, ${lado}\\.tipo, ${lado}\\.creado_por, ${lado}\\.created_at,\\s+${lado}\\.client_operation_id, ${lado}\\.intent_hash\\)`));
  }
});

test('rollback 0029: precondicionado sobre las cuatro tablas y sin cascade', () => {
  assert.deepEqual(destructiveTargets(read(DOWN)), { tables: TABLAS, columns: [] });
  assert.doesNotMatch(read(DOWN), /cascade/i);
  for (const t of TABLAS) assert.ok(read(DOWN).includes(`select 1 from ${t})`));
});
