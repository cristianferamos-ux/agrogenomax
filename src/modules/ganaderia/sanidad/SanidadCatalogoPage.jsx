// FASE 6B -- catálogo sanitario de la organización (/ganaderia/sanidad/productos;
// backend 6A.2: GET/POST /api/ganaderia/sanidad/productos, PATCH /:id).
//
// - Consultar: los 4 roles. Crear / editar / archivar / restaurar: owner/admin.
// - `tipo` es INMUTABLE: en edición se muestra de solo lectura y el PATCH
//   nunca lo envía; un producto mal clasificado se archiva y se crea otro.
// - PATCH con `actualizadoEnEsperado` = actualizadoEn EXACTO del producto
//   leído. 409 PRODUCTO_MODIFICADO: mensaje claro + recarga del producto (el
//   formulario se reabre con la versión vigente). 409 PRODUCTO_DUPLICADO:
//   conflicto entendible.
// - Solo online; sin IndexedDB ni outbox. El backend es la autoridad final.
import { useCallback, useEffect, useRef, useState } from 'react';
import GanaderiaBackLink from '../components/GanaderiaBackLink.jsx';
import { StatusMessage } from '../components/FormField.jsx';
import { useGanaderiaPermisos } from '../auth/useGanaderiaPermisos.js';
import { mensajeDeExcepcion } from '../api/errorModel.js';
import { useGanaderiaOffline } from '../offline/GanaderiaOfflineProvider.jsx';
import { newClientOperationId } from '../hato/hatoFormModel.js';
import { crearControlOperacion } from '../hato/cierreModel.js';
import { TIPOS_PRODUCTO } from '../engine/sanidadRegistro.js';
import { crearProductoSanitario, editarProductoSanitario, listProductosSanitarios } from './sanidadApi.js';
import { ETIQUETAS_TIPO_PRODUCTO, LIMITES_SANIDAD, OPCIONES_UNIDAD } from './sanidadModel.js';
import {
  ETIQUETAS_ESTADO_PRODUCTO,
  FILTROS_CATALOGO_DEFAULT,
  FILTROS_ESTADO_PRODUCTO,
  FILTROS_TIPO_PRODUCTO,
  LIMITES_PRODUCTO,
  MENSAJE_INCIERTO_CATALOGO,
  MENSAJE_TIPO_INMUTABLE,
  TEXTO_CATALOGO_VACIO,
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
} from './sanidadCatalogoModel.js';
import { Campo, CampoSelect, RetiroCampos } from './SanidadCampos.jsx';
import '../styles/ganaderia-hato.css';

const OPCIONES_TIPO = TIPOS_PRODUCTO.map((t) => ({ value: t, label: ETIQUETAS_TIPO_PRODUCTO[t] }));

