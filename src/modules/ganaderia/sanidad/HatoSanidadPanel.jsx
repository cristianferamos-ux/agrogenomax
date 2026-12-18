// FASE 6B -- pestaña "Sanidad" de la ficha del animal (backend 6A.2).
//
// - Solo ONLINE: GET /api/ganaderia/animales/:animalId/sanidad y POST de
//   diagnósticos, tratamientos y aplicaciones (registrar, cerrar, anular).
//   Sin IndexedDB, outbox, sync ni service worker (Fase 6D).
// - Tres secciones SEPARADAS (Diagnósticos, Tratamientos, Aplicaciones). No
//   se mezclan con la línea de tiempo (Actividad) todavía.
// - Acciones según rol (matriz central) y situación del animal (motor
//   compartido): registrar y cerrar = owner/admin/operador; anular =
//   owner/admin; lector = solo lectura. SALIDO/MUERTO: historia solo
//   owner/admin y nunca tratamientos nuevos. ANULADO: solo lectura.
// - Un clientOperationId por intención (acción + registro + datos);
//   identidadEsperada solo se COMPARA en el servidor. Nunca se muestran
//   actores ni ids técnicos de operación.
// - Un registro anulado NUNCA se oculta: se muestra marcado con su motivo.
// El backend es la autoridad final: la UI solo evita viajes inútiles.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { StatusMessage } from '../components/FormField.jsx';
import { useGanaderiaAuthOptional } from '../auth/GanaderiaAuthContext.jsx';
import { useGanaderiaPermisos } from '../auth/useGanaderiaPermisos.js';
import { mensajeDeExcepcion } from '../api/errorModel.js';
import { newClientOperationId } from '../hato/hatoFormModel.js';
import { identidadEsperadaDe } from '../hato/reproduccionOfflineModel.js';
import { formatFecha } from '../hato/pesajesModel.js';
import { fechaHoyNegocio } from '../engine/fechaNegocio.js';
import {
  anularAplicacion,
  anularDiagnostico,
  anularTratamiento,
  cerrarDiagnostico,
  cerrarTratamiento,
  getSanidadAnimal,
  listProductosSanitarios,
  registrarAplicacion,
  registrarDiagnostico,
  registrarTratamiento,
} from './sanidadApi.js';
import {
  AVISO_RETIRO,
  MENSAJE_INCIERTO_SANIDAD,
  TEXTO_CARGANDO_SANIDAD,
  TEXTO_SIN_APLICACIONES,
  TEXTO_SIN_DIAGNOSTICOS,
  TEXTO_SIN_TRATAMIENTOS,
  ETIQUETAS_TIPO_APLICACION,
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
  diagnosticosVinculables,
  estadoAplicacion,
  estadoCargaSanidad,
  estadoDiagnostico,
  estadoTratamientoVisible,
  fechaHoraAplicacion,
  filasAplicacion,
  filasCierre,
  filasDiagnostico,
  filasTratamiento,
  firmaSanidad,
  formInicialAplicacion,
  formInicialCierre,
  formInicialDiagnostico,
  formInicialTratamiento,
  limitesFechaHecho,
  productoSeleccionado,
  productosUsables,
  resultadoSanidad,
  retiroAjustado,
  sanidadVacia,
  tratamientosVinculables,
  usoDeAplicacion,
  validarAplicacion,
  validarCierreSanidad,
  validarDiagnostico,
  validarMotivoAnulacion,
  validarTratamiento,
} from './sanidadModel.js';
import { DialogoAnularSanidad, FormAplicacion, FormCierre, FormDiagnostico, FormTratamiento } from './SanidadFormularios.jsx';

const ENVIAR = Object.freeze({
  diagnostico: (animalId, _id, body) => registrarDiagnostico(animalId, body),
  tratamiento: (animalId, _id, body) => registrarTratamiento(animalId, body),
  aplicacion: (animalId, _id, body) => registrarAplicacion(animalId, body),
  cerrarDiagnostico: (animalId, id, body) => cerrarDiagnostico(animalId, id, body),
  cerrarTratamiento: (animalId, id, body) => cerrarTratamiento(animalId, id, body),
  anularDiagnostico: (animalId, id, body) => anularDiagnostico(animalId, id, body),
  anularTratamiento: (animalId, id, body) => anularTratamiento(animalId, id, body),
  anularAplicacion: (animalId, id, body) => anularAplicacion(animalId, id, body),
});

