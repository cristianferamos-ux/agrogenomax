// FASE 1D.2: pestaña "Actividad" de la ficha. Modelo puro + invariantes por
// fuente (no hay jsdom en el repo): pestaña accesible, carga diferida,
// estados, render por tipo, refresco/stale sin polling, responsive.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TEXTO_CARGANDO_ACTIVIDAD,
  TEXTO_ERROR_ACTIVIDAD,
  TEXTO_SIN_ACTIVIDAD,
  detallesEvento,
  esEventoAnulado,
  estadoActividad,
  etiquetaTipoEvento,
  fechaEvento,
} from '../actividadModel.js';
import { construirHistorialPesajes } from '../../../../../server/services/ganaderia/pesajesService.js';
import { construirTimelineAnimal } from '../../../../../server/services/ganaderia/timeline/timelineModelo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HATO_DIR = path.resolve(__dirname, '..');
const GANADERIA_DIR = path.resolve(HATO_DIR, '..');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
const leer = (...p) => strip(fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n'));
const panel = leer(HATO_DIR, 'HatoActividadPanel.jsx');
const detalle = leer(HATO_DIR, 'HatoDetallePage.jsx');
const api = leer(HATO_DIR, 'hatoApi.js');
const qr = leer(HATO_DIR, 'HatoQrPanel.jsx');
const css = fs.readFileSync(path.join(GANADERIA_DIR, 'styles', 'ganaderia-hato.css'), 'utf8');

const pesaje = (datos) => ({ id: 'pesaje:3', tipo: 'PESAJE_REGISTRADO', fecha: '2026-10-20', hora: null, fechaHora: null, titulo: 'Pesaje registrado', descripcion: '360 kg · Pesado en báscula', datos });

test('textos de estado', () => {
  assert.equal(TEXTO_CARGANDO_ACTIVIDAD, 'Cargando actividad…');
  assert.equal(TEXTO_SIN_ACTIVIDAD, 'No hay actividad registrada.');
  assert.equal(TEXTO_ERROR_ACTIVIDAD, 'No fue posible cargar la actividad.');
});

test('categoría del evento en texto (no solo color) y fecha/hora', () => {
  assert.equal(etiquetaTipoEvento('PESAJE_REGISTRADO'), 'Pesaje');
  assert.equal(etiquetaTipoEvento('ANIMAL_CORREGIDO'), 'Corrección');
  assert.equal(etiquetaTipoEvento('ANIMAL_ANULADO'), 'Anulación');
  assert.equal(etiquetaTipoEvento('ANIMAL_REGISTRADO'), 'Registro');
  for (const t of ['QR_ASIGNADO', 'QR_DESASIGNADO', 'QR_REEMPLAZADO']) assert.equal(etiquetaTipoEvento(t), 'Chapeta QR');
  assert.equal(etiquetaTipoEvento('OTRO'), 'Actividad');
  assert.equal(fechaEvento({ fecha: '2026-10-18', hora: '07:20' }), '18/10/2026 · 07:20');
  assert.equal(fechaEvento({ fecha: '2026-10-20', hora: null }), '20/10/2026', 'pesaje: solo su fecha efectiva');
});

test('render de pesaje: diferencia, días, GMD ("Sin dato" el mismo día) y observaciones', () => {
  assert.deepEqual(detallesEvento(pesaje({ diferenciaKg: 5, diasDesdeAnterior: 0, gmdKgDia: null, observaciones: 'QA' })), [
    'Diferencia: +5 kg', 'Días desde el anterior: 0 días', 'GMD: Sin dato', 'Observaciones: QA',
  ]);
  assert.deepEqual(detallesEvento(pesaje({ diferenciaKg: 5, diasDesdeAnterior: 1, gmdKgDia: 5, observaciones: null })), [
    'Diferencia: +5 kg', 'Días desde el anterior: 1 día', 'GMD: +5 kg/día',
  ]);
  assert.deepEqual(detallesEvento(pesaje({ estadoDerivacion: 'PRIMER_PESAJE', diferenciaKg: null, diasDesdeAnterior: null, gmdKgDia: null })), ['Primer peso registrado']);
  assert.deepEqual(detallesEvento(pesaje({ diferenciaKg: null, diasDesdeAnterior: null, gmdKgDia: null })), [], 'sin estado explícito nunca se infiere que sea el primero');
  assert.deepEqual(detallesEvento({ tipo: 'ANIMAL_ANULADO', datos: { motivo: 'x' } }), [], 'anulación/corrección/QR: título + descripción del servidor');
});

// FASE 5B: hechos de auditoría de pesajes (contrato del servidor).
const registrado5b = (datos) => pesaje({ estadoRegistro: 'ACTIVO', anulacion: null, vigente: true, pesoKg: 360, metodo: 'BASCULA', origen: 'MANUAL', fechaPesaje: '2026-10-20', observaciones: null, ...datos });
const anulacion5b = {
  id: 'pesaje:3:anulacion', tipo: 'PESAJE_ANULADO', fecha: '2026-11-18', hora: '14:30', fechaHora: '2026-11-18T19:30:00.000Z',
  titulo: 'Anulación de pesaje', descripcion: 'Peso original: 360 kg · Fecha del pesaje: 20/10/2026 · Motivo: Duplicado',
  datos: { pesoKg: 360, metodo: 'BASCULA', fechaPesaje: '2026-10-20', motivo: 'Duplicado', anuladoEn: '2026-11-18T19:30:00.000000Z' }, origen: 'animal_pesajes',
};

test('5B: PESAJE_REGISTRADO muestra la fecha del pesaje aparte de la fecha/hora del registro', () => {
  const e = { ...registrado5b({ diferenciaKg: 5, diasDesdeAnterior: 1, gmdKgDia: 5 }), fecha: '2026-10-21', hora: '08:15' };
  assert.equal(fechaEvento(e), '21/10/2026 · 08:15');
  assert.deepEqual(detallesEvento(e), ['Fecha del pesaje: 20/10/2026', 'Diferencia: +5 kg', 'Días desde el anterior: 1 día', 'GMD: +5 kg/día']);
  assert.deepEqual(detallesEvento(registrado5b({ estadoDerivacion: 'PRIMER_PESAJE', diferenciaKg: null, diasDesdeAnterior: null, gmdKgDia: null })), ['Fecha del pesaje: 20/10/2026', 'Primer peso registrado']);
});

test('5B: 350 / 355 / 360 (motor y timeline reales) -> solo 350 es "Primer peso registrado"', () => {
  const ps = (pesajeId, fecha, pesoKg, createdAt) => ({ pesajeId, fecha, pesoKg, metodo: 'BASCULA', origen: 'MANUAL', observaciones: null, createdAt, estadoRegistro: 'ACTIVO', anulacion: null });
  const { historial } = construirHistorialPesajes({ animalId: '1', pesajes: [
    ps('1', '2026-10-19', 350, '2026-10-20T02:31:05Z'), ps('2', '2026-10-20', 355, '2026-10-21T00:38:34Z'), ps('3', '2026-10-20', 360, '2026-10-21T04:03:05Z'),
  ] });
  const { eventos } = construirTimelineAnimal({ animal: { animalId: '1' }, pesajes: historial });
  assert.deepEqual(eventos.map((e) => [e.datos.pesoKg, ...detallesEvento(e)]), [
    [360, 'Fecha del pesaje: 20/10/2026', 'Diferencia: +10 kg', 'Días desde el anterior: 1 día', 'GMD: +10 kg/día'],
    [355, 'Fecha del pesaje: 20/10/2026', 'No usada para GMD: existe una medición posterior el mismo día.'],
    [350, 'Fecha del pesaje: 19/10/2026', 'Primer peso registrado'],
  ]);
});

test('5B: registro de un pesaje anulado -> sin "Primer peso registrado", sin GMD/diferencias, sin insignia', () => {
  const e = registrado5b({ estadoRegistro: 'ANULADO', anulacion: { anuladoEn: '2026-11-18T19:30:00.000000Z', motivo: 'Duplicado' }, vigente: false, estadoDerivacion: 'ANULADO', diferenciaKg: null, diasDesdeAnterior: null, gmdKgDia: null, observaciones: 'QA' });
  const lineas = detallesEvento(e);
  assert.deepEqual(lineas, ['Fecha del pesaje: 20/10/2026', 'Este pesaje fue anulado posteriormente.', 'Observaciones: QA']);
  assert.ok(!lineas.some((l) => /Primer peso|GMD|Diferencia|Días desde/.test(l)));
  assert.equal(esEventoAnulado(e), false, 'el registro original es un hecho válido: no lleva insignia');
  assert.equal(e.titulo, 'Pesaje registrado');
});

test('5B: PESAJE_ANULADO -> etiqueta, insignia "Anulado", detalle del servidor y sin ids internos visibles', () => {
  assert.equal(etiquetaTipoEvento('PESAJE_ANULADO'), 'Pesaje');
  assert.equal(esEventoAnulado(anulacion5b), true);
  assert.equal(fechaEvento(anulacion5b), '18/11/2026 · 14:30');
  assert.deepEqual(detallesEvento(anulacion5b), [], 'peso original, fecha y motivo van en la descripción');
  // Lo visible: etiqueta, fecha, título, descripción y detalles.
  const visible = [etiquetaTipoEvento(anulacion5b.tipo), fechaEvento(anulacion5b), anulacion5b.titulo, anulacion5b.descripcion, ...detallesEvento(anulacion5b)].join(' | ');
  assert.doesNotMatch(visible, /pesaje:\d|PESAJE_|ANULADO|animal_pesajes|clientOperationId|[0-9a-f]{8}-[0-9a-f]{4}-/);
  assert.match(panel, /\{esEventoAnulado\(evento\) \? <span className="gan-repro-badge gan-repro-badge-anulado">Anulado<\/span> : null\}/);
  assert.doesNotMatch(panel, /(?<!key=)\{evento\.(id|origen|datos)\}/, 'el panel nunca pinta id, origen ni datos crudos');
});

test('5B offline: la actividad vigila CREATE y ANULAR del outbox, pero solo pinta datos del servidor', () => {
  assert.match(panel, /await repoOffline\.leerPesajesLocales\(animalId\)/);
  assert.match(panel, /const actuales = idsOperacionesPesaje\(lectura\);/);
  assert.doesNotMatch(panel, /lectura\.(pendientes|anulaciones|confirmados)\.map|setState\([^)]*lectura/);
});

test('estados: ok, vacío, 404 y error', () => {
  assert.equal(estadoActividad({ ok: true, data: { eventos: [{ id: 'a' }], total: 1, truncado: false } }).status, 'ok');
  assert.equal(estadoActividad({ ok: true, data: { eventos: [], total: 0 } }).status, 'vacio');
  assert.equal(estadoActividad({ ok: false, status: 404, data: { error: 'ANIMAL_NOT_FOUND' } }).status, 'not_found');
  assert.equal(estadoActividad({ ok: false, status: 500 }).status, 'error');
  assert.equal(estadoActividad(undefined).status, 'error');
});

test('pestaña accesible "Actividad" en la ficha (tablist con teclado)', () => {
  assert.match(detalle, /\{ id: 'actividad', label: 'Actividad' \}/);
  assert.match(detalle, /<FichaTabs activa=\{pestana\} onChange=\{cambiarPestana\} \/>/);
  assert.match(detalle, /role="tabpanel" id="ficha-panel-actividad" aria-labelledby="ficha-tab-actividad"/);
  assert.match(detalle, /ArrowRight:/);
  assert.match(panel, /<section className="gan-actividad" aria-labelledby="actividad-titulo">/);
  assert.match(panel, /<h3 id="actividad-titulo">Actividad del animal<\/h3>/);
  assert.match(panel, /<ol className="gan-actividad-lista"/);
  // FASE 4B: la etiqueta puede llevar la marca "Anulado" de un evento reproductivo.
  assert.match(panel, /<span className="gan-actividad-tipo">\s*\{etiquetaTipoEvento\(evento\.tipo\)\}/);
  assert.match(panel, /<time className="gan-actividad-fecha"/);
});

test('carga diferida: el panel se monta al abrir la pestaña y solo pide si está visible', () => {
  assert.match(detalle, /if \(id === 'actividad'\) setActividadAbierta\(true\);/);
  assert.match(detalle, /\{modo === 'ver' && !esLocal && actividadAbierta \? \(/);
  assert.match(detalle, /hidden=\{pestana !== 'actividad'\}/, 'al volver se reutiliza el estado cargado');
  assert.match(panel, /if \(visible && versionCargadaRef\.current !== clave\) cargar\(clave\);/);
  assert.match(panel, /const clave = `\$\{animalId\}:\$\{version\}:\$\{confirmacionesLocales\}`;/, 'la clave incluye el animal');
  assert.match(api, /export function getTimelineAnimal\(animalId, \{ limit \} = \{\}\)/);
  assert.match(api, /\/animales\/\$\{encodeURIComponent\(animalId\)\}\/timeline/);
});

test('loading, vacío, error y reintentar', () => {
  assert.match(panel, /\{TEXTO_CARGANDO_ACTIVIDAD\}/);
  assert.match(panel, /\{TEXTO_SIN_ACTIVIDAD\}/);
  assert.match(panel, /\{TEXTO_ERROR_ACTIVIDAD\}/);
  assert.match(panel, />Reintentar<\/button>/);
});

test('refresco/stale sin polling: pesaje confirmado, corrección, anulación, chapeta QR y outbox local', () => {
  assert.match(detalle, /const marcarActividad = useCallback\(\(\) => setActividadVersion\(\(v\) => v \+ 1\), \[\]\);/);
  assert.match(detalle, /load\(\{ silencioso: true \}\);\s*marcarActividad\(\);/);
  assert.match(detalle, /if \(!data\.sinCambios\) marcarActividad\(\);/);
  assert.match(detalle, /if \(!data\.yaAnulado\) marcarActividad\(\);/);
  assert.match(detalle, /<HatoQrPanel\s[^>]*onCambio=\{marcarActividad\}[^>]*\/>/);
  assert.match(qr, /await load\(\);\s*onCambio\?\.\(\);/);
  assert.match(panel, /repoOffline\.subscribe\(\(\) => \{ revisar\(\); \}\)/);
  assert.match(panel, /if \(huboConfirmaciones\(pendientesRef\.current, actuales\)\) setConfirmacionesLocales/);
  assert.doesNotMatch(panel, /setInterval|setTimeout/, 'sin polling');
});

test('los pendientes del outbox NO entran en la actividad (solo datos del servidor)', () => {
  assert.doesNotMatch(panel, /listPesajesPendientes\(animalId\)\)\.map|pendientes\.map|estado === 'PENDIENTE'/);
  assert.match(panel, /setState\(estadoActividad\(await getTimelineAnimal\(animalId\)\)\)/);
});

test('responsive: línea vertical, sin anchos fijos, palabras largas partidas, más aire en escritorio', () => {
  const bloque = css.slice(css.indexOf('.gan-actividad {'));
  assert.match(bloque, /\.gan-actividad-lista \{[\s\S]*?list-style: none;/);
  assert.match(bloque, /overflow-wrap: anywhere;/);
  assert.match(bloque, /@media \(min-width: 768px\)/);
  assert.doesNotMatch(bloque, /^\s*(min-|max-)?width:\s*\d{3,}px/m);
  assert.match(css, /@media \(max-width: 479px\) \{\s*\.gan-hato-tabs \{\s*gap: 0;[\s\S]*?flex: 1 1 auto;\s*min-width: 0;/, 'tres pestañas sin desbordar en 320px');
});

test('sin legacy ni tokens en la UI de actividad', () => {
  for (const code of [panel, leer(HATO_DIR, 'actividadModel.js')]) {
    assert.doesNotMatch(code, /ganaderiaApi|\/api\/animales|catastrox|token|qrId/i);
  }
});