function FormProducto({ edicion, producto, form, errores, update, onRetiro, enviando, deshabilitado, fallo, onEnviar, onCancelar }) {
  const p = 'san-prod';
  return (
    <form className="gan-form gan-repro-form gan-sanidad-form" onSubmit={onEnviar} noValidate aria-label={edicion ? 'Editar producto' : 'Nuevo producto'}>
      <h3>{edicion ? `Editar: ${producto.nombreComercial}` : 'Nuevo producto sanitario'}</h3>
      <div className="gan-repro-form-grid">
        {edicion ? (
          <div className="gan-field">
            <span>Tipo</span>
            <strong data-tipo-inmutable="true">{ETIQUETAS_TIPO_PRODUCTO[producto.tipo] ?? producto.tipo}</strong>
            <span className="gan-hato-hint">{MENSAJE_TIPO_INMUTABLE}</span>
          </div>
        ) : (
          <CampoSelect id={`${p}-tipo`} label="Tipo" value={form.tipo} onChange={(v) => update('tipo', v)} error={errores.tipo} required opciones={OPCIONES_TIPO} disabled={enviando} />
        )}
        <Campo id={`${p}-nombreComercial`} label="Nombre comercial" value={form.nombreComercial} onChange={(v) => update('nombreComercial', v)} error={errores.nombreComercial} required maxLength={LIMITES_PRODUCTO.nombreComercial} disabled={enviando} />
        <Campo id={`${p}-principioActivo`} label="Principio activo" value={form.principioActivo} onChange={(v) => update('principioActivo', v)} error={errores.principioActivo} maxLength={LIMITES_PRODUCTO.principioActivo} disabled={enviando} />
        <Campo id={`${p}-concentracion`} label="Concentración" value={form.concentracion} onChange={(v) => update('concentracion', v)} error={errores.concentracion} maxLength={LIMITES_PRODUCTO.concentracion} disabled={enviando} />
        <CampoSelect id={`${p}-unidad`} label="Unidad" value={form.unidad} onChange={(v) => update('unidad', v)} error={errores.unidad} opciones={OPCIONES_UNIDAD} vacio="Sin unidad" disabled={enviando} />
        {form.unidad === 'OTRA' ? (
          <Campo id={`${p}-unidadOtra`} label="Otra unidad" value={form.unidadOtra} onChange={(v) => update('unidadOtra', v)} error={errores.unidadOtra} required maxLength={LIMITES_SANIDAD.unidadOtra} disabled={enviando} />
        ) : null}
        <Campo id={`${p}-presentacion`} label="Presentación" value={form.presentacion} onChange={(v) => update('presentacion', v)} error={errores.presentacion} maxLength={LIMITES_PRODUCTO.presentacion} disabled={enviando} />
        <Campo id={`${p}-fabricante`} label="Fabricante" value={form.fabricante} onChange={(v) => update('fabricante', v)} error={errores.fabricante} maxLength={LIMITES_PRODUCTO.fabricante} disabled={enviando} />
        <Campo id={`${p}-enfermedadObjetivo`} label="Enfermedad objetivo" value={form.enfermedadObjetivo} onChange={(v) => update('enfermedadObjetivo', v)} error={errores.enfermedadObjetivo} maxLength={LIMITES_PRODUCTO.enfermedadObjetivo} disabled={enviando} />
      </div>
      <RetiroCampos prefijo={p} clave="Leche" titulo="Retiro de leche indicado por el producto" unidad="horas" form={form} errores={errores} onCambio={onRetiro} disabled={enviando} />
      <RetiroCampos prefijo={p} clave="Carne" titulo="Retiro de carne indicado por el producto" unidad="días" form={form} errores={errores} onCambio={onRetiro} disabled={enviando} />
      <div aria-live="polite">{fallo ? <StatusMessage type="error">{fallo}</StatusMessage> : null}</div>
      <div className="gan-hato-actions gan-repro-form-acciones">
        <button type="submit" className="gan-submit" disabled={enviando || deshabilitado} aria-busy={enviando ? 'true' : undefined}>
          {enviando ? 'Guardando…' : edicion ? 'Guardar cambios' : 'Crear producto'}
        </button>
        <button type="button" className="gan-secondary-button" onClick={onCancelar} disabled={enviando}>Cancelar</button>
      </div>
    </form>
  );
}