const ID_REGISTRO = Object.freeze({ DIAGNOSTICO: 'diagnosticoId', TRATAMIENTO: 'tratamientoId', APLICACION: 'aplicacionId' });
const NOMBRE_REGISTRO = Object.freeze({ DIAGNOSTICO: 'diagnóstico', TRATAMIENTO: 'tratamiento', APLICACION: 'aplicación' });

const MENSAJE_SIN_UUID = 'Este navegador no permite registrar la operación de forma segura. Actualízalo e inténtalo de nuevo.';

function Detalle({ filas }) {
  if (!filas.length) return null;
  return (
    <dl className="gan-repro-detalle">
      {filas.map(([label, valor]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{valor}</dd>
        </div>
      ))}
    </dl>
  );
}

function Badge({ codigo, children }) {
  return <span className={`gan-repro-badge gan-sanidad-badge gan-sanidad-badge-${String(codigo).toLowerCase()}`}>{children}</span>;
}

function Anulacion({ registro }) {
  if (registro.estadoRegistro !== 'ANULADO') return null;
  return <p className="gan-repro-observaciones">Motivo de anulación: {registro.anulacion?.motivo ?? 'Sin dato'}</p>;
}

function AccionesRegistro({ acciones, habilitado, ocupado, onCerrar, onAnular, nombre }) {
  if (!acciones.cerrar && !acciones.anular) return null;
  return (
    <div className="gan-repro-evento-acciones">
      {acciones.cerrar ? (
        <button type="button" className="gan-repro-accion" onClick={onCerrar} disabled={!habilitado || ocupado}>Cerrar {nombre}</button>
      ) : null}
      {acciones.anular ? (
        <button
          type="button"
          className="gan-repro-accion gan-repro-accion-peligro"
          onClick={onAnular}
          disabled={!habilitado || ocupado || Boolean(acciones.bloqueoAnular)}
          title={acciones.bloqueoAnular ?? undefined}
        >
          Anular
        </button>
      ) : null}
      {acciones.anular && acciones.bloqueoAnular ? <span className="gan-hato-hint">{acciones.bloqueoAnular}</span> : null}
    </div>
  );
}

