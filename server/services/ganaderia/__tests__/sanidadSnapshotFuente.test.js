// FASE 6A.2 -- fuente del snapshot de producto (sin base de datos): con
// SNAPSHOT_PREVALIDADO la persistencia recibe el snapshot explícito y NO
// consulta el catálogo (el cliente falso falla ante cualquier consulta); con
// CATALOGO_ACTUAL (la de la ruta HTTP) sí lo lee y valida.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { resolverSnapshot } from '../sanidadRepository.js';
import { computeSanidadIntentHash } from '../sanidadIntentHash.js';
import { reglaSnapshotPrevalidado } from '../engine/sanidadRegistro.js';

const PREVIO = Object.freeze({
  productoNombre: 'Enroflox', principioActivo: 'Enrofloxacina', concentracion: '10%', presentacion: 'Frasco',
  fabricante: 'Lab A', enfermedadObjetivo: 'Neumonía', retiroLecheHorasProducto: 72, retiroCarneDiasProducto: 14,
});
const ENTRADA = Object.freeze({ tipo: 'MEDICAMENTO', productoId: '5', enfermedadObjetivo: null, dosis: 1 });

function clienteSinConsultas() {
  return { query: async () => { throw new Error('no debe consultar el catálogo'); } };
}

function clienteCatalogo(row) {
  const consultas = [];
  return {
    consultas,
    query: async (sql, params) => {
      consultas.push({ sql, params });
      return { rows: row ? [row] : [] };
    },
  };
}

const FILA_VIGENTE = {
  producto_id: '5', tipo: 'MEDICAMENTO', nombre_comercial: 'Enroflox Plus', principio_activo: 'Enrofloxacina', concentracion: '10%',
  unidad: null, unidad_otra: null, presentacion: 'Frasco', fabricante: 'Lab B', enfermedad_objetivo: null,
  retiro_leche_horas: 96, retiro_carne_dias: 21, estado: 'ACTIVO', created_at: 'x', updated_at: 'y',
};

describe('resolverSnapshot', () => {
  test('SNAPSHOT_PREVALIDADO: devuelve el snapshot explícito sin consultar ni sustituir por el catálogo', async () => {
    const snap = await resolverSnapshot(clienteSinConsultas(), ENTRADA, 'MEDICAMENTO', { fuente: 'SNAPSHOT_PREVALIDADO', valores: PREVIO });
    assert.deepEqual(snap, PREVIO);
    const conEnf = await resolverSnapshot(clienteSinConsultas(), { ...ENTRADA, enfermedadObjetivo: 'Diarrea' }, 'MEDICAMENTO',
      { fuente: 'SNAPSHOT_PREVALIDADO', valores: PREVIO });
    assert.equal(conEnf.enfermedadObjetivo, 'Diarrea');
  });

  test('CATALOGO_ACTUAL (por defecto, la de la ruta HTTP): lee el producto vigente y genera el snapshot', async () => {
    for (const snapshot of [undefined, { fuente: 'CATALOGO_ACTUAL' }]) {
      const cliente = clienteCatalogo(FILA_VIGENTE);
      const snap = await resolverSnapshot(cliente, ENTRADA, 'MEDICAMENTO', snapshot);
      assert.equal(cliente.consultas.length, 1);
      assert.match(cliente.consultas[0].sql, /from agx\.sanidad_productos/);
      assert.deepEqual([snap.productoNombre, snap.fabricante, snap.retiroLecheHorasProducto], ['Enroflox Plus', 'Lab B', 96]);
    }
    await assert.rejects(resolverSnapshot(clienteCatalogo({ ...FILA_VIGENTE, estado: 'ARCHIVADO' }), ENTRADA, 'MEDICAMENTO'),
      (e) => e.code === 'PRODUCTO_ARCHIVADO');
  });

  test('producto libre: sin consultas en ninguna fuente por defecto', async () => {
    const snap = await resolverSnapshot(clienteSinConsultas(), { ...ENTRADA, productoId: null, productoNombre: 'Libre' }, 'MEDICAMENTO');
    assert.deepEqual([snap.productoNombre, snap.retiroLecheHorasProducto], ['Libre', null]);
  });

  test('fuente desconocida o snapshot mal formado -> error', async () => {
    await assert.rejects(resolverSnapshot(clienteSinConsultas(), ENTRADA, 'MEDICAMENTO', { fuente: 'CLIENTE' }), /Fuente de snapshot desconocida/);
    await assert.rejects(resolverSnapshot(clienteSinConsultas(), ENTRADA, 'MEDICAMENTO', { fuente: 'SNAPSHOT_PREVALIDADO', valores: { productoNombre: 'X' } }),
      (e) => e.code === 'INVALID_SNAPSHOT');
    assert.equal(reglaSnapshotPrevalidado({ productoId: null }, PREVIO).code, 'INVALID_SNAPSHOT');
    assert.equal(reglaSnapshotPrevalidado(ENTRADA, { ...PREVIO, retiroCarneDiasProducto: -1 }).code, 'INVALID_SNAPSHOT');
    assert.equal(reglaSnapshotPrevalidado(ENTRADA, PREVIO), null);
  });

  test('intent_hash: el snapshot prevalidado forma parte de la intención; sin él, el v1 online no cambia', () => {
    const online = computeSanidadIntentHash('APLICACION', ENTRADA);
    assert.equal(online, computeSanidadIntentHash('APLICACION', ENTRADA, undefined));
    const pre = computeSanidadIntentHash('APLICACION', ENTRADA, { snapshotPrevalidado: PREVIO });
    assert.notEqual(pre, online);
    assert.notEqual(pre, computeSanidadIntentHash('APLICACION', ENTRADA, { snapshotPrevalidado: { ...PREVIO, fabricante: 'Lab C' } }));
  });
});