export default function SanidadCatalogoPage() {
  const permisos = useGanaderiaPermisos();
  const { online } = useGanaderiaOffline();
  const acciones = accionesCatalogo({ rol: permisos.rol, online });
  const [filtros, setFiltros] = useState(FILTROS_CATALOGO_DEFAULT);
  const [estado, setEstado] = useState({ status: 'loading', productos: [], mensaje: null });
  const [editor, setEditor] = useState(null); // { modo: 'crear' | 'editar', producto?, form, errores }
  const [enviando, setEnviando] = useState(false);
  const [fallo, setFallo] = useState(null);
  const [aviso, setAviso] = useState(null);
  const enviandoRef = useRef(false);
  const altaRef = useRef(null);
  if (!altaRef.current) altaRef.current = crearControlOperacion(newClientOperationId);
  const turnoRef = useRef(0);

  const cargar = useCallback(async (f = filtros) => {
    const turno = ++turnoRef.current;
    setEstado((e) => ({ ...e, status: 'loading' }));
    let siguiente;
    try {
      siguiente = estadoCargaCatalogo(await listProductosSanitarios(queryCatalogo(f)));
    } catch (error) {
      siguiente = { status: 'error', productos: [], mensaje: mensajeDeExcepcion(error) };
    }
    if (turno === turnoRef.current) setEstado(siguiente);
    return siguiente;
  }, [filtros]);

  useEffect(() => {
    cargar(filtros);
  }, [filtros, cargar]);

  /** Relee el producto vigente (filtro TODOS para encontrarlo aunque cambie de estado). */
  async function releerProducto(productoId) {
    try {
      const r = await listProductosSanitarios({ estado: 'TODOS' });
      return r?.ok ? (r.data?.productos ?? []).find((p) => String(p.productoId) === String(productoId)) ?? null : null;
    } catch {
      return null;
    }
  }

  async function enviar(fn) {
    if (enviandoRef.current) return null;
    enviandoRef.current = true;
    setEnviando(true);
    setFallo(null);
    try {
      return await fn();
    } catch (error) {
      return { exito: false, descartarOperacion: false, mensaje: mensajeDeExcepcion(error, MENSAJE_INCIERTO_CATALOGO) ?? MENSAJE_INCIERTO_CATALOGO };
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
    }
  }

  function abrirCrear() {
    setAviso(null);
    setFallo(null);
    setEditor({ modo: 'crear', form: formInicialProducto(), errores: {} });
  }

  function abrirEditar(producto) {
    setAviso(null);
    setFallo(null);
    setEditor({ modo: 'editar', producto, form: formDesdeProducto(producto), errores: {} });
  }

  function cerrarEditor() {
    if (enviando) return;
    setEditor(null);
    setFallo(null);
  }

  const update = (campo, valor) => setEditor((e) => ({ ...e, form: { ...e.form, [campo]: valor }, errores: { ...e.errores, [campo]: undefined } }));
  const onRetiro = (clave, campo, valor) => setEditor((e) => {
    const form = { ...e.form, [`retiro${clave}${campo}`]: valor };
    if (campo === 'Modo' && valor !== 'VALOR') form[`retiro${clave}Valor`] = '';
    return { ...e, form, errores: { ...e.errores, [`retiro${clave}Valor`]: undefined } };
  });

  async function guardar(event) {
    event.preventDefault();
    if (enviandoRef.current || !editor) return;
    const edicion = editor.modo === 'editar';
    const validacion = validarProducto(editor.form, { edicion });
    setEditor((e) => ({ ...e, errores: validacion.errores }));
    if (!validacion.valido) {
      setFallo('Revisa los datos marcados.');
      return;
    }
    if (edicion) {
      const body = buildEditarProductoBody(editor.producto, editor.form);
      if (!body) {
        setEditor(null);
        setAviso('No había cambios para guardar.');
        return;
      }
      const resultado = await enviar(async () => resultadoCatalogo('editar', await editarProductoSanitario(editor.producto.productoId, body)));
      await tras(resultado, editor.producto.productoId);
      return;
    }
    const clientOperationId = altaRef.current.revisar(firmaProducto(editor.form));
    if (!clientOperationId) {
      setFallo('Este navegador no permite registrar la operación de forma segura. Actualízalo e inténtalo de nuevo.');
      return;
    }
    const resultado = await enviar(async () => resultadoCatalogo('crear', await crearProductoSanitario(buildCrearProductoBody(editor.form, clientOperationId))));
    if (resultado?.descartarOperacion) altaRef.current.descartar();
    await tras(resultado, null);
  }

  async function cambiarEstado(producto, estadoNuevo) {
    if (enviandoRef.current) return;
    setAviso(null);
    const accion = estadoNuevo === 'ARCHIVADO' ? 'archivar' : 'restaurar';
    const resultado = await enviar(async () => resultadoCatalogo(accion, await editarProductoSanitario(producto.productoId, buildEstadoProductoBody(producto, estadoNuevo))));
    await tras(resultado, producto.productoId, { enLista: true });
  }

  async function tras(resultado, productoId, { enLista = false } = {}) {
    if (!resultado) return;
    if (resultado.exito) {
      setEditor(null);
      setAviso(resultado.mensaje);
      cargar();
      return;
    }
    if (resultado.conflicto === 'MODIFICADO' && productoId) {
      // Recarga del producto: el formulario (si estaba abierto) toma la versión vigente.
      const vigente = await releerProducto(productoId);
      cargar();
      if (!enLista && vigente) setEditor({ modo: 'editar', producto: vigente, form: formDesdeProducto(vigente), errores: {} });
      else if (!enLista) setEditor(null);
      if (enLista) setAviso(null);
      setFallo(resultado.mensaje);
      return;
    }
    if (resultado.recargar) cargar();
    if (resultado.campo && !enLista) setEditor((e) => (e ? { ...e, errores: { ...e.errores, [resultado.campo]: resultado.mensaje } } : e));
    setFallo(resultado.mensaje);
  }

  const deshabilitado = !acciones.habilitado;

  return (
    <div className="gan-panel gan-hato gan-sanidad-catalogo">
      <GanaderiaBackLink to="/ganaderia/animales">Volver a mis animales</GanaderiaBackLink>
      <div className="gan-section-heading">
        <span className="gan-eyebrow">Sanidad</span>
        <h2>Catálogo sanitario</h2>
      </div>
      <p className="gan-hato-hint">
        Productos de la organización para registrar tratamientos y aplicaciones. Archivar un producto no altera los registros que ya lo usan.
      </p>
      {acciones.aviso ? <p className="gan-hato-hint">{acciones.aviso}</p> : null}

      <div className="gan-sanidad-filtros" role="group" aria-label="Filtros del catálogo">
        <CampoSelect
          id="san-cat-estado"
          label="Estado"
          value={filtros.estado}
          onChange={(v) => setFiltros((f) => ({ ...f, estado: v }))}
          opciones={FILTROS_ESTADO_PRODUCTO}
          vacio={null}
          required
        />
        <CampoSelect
          id="san-cat-tipo"
          label="Tipo"
          value={filtros.tipo}
          onChange={(v) => setFiltros((f) => ({ ...f, tipo: v }))}
          opciones={FILTROS_TIPO_PRODUCTO.filter((o) => o.value)}
          vacio="Todos los tipos"
        />
        {acciones.gestionar ? (
          <button type="button" className="gan-submit" onClick={abrirCrear} disabled={deshabilitado || enviando || Boolean(editor)}>Nuevo producto</button>
        ) : null}
      </div>

      <div aria-live="polite">
        {aviso ? <StatusMessage type="success">{aviso}</StatusMessage> : null}
        {!editor && fallo ? <StatusMessage type="error">{fallo}</StatusMessage> : null}
      </div>

      {editor && acciones.gestionar ? (
        <FormProducto
          edicion={editor.modo === 'editar'}
          producto={editor.producto}
          form={editor.form}
          errores={editor.errores}
          update={update}
          onRetiro={onRetiro}
          enviando={enviando}
          deshabilitado={deshabilitado}
          fallo={fallo}
          onEnviar={guardar}
          onCancelar={cerrarEditor}
        />
      ) : null}

      {estado.status === 'loading' ? <StatusMessage>Cargando catálogo…</StatusMessage> : null}
      {estado.status === 'error' ? (
        <div className="gan-hato-actions">
          <StatusMessage type="error">{estado.mensaje}</StatusMessage>
          <button type="button" className="gan-secondary-button" onClick={() => cargar()}>Reintentar</button>
        </div>
      ) : null}
      {estado.status === 'ok' && !estado.productos.length ? <p className="gan-hato-hint">{TEXTO_CATALOGO_VACIO}</p> : null}
      {estado.status === 'ok' && estado.productos.length ? (
        <ul className="gan-repro-historial gan-sanidad-productos">
          {estado.productos.map((p) => (
            <li key={p.productoId} className={`gan-repro-evento${p.estado === 'ARCHIVADO' ? ' is-anulado' : ''}`} data-producto-estado={p.estado}>
              <div className="gan-actividad-cabecera">
                <strong>{p.nombreComercial}</strong>
                <span className={`gan-repro-badge gan-sanidad-badge gan-sanidad-badge-${p.estado.toLowerCase()}`}>{ETIQUETAS_ESTADO_PRODUCTO[p.estado] ?? p.estado}</span>
              </div>
              <dl className="gan-repro-detalle">
                {filasProducto(p).map(([label, valor]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{valor}</dd>
                  </div>
                ))}
              </dl>
              {acciones.gestionar ? (
                <div className="gan-repro-evento-acciones">
                  <button type="button" className="gan-repro-accion" onClick={() => abrirEditar(p)} disabled={deshabilitado || enviando || Boolean(editor)}>Editar</button>
                  {p.estado === 'ACTIVO' ? (
                    <button type="button" className="gan-repro-accion gan-repro-accion-peligro" onClick={() => cambiarEstado(p, 'ARCHIVADO')} disabled={deshabilitado || enviando || Boolean(editor)}>Archivar</button>
                  ) : (
                    <button type="button" className="gan-repro-accion" onClick={() => cambiarEstado(p, 'ACTIVO')} disabled={deshabilitado || enviando || Boolean(editor)}>Restaurar</button>
                  )}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