function RetiroAplicacion({ retiro }) {
  const filas = [['Retiro de leche', describirRetiro(retiro?.leche, 'leche')], ['Retiro de carne', describirRetiro(retiro?.carne, 'carne')]];
  return (
    <div className="gan-sanidad-retiro" aria-label="Retiros registrados">
      <dl className="gan-repro-detalle">
        {filas.map(([label, d]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {d.texto}
              {d.origen ? <span className="gan-hato-hint"> · Origen: {d.origen}</span> : null}
              {d.ajustado && d.referenciaProducto ? <span className="gan-hato-hint"> · {d.referenciaProducto}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
      {retiro?.ajusteMotivo ? <p className="gan-repro-observaciones">Motivo del ajuste: {retiro.ajusteMotivo}</p> : null}
    </div>
  );
}

export default function HatoSanidadPanel({ animal, visible = true, online }) {
  const animalId = animal.animalId;
  const auth = useGanaderiaAuthOptional();
  const permisos = useGanaderiaPermisos();
  const acciones = accionesSanidad({ animal, rol: permisos.rol, online });

  const [estado, setEstado] = useState({ status: 'loading', diagnosticos: [], tratamientos: [], aplicaciones: [], mensaje: null });
  const [productos, setProductos] = useState({ status: 'idle', lista: [] });
  const [formulario, setFormulario] = useState(null); // 'diagnostico' | 'tratamiento' | 'aplicacion'
  const [form, setForm] = useState(null);
  const [errores, setErrores] = useState({});
  const [cierre, setCierre] = useState(null); // { tipo, registro, form, errores }
  const [anulacion, setAnulacion] = useState(null); // { tipo, registro, motivo, confirmado, error }
  const [enviando, setEnviando] = useState(false);
  const [fallo, setFallo] = useState(null);
  const [aviso, setAviso] = useState(null);
  const enviandoRef = useRef(false);
  const operacionesRef = useRef(null);
  if (!operacionesRef.current) operacionesRef.current = crearOperacionesSanidad(newClientOperationId);
  const cargaRef = useRef(0);

  const hoy = fechaHoyNegocio();
  const limites = limitesFechaHecho(animal, hoy);

  const cargar = useCallback(async ({ silencioso = false } = {}) => {
    const turno = ++cargaRef.current;
    if (!silencioso) setEstado((e) => ({ ...e, status: 'loading' }));
    let siguiente;
    try {
      siguiente = estadoCargaSanidad(await getSanidadAnimal(animalId));
    } catch (error) {
      siguiente = { status: 'error', diagnosticos: [], tratamientos: [], aplicaciones: [], mensaje: mensajeDeExcepcion(error) };
    }
    if (turno === cargaRef.current) setEstado(siguiente);
  }, [animalId]);

  const cargarProductos = useCallback(async () => {
    setProductos((p) => ({ ...p, status: 'loading' }));
    try {
      const r = await listProductosSanitarios({ estado: 'ACTIVO' });
      setProductos(r?.ok && Array.isArray(r.data?.productos) ? { status: 'ok', lista: r.data.productos } : { status: 'error', lista: [] });
    } catch {
      setProductos({ status: 'error', lista: [] });
    }
  }, []);

  useEffect(() => {
    if (visible) cargar();
  }, [visible, cargar]);

  const necesitaCatalogo = formulario === 'tratamiento' || formulario === 'aplicacion';
  useEffect(() => {
    if (necesitaCatalogo && online && productos.status === 'idle') cargarProductos();
  }, [necesitaCatalogo, online, productos.status, cargarProductos]);

  const listas = useMemo(() => ({
    diagnosticos: estado.diagnosticos,
    tratamientos: estado.tratamientos,
    aplicaciones: estado.aplicaciones,
  }), [estado]);

  const ocupado = enviando || Boolean(formulario) || Boolean(cierre) || Boolean(anulacion);

  // -------------------------------------------------------------------------
  // Envío idempotente (único punto de escritura)
  // -------------------------------------------------------------------------
  async function ejecutar(accion, registroId, body) {
    if (enviandoRef.current) return null;
    const firma = firmaSanidad(accion, registroId, body);
    const clientOperationId = operacionesRef.current.idPara(accion, registroId, firma);
    if (!clientOperationId) return { exito: false, mensaje: MENSAJE_SIN_UUID };
    enviandoRef.current = true;
    setEnviando(true);
    setFallo(null);
    let resultado;
    try {
      const respuesta = await ENVIAR[accion](animalId, registroId, conOperacion(body, clientOperationId, identidadEsperadaDe(auth)));
      resultado = resultadoSanidad(accion, respuesta);
    } catch (error) {
      resultado = { exito: false, descartarOperacion: false, recargar: false, mensaje: mensajeDeExcepcion(error, MENSAJE_INCIERTO_SANIDAD) ?? MENSAJE_INCIERTO_SANIDAD };
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
    }
    operacionesRef.current.resolver(accion, registroId, resultado);
    if (resultado.recargar) cargar({ silencioso: true });
    if (resultado.recargarProductos) cargarProductos();
    return resultado;
  }

  function aplicarResultado(resultado, { cerrar, setErroresCampo }) {
    if (!resultado) return;
    if (resultado.exito) {
      cerrar();
      setAviso(resultado.mensaje);
      return;
    }
    if (resultado.campo && setErroresCampo) setErroresCampo((e) => ({ ...e, [resultado.campo]: resultado.mensaje }));
    setFallo(resultado.mensaje);
  }

  // -------------------------------------------------------------------------
  // Formularios de alta
  // -------------------------------------------------------------------------
  function abrir(tipo, extra = {}) {
    setAviso(null);
    setFallo(null);
    setErrores({});
    setFormulario(tipo);
    if (tipo === 'diagnostico') setForm(formInicialDiagnostico(limites.max));
    if (tipo === 'tratamiento') setForm({ ...formInicialTratamiento(limites.max), ...extra });
    if (tipo === 'aplicacion') setForm({ ...formInicialAplicacion(limites.max, extra.tipo ?? 'VACUNACION'), ...extra });
  }

  function cerrarFormulario() {
    if (enviando) return;
    setFormulario(null);
    setForm(null);
    setErrores({});
    setFallo(null);
  }

  const update = (campo, valor) => {
    setForm((f) => ({ ...f, [campo]: valor }));
    setErrores((e) => ({ ...e, [campo]: undefined }));
  };

  const uso = formulario === 'aplicacion' ? usoDeAplicacion(form?.tipo) : 'MEDICAMENTO';
  const usables = productosUsables(productos.lista, uso);
  const producto = form ? productoSeleccionado(form, productos.lista) : null;

  function onModoProducto(modo) {
    setForm((f) => {
      const base = { ...f, productoModo: modo, productoNombre: '', principioActivo: '', concentracion: '', presentacion: '', fabricante: '' };
      return formulario === 'aplicacion' ? aplicarProductoAlForm(base, null) : { ...base, productoId: '' };
    });
    setErrores({});
  }

  function onProducto(productoId) {
    const p = productos.lista.find((x) => String(x.productoId) === String(productoId)) ?? null;
    setForm((f) => (formulario === 'aplicacion' ? aplicarProductoAlForm(f, p) : { ...f, productoId: p ? String(p.productoId) : '' }));
    setErrores((e) => ({ ...e, productoId: undefined }));
  }

  async function enviarAlta(event) {
    event.preventDefault();
    if (enviandoRef.current || !form) return;
    const ctx = { ...limites, productos: productos.lista, diagnosticos: listas.diagnosticos, tratamientos: listas.tratamientos };
    const validacion = formulario === 'diagnostico' ? validarDiagnostico(form, ctx)
      : formulario === 'tratamiento' ? validarTratamiento(form, ctx)
        : validarAplicacion(form, ctx);
    setErrores(validacion.errores);
    if (!validacion.valido) {
      setFallo('Revisa los datos marcados.');
      return;
    }
    const body = formulario === 'diagnostico' ? buildDiagnosticoBody(form)
      : formulario === 'tratamiento' ? buildTratamientoBody(form)
        : buildAplicacionBody(form, productos.lista);
    const resultado = await ejecutar(formulario, null, body);
    aplicarResultado(resultado, { cerrar: () => { setFormulario(null); setForm(null); setErrores({}); }, setErroresCampo: setErrores });
  }

  // -------------------------------------------------------------------------
  // Cierre
  // -------------------------------------------------------------------------
  function abrirCierre(tipo, registro) {
    setAviso(null);
    setFallo(null);
    setCierre({ tipo, registro, form: formInicialCierre(limites.max), errores: {} });
  }

  async function enviarCierre(event) {
    event.preventDefault();
    if (enviandoRef.current || !cierre) return;
    const validacion = validarCierreSanidad(cierre.tipo, cierre.form, cierre.registro, { max: limites.max, aplicaciones: listas.aplicaciones });
    setCierre((c) => ({ ...c, errores: validacion.errores }));
    if (!validacion.valido) {
      setFallo('Revisa los datos marcados.');
      return;
    }
    const accion = cierre.tipo === 'DIAGNOSTICO' ? 'cerrarDiagnostico' : 'cerrarTratamiento';
    const resultado = await ejecutar(accion, cierre.registro[ID_REGISTRO[cierre.tipo]], buildCierreSanidadBody(cierre.form));
    aplicarResultado(resultado, {
      cerrar: () => setCierre(null),
      setErroresCampo: (fn) => setCierre((c) => (c ? { ...c, errores: fn(c.errores) } : c)),
    });
  }

  // -------------------------------------------------------------------------
  // Anulación (motivo + confirmación explícita)
  // -------------------------------------------------------------------------
  function abrirAnulacion(tipo, registro) {
    setAviso(null);
    setFallo(null);
    setAnulacion({ tipo, registro, motivo: '', confirmado: false, error: null });
  }

  async function confirmarAnulacion() {
    if (enviandoRef.current || !anulacion) return;
    const error = validarMotivoAnulacion(anulacion.motivo, anulacion.confirmado);
    if (error) {
      setAnulacion((a) => ({ ...a, error }));
      return;
    }
    const accion = { DIAGNOSTICO: 'anularDiagnostico', TRATAMIENTO: 'anularTratamiento', APLICACION: 'anularAplicacion' }[anulacion.tipo];
    const resultado = await ejecutar(accion, anulacion.registro[ID_REGISTRO[anulacion.tipo]], buildAnularSanidadBody(anulacion.motivo));
    aplicarResultado(resultado, { cerrar: () => setAnulacion(null) });
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------
  const deshabilitado = !acciones.habilitado;
  const accionesDe = (tipo, registro) => accionesRegistro(tipo, registro, acciones, listas);

  return (
    <section className="gan-sanidad" aria-labelledby="sanidad-titulo">
      <div className="gan-section-heading gan-sanidad-heading">
        <h3 id="sanidad-titulo">Sanidad</h3>
        <div className="gan-hato-actions">
          <button type="button" className="gan-secondary-button" onClick={() => cargar()} disabled={enviando || estado.status === 'loading'}>Actualizar</button>
          <Link className="gan-secondary-button" to="/ganaderia/sanidad/productos">Catálogo sanitario</Link>
        </div>
      </div>

      {acciones.avisos.map((texto) => <p key={texto} className="gan-hato-hint gan-sanidad-aviso">{texto}</p>)}
      <div aria-live="polite">{aviso ? <StatusMessage type="success">{aviso}</StatusMessage> : null}</div>

      {estado.status === 'loading' ? <StatusMessage>{TEXTO_CARGANDO_SANIDAD}</StatusMessage> : null}
      {estado.status === 'error' || estado.status === 'not_found' ? (
        <div className="gan-hato-actions">
          <StatusMessage type="error">{estado.mensaje}</StatusMessage>
          {estado.status === 'error' ? <button type="button" className="gan-secondary-button" onClick={() => cargar()}>Reintentar</button> : null}
        </div>
      ) : null}

      {estado.status === 'ok' ? (
        <>
          {sanidadVacia(estado) ? <p className="gan-hato-hint">Este animal no tiene registros sanitarios.</p> : null}

          {/* ----------------------------- Diagnósticos ----------------------------- */}
          <section className="gan-sanidad-seccion" aria-labelledby="sanidad-diagnosticos">
            <div className="gan-actividad-cabecera">
              <h4 id="sanidad-diagnosticos">Diagnósticos</h4>
              {acciones.registrarDiagnostico ? (
                <button type="button" className="gan-repro-accion" onClick={() => abrir('diagnostico')} disabled={deshabilitado || ocupado}>Nuevo diagnóstico</button>
              ) : null}
            </div>
            {formulario === 'diagnostico' && form ? (
              <FormDiagnostico form={form} errores={errores} update={update} limites={limites} enviando={enviando} deshabilitado={deshabilitado} fallo={fallo} onEnviar={enviarAlta} onCancelar={cerrarFormulario} />
            ) : null}
            {!listas.diagnosticos.length ? <p className="gan-hato-hint">{TEXTO_SIN_DIAGNOSTICOS}</p> : (
              <ul className="gan-repro-historial">
                {listas.diagnosticos.map((d) => {
                  const est = estadoDiagnostico(d);
                  const acc = accionesDe('DIAGNOSTICO', d);
                  return (
                    <li key={d.diagnosticoId} className={`gan-repro-evento${d.estadoRegistro === 'ANULADO' ? ' is-anulado' : ''}`} data-sanidad="diagnostico">
                      <div className="gan-actividad-cabecera">
                        <strong>{d.diagnostico}</strong>
                        <time className="gan-actividad-fecha" dateTime={d.fechaDiagnostico}>{formatFecha(d.fechaDiagnostico)}</time>
                      </div>
                      <p className="gan-repro-evento-estado"><Badge codigo={est.codigo}>{est.etiqueta}</Badge></p>
                      <Detalle filas={filasDiagnostico(d)} />
                      {d.observaciones ? <p className="gan-repro-observaciones">Observaciones: {d.observaciones}</p> : null}
                      <Detalle filas={filasCierre(d.cierre, 'DIAGNOSTICO')} />
                      <Anulacion registro={d} />
                      {cierre?.tipo === 'DIAGNOSTICO' && cierre.registro.diagnosticoId === d.diagnosticoId ? (
                        <FormCierre
                          tipo="DIAGNOSTICO"
                          titulo="Cerrar diagnóstico"
                          form={cierre.form}
                          errores={cierre.errores}
                          update={(campo, valor) => setCierre((c) => ({ ...c, form: { ...c.form, [campo]: valor }, errores: { ...c.errores, [campo]: undefined } }))}
                          max={limites.max}
                          enviando={enviando}
                          deshabilitado={deshabilitado}
                          fallo={fallo}
                          onEnviar={enviarCierre}
                          onCancelar={() => !enviando && setCierre(null)}
                        />
                      ) : (
                        <AccionesRegistro acciones={acc} habilitado={!deshabilitado} ocupado={ocupado} nombre="diagnóstico" onCerrar={() => abrirCierre('DIAGNOSTICO', d)} onAnular={() => abrirAnulacion('DIAGNOSTICO', d)} />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* ----------------------------- Tratamientos ----------------------------- */}
          <section className="gan-sanidad-seccion" aria-labelledby="sanidad-tratamientos">
            <div className="gan-actividad-cabecera">
              <h4 id="sanidad-tratamientos">Tratamientos</h4>
              {acciones.registrarTratamiento ? (
                <button type="button" className="gan-repro-accion" onClick={() => abrir('tratamiento')} disabled={deshabilitado || ocupado}>Nuevo tratamiento</button>
              ) : null}
            </div>
            {formulario === 'tratamiento' && form ? (
              <FormTratamiento
                form={form}
                errores={errores}
                update={update}
                limites={limites}
                diagnosticos={diagnosticosVinculables(listas.diagnosticos)}
                productosUsables={usables}
                productosEstado={productos.status}
                producto={producto}
                onModoProducto={onModoProducto}
                onProducto={onProducto}
                enviando={enviando}
                deshabilitado={deshabilitado}
                fallo={fallo}
                onEnviar={enviarAlta}
                onCancelar={cerrarFormulario}
              />
            ) : null}
            {!listas.tratamientos.length ? <p className="gan-hato-hint">{TEXTO_SIN_TRATAMIENTOS}</p> : (
              <ul className="gan-repro-historial">
                {listas.tratamientos.map((t) => {
                  const est = estadoTratamientoVisible(t);
                  const acc = accionesDe('TRATAMIENTO', t);
                  return (
                    <li key={t.tratamientoId} className={`gan-repro-evento${t.estadoRegistro === 'ANULADO' ? ' is-anulado' : ''}`} data-sanidad="tratamiento">
                      <div className="gan-actividad-cabecera">
                        <strong>{t.motivo}</strong>
                        <time className="gan-actividad-fecha" dateTime={t.fechaInicio}>Inicio {formatFecha(t.fechaInicio)}</time>
                      </div>
                      <p className="gan-repro-evento-estado"><Badge codigo={est.codigo}>{est.etiqueta}</Badge></p>
                      <Detalle filas={filasTratamiento(t, listas)} />
                      {t.observaciones ? <p className="gan-repro-observaciones">Observaciones: {t.observaciones}</p> : null}
                      <Detalle filas={filasCierre(t.cierre, 'TRATAMIENTO')} />
                      <Anulacion registro={t} />
                      {cierre?.tipo === 'TRATAMIENTO' && cierre.registro.tratamientoId === t.tratamientoId ? (
                        <FormCierre
                          tipo="TRATAMIENTO"
                          titulo="Cerrar tratamiento"
                          form={cierre.form}
                          errores={cierre.errores}
                          update={(campo, valor) => setCierre((c) => ({ ...c, form: { ...c.form, [campo]: valor }, errores: { ...c.errores, [campo]: undefined } }))}
                          max={limites.max}
                          enviando={enviando}
                          deshabilitado={deshabilitado}
                          fallo={fallo}
                          onEnviar={enviarCierre}
                          onCancelar={() => !enviando && setCierre(null)}
                        />
                      ) : (
                        <>
                          <AccionesRegistro acciones={acc} habilitado={!deshabilitado} ocupado={ocupado} nombre="tratamiento" onCerrar={() => abrirCierre('TRATAMIENTO', t)} onAnular={() => abrirAnulacion('TRATAMIENTO', t)} />
                          {acciones.registrarAplicacion && t.estadoRegistro === 'ACTIVO' && !t.cierre ? (
                            <div className="gan-repro-evento-acciones">
                              <button
                                type="button"
                                className="gan-repro-accion"
                                onClick={() => abrir('aplicacion', { tipo: 'MEDICAMENTO', tratamientoId: String(t.tratamientoId) })}
                                disabled={deshabilitado || ocupado}
                              >
                                Registrar aplicación del tratamiento
                              </button>
                            </div>
                          ) : null}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* ----------------------------- Aplicaciones ----------------------------- */}
          <section className="gan-sanidad-seccion" aria-labelledby="sanidad-aplicaciones">
            <div className="gan-actividad-cabecera">
              <h4 id="sanidad-aplicaciones">Aplicaciones</h4>
              {acciones.registrarAplicacion ? (
                <button type="button" className="gan-repro-accion" onClick={() => abrir('aplicacion')} disabled={deshabilitado || ocupado}>Nueva aplicación</button>
              ) : null}
            </div>
            {formulario === 'aplicacion' && form ? (
              <FormAplicacion
                form={form}
                errores={errores}
                update={update}
                onTipo={(tipo) => {
                  setForm((f) => cambiarTipoAplicacion(f, tipo, productos.lista));
                  setErrores({});
                }}
                limites={limites}
                tratamientos={tratamientosVinculables(listas.tratamientos)}
                productosUsables={usables}
                productosEstado={productos.status}
                producto={producto}
                ajustado={retiroAjustado(form, producto)}
                onModoProducto={onModoProducto}
                onProducto={onProducto}
                onRetiro={(clave, campo, valor) => {
                  setForm((f) => cambiarRetiro(f, clave, campo, valor, productoSeleccionado(f, productos.lista)));
                  setErrores((e) => ({ ...e, [`retiro${clave}${campo}`]: undefined, retiroAjusteMotivo: undefined }));
                }}
                enviando={enviando}
                deshabilitado={deshabilitado}
                fallo={fallo}
                onEnviar={enviarAlta}
                onCancelar={cerrarFormulario}
              />
            ) : null}
            {!listas.aplicaciones.length ? <p className="gan-hato-hint">{TEXTO_SIN_APLICACIONES}</p> : (
              <ul className="gan-repro-historial">
                {listas.aplicaciones.map((a) => {
                  const est = estadoAplicacion(a);
                  const acc = accionesDe('APLICACION', a);
                  return (
                    <li key={a.aplicacionId} className={`gan-repro-evento${a.estadoRegistro === 'ANULADO' ? ' is-anulado' : ''}`} data-sanidad="aplicacion" data-tipo={a.tipo}>
                      <div className="gan-actividad-cabecera">
                        <strong>{ETIQUETAS_TIPO_APLICACION[a.tipo] ?? 'Aplicación'} · {a.productoNombre}</strong>
                        <time className="gan-actividad-fecha" dateTime={a.fechaAplicacion}>{fechaHoraAplicacion(a)}</time>
                      </div>
                      <p className="gan-repro-evento-estado"><Badge codigo={est.codigo}>{est.etiqueta}</Badge></p>
                      <Detalle filas={filasAplicacion(a, listas)} />
                      <RetiroAplicacion retiro={a.retiro} />
                      {a.observaciones ? <p className="gan-repro-observaciones">Observaciones: {a.observaciones}</p> : null}
                      <Anulacion registro={a} />
                      <AccionesRegistro acciones={acc} habilitado={!deshabilitado} ocupado={ocupado} nombre="aplicación" onCerrar={() => {}} onAnular={() => abrirAnulacion('APLICACION', a)} />
                    </li>
                  );
                })}
              </ul>
            )}
            {listas.aplicaciones.length ? <p className="gan-hato-hint">{AVISO_RETIRO}</p> : null}
          </section>
        </>
      ) : null}

      {anulacion ? (
        <DialogoAnularSanidad
          titulo={`Anular ${NOMBRE_REGISTRO[anulacion.tipo]}`}
          descripcion={`Vas a anular este registro de ${NOMBRE_REGISTRO[anulacion.tipo]}.`}
          motivo={anulacion.motivo}
          setMotivo={(motivo) => setAnulacion((a) => ({ ...a, motivo, error: null }))}
          confirmado={anulacion.confirmado}
          setConfirmado={(confirmado) => setAnulacion((a) => ({ ...a, confirmado, error: null }))}
          error={anulacion.error}
          fallo={fallo}
          enviando={enviando}
          deshabilitado={deshabilitado}
          onCancelar={() => {
            if (enviando) return;
            setAnulacion(null);
            setFallo(null);
          }}
          onConfirmar={confirmarAnulacion}
        />
      ) : null}
      {formulario === null && cierre === null && anulacion === null && fallo ? <StatusMessage type="error">{fallo}</StatusMessage> : null}
    </section>
  );
}
