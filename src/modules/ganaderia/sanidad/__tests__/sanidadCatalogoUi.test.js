// FASE 6B: UI del catálogo sanitario (/ganaderia/sanidad/productos). Modelo
// puro + contrato contra los validadores REALES del backend 6A.2 +
// invariantes por fuente (sin jsdom).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FILTROS_CATALOGO_DEFAULT,
  MENSAJES_ERROR_CATALOGO,
  MENSAJE_CATALOGO_LECTURA,
  MENSAJE_CATALOGO_OFFLINE,
  MENSAJE_PRODUCTO_DUPLICADO,
  MENSAJE_PRODUCTO_MODIFICADO,
  MENSAJE_TIPO_INMUTABLE,
  accionesCatalogo,
  buildCrearProductoBody,
  buildEditarProductoBody,
  buildEstadoProductoBody,
  estadoCargaCatalogo,
  filasProducto,
  firmaProducto,
  formDesdeProducto,
  formInicialProducto,
  queryCatalogo,
  resultadoCatalogo,
  validarProducto,
} from '../sanidadCatalogoModel.js';
import { MENSAJE_SIN_CONEXION, MENSAJE_SIN_PERMISOS } from '../../api/errorModel.js';
import { editarProductoSanitario, listProductosSanitarios } from '../sanidadApi.js';
import {
  validateCrearProductoBody,
  validateEditarProductoBody,
  validateListProductosQuery,
} from '../../../../../server/services/ganaderia/sanidadValidation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SANIDAD_DIR = path.resolve(__dirname, '..');
const GANADERIA_DIR = path.resolve(SANIDAD_DIR, '..');
const strip = (s) => s.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
const leer = (...p) => strip(fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n'));
const pagina = leer(SANIDAD_DIR, 'SanidadCatalogoPage.jsx');
const app = leer(GANADERIA_DIR, 'GanaderiaApp.jsx');
const sidebar = leer(GANADERIA_DIR, 'components', 'GanaderiaSidebar.jsx');
const authed = leer(GANADERIA_DIR, 'auth', 'ganaderiaAuthedRequest.js');

const UUID = 'b7e1c2d3-4f5a-4b6c-8d7e-0123456789ab';
const PRODUCTO = Object.freeze({
  productoId: '8', tipo: 'MEDICAMENTO', nombreComercial: 'Oxitetraciclina LA', principioActivo: 'Oxitetraciclina', concentracion: '200 mg/mL',
  unidad: 'ML', unidadOtra: null, presentacion: 'Frasco 100 mL', fabricante: 'Lab Y', enfermedadObjetivo: null,
  retiroLecheHoras: 96, retiroCarneDias: null, estado: 'ACTIVO', creadoEn: '2026-12-01T10:00:00.000Z', actualizadoEn: '2026-12-01T10:00:00.123456Z',
});

// ---------------------------------------------------------------------------
// Permisos
// ---------------------------------------------------------------------------

test('permisos: owner/admin gestionan; operador/lector solo consultan', () => {
  for (const rol of ['owner', 'admin']) assert.equal(accionesCatalogo({ rol, online: true }).gestionar, true, rol);
  for (const rol of ['operador', 'lector', null, 'super_admin']) {
    const a = accionesCatalogo({ rol, online: true });
    assert.equal(a.gestionar, false, String(rol));
    assert.equal(a.aviso, MENSAJE_CATALOGO_LECTURA);
  }
  const off = accionesCatalogo({ rol: 'owner', online: false });
  assert.equal(off.habilitado, false);
  assert.equal(off.aviso, MENSAJE_CATALOGO_OFFLINE);
});

// ---------------------------------------------------------------------------
// Listado y filtros
// ---------------------------------------------------------------------------

test('filtros: ACTIVO por defecto; ARCHIVADO, TODOS y tipo; la query la acepta el backend', () => {
  assert.deepEqual(FILTROS_CATALOGO_DEFAULT, { estado: 'ACTIVO', tipo: '' });
  for (const [filtros, esperado] of [
    [{ estado: 'ACTIVO', tipo: '' }, { estado: 'ACTIVO' }],
    [{ estado: 'ARCHIVADO', tipo: '' }, { estado: 'ARCHIVADO' }],
    [{ estado: 'TODOS', tipo: 'VACUNA' }, { estado: 'TODOS', tipo: 'VACUNA' }],
    [{ estado: 'raro', tipo: 'X' }, { estado: 'ACTIVO' }],
  ]) {
    const q = queryCatalogo(filtros);
    assert.deepEqual(q, esperado);
    const v = validateListProductosQuery(q);
    assert.equal(v.estado, esperado.estado);
  }
});

test('listado: columnas visibles (tipo, principio, concentración, presentación, fabricante, enfermedad, retiros)', () => {
  const filas = Object.fromEntries(filasProducto(PRODUCTO));
  assert.equal(filas.Tipo, 'Medicamento');
  assert.equal(filas['Principio activo'], 'Oxitetraciclina');
  assert.equal(filas['Concentración'], '200 mg/mL · mL');
  assert.equal(filas['Presentación'], 'Frasco 100 mL');
  assert.equal(filas.Fabricante, 'Lab Y');
  assert.equal(filas['Enfermedad objetivo'], 'Sin dato');
  assert.equal(filas['Retiro leche'], '96 horas');
  assert.equal(filas['Retiro carne'], 'Retiro desconocido', 'NULL nunca se muestra como cero');
  assert.equal(Object.fromEntries(filasProducto({ ...PRODUCTO, retiroCarneDias: 0 }))['Retiro carne'], 'Sin retiro declarado');
  assert.match(pagina, /\{p\.nombreComercial\}/);
  assert.match(pagina, /ETIQUETAS_ESTADO_PRODUCTO\[p\.estado\]/);
});

test('carga: ok, vacío, 403, red y 5xx sin texto técnico', () => {
  assert.equal(estadoCargaCatalogo({ ok: true, status: 200, data: { productos: [PRODUCTO] } }).status, 'ok');
  assert.deepEqual(estadoCargaCatalogo({ ok: true, status: 200, data: { productos: [] } }).productos, []);
  assert.equal(estadoCargaCatalogo({ ok: false, status: 403, data: { error: 'ROLE_FORBIDDEN' } }).mensaje, MENSAJE_SIN_PERMISOS);
  assert.equal(estadoCargaCatalogo({ ok: false, status: 0, data: { error: 'NETWORK_ERROR' }, failure: 'NETWORK_ERROR' }).mensaje, MENSAJE_SIN_CONEXION);
  assert.doesNotMatch(estadoCargaCatalogo({ ok: false, status: 500, data: { message: 'relation agx.x' } }).mensaje, /relation/);
});

// ---------------------------------------------------------------------------
// Crear
// ---------------------------------------------------------------------------

test('crear: validación local y cuerpo aceptado por el backend (retiro desconocido se omite, 0 se envía)', () => {
  const vacio = validarProducto(formInicialProducto());
  assert.ok(vacio.errores.tipo && vacio.errores.nombreComercial);
  const form = {
    ...formInicialProducto(), tipo: 'VACUNA', nombreComercial: ' Aftosa   Bivalente ', concentracion: '2 mL', unidad: 'OTRA', unidadOtra: 'frasco',
    enfermedadObjetivo: 'Fiebre aftosa', retiroLecheModo: 'CERO', retiroCarneModo: 'VALOR', retiroCarneValor: '21',
  };
  assert.equal(validarProducto(form).valido, true);
  const body = buildCrearProductoBody(form, UUID);
  assert.equal(body.nombreComercial, 'Aftosa Bivalente');
  assert.equal(body.retiroLecheHoras, 0);
  assert.equal(body.retiroCarneDias, 21);
  assert.equal(Object.hasOwn(body, 'principioActivo'), false);
  const s = validateCrearProductoBody(body);
  assert.equal(s.tipo, 'VACUNA');
  assert.equal(s.unidadOtra, 'frasco');
  const desconocido = buildCrearProductoBody({ ...form, retiroCarneModo: 'DESCONOCIDO', retiroCarneValor: '21' }, UUID);
  assert.equal(Object.hasOwn(desconocido, 'retiroCarneDias'), false);
  assert.match(validarProducto({ ...form, retiroCarneValor: 'x' }).errores.retiroCarneValor, /entero/);
  assert.match(validarProducto({ ...form, unidadOtra: '' }).errores.unidadOtra, /unidad/);
});

test('crear: misma intención = mismo clientOperationId (firma sin el id); datos distintos cambian la firma', () => {
  const form = { ...formInicialProducto(), tipo: 'OTRO', nombreComercial: 'Yodo' };
  assert.equal(firmaProducto(form), firmaProducto({ ...form }));
  assert.notEqual(firmaProducto(form), firmaProducto({ ...form, nombreComercial: 'Yodo 2%' }));
  assert.match(pagina, /altaRef\.current\.revisar\(firmaProducto\(editor\.form\)\)/);
  assert.match(pagina, /if \(resultado\?\.descartarOperacion\) altaRef\.current\.descartar\(\);/);
});

// ---------------------------------------------------------------------------
// Editar / archivar / restaurar
// ---------------------------------------------------------------------------

test('editar: solo campos cambiados + actualizadoEnEsperado EXACTO; nunca tipo; null borra; backend lo acepta', () => {
  const form = { ...formDesdeProducto(PRODUCTO), fabricante: '', retiroCarneModo: 'VALOR', retiroCarneValor: '28', tipo: 'VACUNA' };
  const body = buildEditarProductoBody(PRODUCTO, form);
  assert.deepEqual(body, { fabricante: null, retiroCarneDias: 28, actualizadoEnEsperado: '2026-12-01T10:00:00.123456Z' });
  assert.equal(Object.hasOwn(body, 'tipo'), false, 'tipo es inmutable: nunca viaja');
  const s = validateEditarProductoBody(body);
  assert.deepEqual(s.cambios, { fabricante: null, retiroCarneDias: 28 });
  assert.equal(s.actualizadoEnEsperado, PRODUCTO.actualizadoEn);
  assert.equal(buildEditarProductoBody(PRODUCTO, formDesdeProducto(PRODUCTO)), null, 'sin cambios no se envía nada');
  const unidad = buildEditarProductoBody(PRODUCTO, { ...formDesdeProducto(PRODUCTO), unidad: 'OTRA', unidadOtra: 'sobre' });
  assert.deepEqual([unidad.unidad, unidad.unidadOtra], ['OTRA', 'sobre']);
  validateEditarProductoBody(unidad);
  const aDesconocido = buildEditarProductoBody(PRODUCTO, { ...formDesdeProducto(PRODUCTO), retiroLecheModo: 'DESCONOCIDO' });
  assert.equal(aDesconocido.retiroLecheHoras, null, 'pasar a desconocido borra el retiro (null), nunca 0');
});

test('tipo inmutable: el backend rechaza tipo en el PATCH y la UI lo muestra de solo lectura', () => {
  assert.throws(() => validateEditarProductoBody({ tipo: 'VACUNA', actualizadoEnEsperado: PRODUCTO.actualizadoEn }), (e) => e.code === 'PRODUCTO_TIPO_INMUTABLE');
  assert.equal(validarProducto({ ...formDesdeProducto(PRODUCTO), tipo: '' }, { edicion: true }).valido, true, 'en edición el tipo no se valida ni se envía');
  assert.match(pagina, /data-tipo-inmutable="true"/);
  assert.match(pagina, /MENSAJE_TIPO_INMUTABLE/);
  assert.match(MENSAJE_TIPO_INMUTABLE, /archívalo y crea uno nuevo/);
  assert.match(pagina, /\{edicion \? \([\s\S]*?\) : \(\s*<CampoSelect id=\{`\$\{p\}-tipo`\}/, 'el selector de tipo solo existe al crear');
});

test('archivar / restaurar: PATCH { estado, actualizadoEnEsperado } aceptado por el backend', () => {
  for (const estado of ['ARCHIVADO', 'ACTIVO']) {
    const body = buildEstadoProductoBody(PRODUCTO, estado);
    assert.deepEqual(body, { estado, actualizadoEnEsperado: PRODUCTO.actualizadoEn });
    assert.equal(validateEditarProductoBody(body).cambios.estado, estado);
  }
  assert.match(pagina, /cambiarEstado\(p, 'ARCHIVADO'\)/);
  assert.match(pagina, /cambiarEstado\(p, 'ACTIVO'\)/);
});

// ---------------------------------------------------------------------------
// Resultados y conflictos 409
// ---------------------------------------------------------------------------

test('resultado: 201, 200 yaExistia y sinCambios son éxito', () => {
  assert.equal(resultadoCatalogo('crear', { ok: true, status: 201, data: { producto: PRODUCTO, yaExistia: false } }).mensaje, 'Producto creado.');
  assert.match(resultadoCatalogo('crear', { ok: true, status: 200, data: { producto: PRODUCTO, yaExistia: true } }).mensaje, /no se duplicó/);
  assert.match(resultadoCatalogo('editar', { ok: true, status: 200, data: { producto: PRODUCTO, sinCambios: true } }).mensaje, /No había cambios/);
  assert.match(resultadoCatalogo('archivar', { ok: true, status: 200, data: { producto: PRODUCTO } }).mensaje, /no cambian/);
});

test('409 PRODUCTO_MODIFICADO: mensaje claro + recarga del producto (el formulario toma la versión vigente)', () => {
  const r = resultadoCatalogo('editar', { ok: false, status: 409, data: { error: 'PRODUCTO_MODIFICADO', message: 'interno' } });
  assert.equal(r.conflicto, 'MODIFICADO');
  assert.equal(r.recargar, true);
  assert.equal(r.mensaje, MENSAJE_PRODUCTO_MODIFICADO);
  assert.match(pagina, /resultado\.conflicto === 'MODIFICADO'/);
  assert.match(pagina, /const vigente = await releerProducto\(productoId\);/);
  assert.match(pagina, /setEditor\(\{ modo: 'editar', producto: vigente, form: formDesdeProducto\(vigente\), errores: \{\} \}\)/);
});

test('409 PRODUCTO_DUPLICADO: conflicto entendible (crear, editar o restaurar)', () => {
  for (const accion of ['crear', 'editar', 'restaurar']) {
    const r = resultadoCatalogo(accion, { ok: false, status: 409, data: { error: 'PRODUCTO_DUPLICADO' } });
    assert.equal(r.conflicto, 'DUPLICADO');
    assert.equal(r.mensaje, MENSAJE_PRODUCTO_DUPLICADO);
    assert.match(r.mensaje, /mismo tipo/);
  }
});

test('errores 400/403/404 y red: dominio, nunca message crudo; incierto conserva el id', () => {
  const r400 = resultadoCatalogo('crear', { ok: false, status: 400, data: { error: 'INVALID_NOMBRE_COMERCIAL', message: 'nombreComercial es obligatorio.' } });
  assert.equal(r400.campo, 'nombreComercial');
  assert.equal(r400.mensaje, MENSAJES_ERROR_CATALOGO.INVALID_NOMBRE_COMERCIAL);
  assert.equal(resultadoCatalogo('editar', { ok: false, status: 400, data: { error: 'PRODUCTO_TIPO_INMUTABLE' } }).campo, 'tipo');
  const r403 = resultadoCatalogo('crear', { ok: false, status: 403, data: { error: 'ROLE_FORBIDDEN' }, failure: 'ROLE_FORBIDDEN' });
  assert.equal(r403.tipo, 'PERMISOS');
  assert.equal(r403.mensaje, MENSAJE_SIN_PERMISOS);
  const r404 = resultadoCatalogo('archivar', { ok: false, status: 404, data: { error: 'PRODUCTO_NOT_FOUND' } });
  assert.equal(r404.recargar, true);
  assert.match(r404.mensaje, /ya no está disponible/);
  const red = resultadoCatalogo('crear', { ok: false, status: 0, data: { error: 'NETWORK_ERROR' }, failure: 'NETWORK_ERROR' });
  assert.equal(red.tipo, 'INCIERTO');
  assert.equal(red.descartarOperacion, false);
  assert.equal(resultadoCatalogo('crear', { ok: false, status: 409, data: { error: 'CLIENT_OPERATION_ID_REUSED' } }).mensaje, MENSAJES_ERROR_CATALOGO.CLIENT_OPERATION_ID_REUSED);
});

// ---------------------------------------------------------------------------
// Invariantes por fuente
// ---------------------------------------------------------------------------

test('página: gestionar solo owner/admin; un envío a la vez; estados loading/vacío/error/éxito', () => {
  assert.match(pagina, /\{acciones\.gestionar \? \(\s*<button type="button" className="gan-submit" onClick=\{abrirCrear\}/);
  assert.match(pagina, /\{editor && acciones\.gestionar \? \(/);
  assert.match(pagina, /if \(enviandoRef\.current\) return null;/);
  assert.match(pagina, /aria-busy=\{enviando \? 'true' : undefined\}/);
  assert.match(pagina, /Cargando catálogo…/);
  assert.match(pagina, /TEXTO_CATALOGO_VACIO/);
  assert.match(pagina, />Reintentar</);
  assert.match(pagina, /StatusMessage type="success"/);
  assert.doesNotMatch(pagina, /identidadEsperada/, 'la ruta del catálogo no admite identidadEsperada (FORBIDDEN_FIELDS)');
  assert.doesNotMatch(pagina, /indexedDB|outbox|encolar|syncNow/);
});

test('navegación: ruta /ganaderia/sanidad/productos y entrada "Catálogo sanitario" en el menú', () => {
  assert.match(app, /import SanidadCatalogoPage from '\.\/sanidad\/SanidadCatalogoPage\.jsx';/);
  assert.match(app, /<Route path="sanidad\/productos" element=\{<SanidadCatalogoPage \/>\} \/>/);
  assert.match(sidebar, /\{ label: 'Catálogo sanitario', icon: Syringe, to: '\/ganaderia\/sanidad\/productos' \}/);
  // Regresión de navegación existente.
  for (const ruta of ['animales', 'reproduccion', 'predios', 'sincronizacion']) assert.match(app, new RegExp(`<Route path="${ruta}"`));
});

test('cliente autenticado: PATCH comparte el flujo CSRF/sesión/rol del POST (credentials:include, sin reintentos)', () => {
  assert.match(authed, /export function postWithCsrf\(path, options = \{\}\) \{\s*return sendWithCsrf\('POST', path, options\);/);
  assert.match(authed, /export function patchJsonWithCsrf\(path, body\) \{\s*return sendWithCsrf\('PATCH', path, \{/);
  assert.match(authed, /method,\s*credentials: 'include',/);
});

test('PATCH real (fetch simulado): token CSRF fresco, método PATCH, credentials include, JSON; 409 se devuelve sin reintento', async () => {
  const original = globalThis.fetch;
  const calls = [];
  const cola = [
    new Response(JSON.stringify({ csrfToken: 'tok' }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    new Response(JSON.stringify({ error: 'PRODUCTO_MODIFICADO' }), { status: 409, headers: { 'Content-Type': 'application/json' } }),
  ];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return cola.shift();
  };
  try {
    const body = buildEstadoProductoBody(PRODUCTO, 'ARCHIVADO');
    const r = await editarProductoSanitario('8', body);
    assert.equal(calls.length, 2, 'un GET /csrf + un PATCH; sin reintento');
    const patch = calls[1];
    assert.equal(patch.url, '/api/ganaderia/sanidad/productos/8');
    assert.equal(patch.init.method, 'PATCH');
    assert.equal(patch.init.credentials, 'include');
    assert.equal(patch.init.headers['X-CSRF-Token'], 'tok');
    assert.deepEqual(JSON.parse(patch.init.body), body);
    assert.equal(r.status, 409);
    assert.equal(resultadoCatalogo('archivar', r).conflicto, 'MODIFICADO');
  } finally {
    globalThis.fetch = original;
  }
});

test('GET del catálogo: query estado/tipo y credentials include', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true, productos: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const r = await listProductosSanitarios({ estado: 'TODOS', tipo: 'VACUNA' });
    assert.equal(calls[0].url, '/api/ganaderia/sanidad/productos?estado=TODOS&tipo=VACUNA');
    assert.equal(calls[0].init.credentials, 'include');
    assert.equal(estadoCargaCatalogo(r).status, 'ok');
  } finally {
    globalThis.fetch = original;
  }
});
