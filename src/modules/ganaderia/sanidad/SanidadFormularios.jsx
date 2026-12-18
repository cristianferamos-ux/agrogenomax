// FASE 6B -- formularios de la pestaña Sanidad: diagnóstico, tratamiento,
// aplicación, cierre (diagnóstico / tratamiento) y diálogo de anulación.
// Presentacionales: el estado, la validación y el envío viven en
// HatoSanidadPanel + sanidadModel.js. Un solo envío a la vez (botón
// deshabilitado + aria-busy mientras `enviando`).
import { useEffect, useRef } from 'react';
import { StatusMessage } from '../components/FormField.jsx';
import { formatFecha } from '../hato/pesajesModel.js';
import { Campo, CampoArea, CampoSelect, DosisUnidadVia, ProductoCampos, RetiroCampos } from './SanidadCampos.jsx';
import {
  AVISO_RETIRO,
  LIMITES_SANIDAD,
  OPCIONES_RESULTADO_DIAGNOSTICO,
  OPCIONES_RESULTADO_TRATAMIENTO,
  OPCIONES_SEVERIDAD,
  OPCIONES_TIPO_APLICACION,
  finPrevistoForm,
} from './sanidadModel.js';

function Acciones({ enviando, deshabilitado, textoEnviar, onCancelar }) {
  return (
    <div className="gan-hato-actions gan-repro-form-acciones">
      <button type="submit" className="gan-submit" disabled={enviando || deshabilitado} aria-busy={enviando ? 'true' : undefined}>
        {enviando ? 'Guardando…' : textoEnviar}
      </button>
      <button type="button" className="gan-secondary-button" onClick={onCancelar} disabled={enviando}>Cancelar</button>
    </div>
  );
}

function Fallo({ fallo }) {
  return <div aria-live="polite">{fallo ? <StatusMessage type="error">{fallo}</StatusMessage> : null}</div>;
}

function Profesional({ prefijo, form, errores, update, disabled }) {
  return (
    <div className="gan-repro-form-grid">
      <Campo id={`${prefijo}-profesional`} label="Profesional" value={form.profesional} onChange={(v) => update('profesional', v)} error={errores.profesional} maxLength={LIMITES_SANIDAD.profesional} disabled={disabled} />
      <Campo id={`${prefijo}-profesionalRegistro`} label="Registro profesional" value={form.profesionalRegistro} onChange={(v) => update('profesionalRegistro', v)} error={errores.profesionalRegistro} maxLength={LIMITES_SANIDAD.profesionalRegistro} disabled={disabled} />
      <Campo id={`${prefijo}-responsable`} label="Responsable" value={form.responsable} onChange={(v) => update('responsable', v)} error={errores.responsable} required maxLength={LIMITES_SANIDAD.responsable} disabled={disabled} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Diagnóstico
// ---------------------------------------------------------------------------

export function FormDiagnostico({ form, errores, update, limites, enviando, deshabilitado, fallo, onEnviar, onCancelar }) {
  const p = 'san-diag';
  return (
    <form className="gan-form gan-repro-form gan-sanidad-form" onSubmit={onEnviar} noValidate aria-label="Registrar diagnóstico">
      <h4>Nuevo diagnóstico</h4>
      <div className="gan-repro-form-grid">
        <Campo id={`${p}-fecha`} label="Fecha" type="date" value={form.fechaDiagnostico} min={limites.min} max={limites.max} onChange={(v) => update('fechaDiagnostico', v)} error={errores.fechaDiagnostico} required disabled={enviando} />
        <Campo id={`${p}-diagnostico`} label="Diagnóstico" value={form.diagnostico} onChange={(v) => update('diagnostico', v)} error={errores.diagnostico} required maxLength={LIMITES_SANIDAD.diagnostico} disabled={enviando} />
        <CampoSelect id={`${p}-severidad`} label="Severidad" value={form.severidad} onChange={(v) => update('severidad', v)} error={errores.severidad} opciones={OPCIONES_SEVERIDAD} vacio="Sin dato" disabled={enviando} />
      </div>
      <CampoArea id={`${p}-sintomas`} label="Síntomas" value={form.sintomas} onChange={(v) => update('sintomas', v)} error={errores.sintomas} maxLength={LIMITES_SANIDAD.sintomas} disabled={enviando} />
      <Profesional prefijo={p} form={form} errores={errores} update={update} disabled={enviando} />
      <CampoArea id={`${p}-observaciones`} label="Observaciones" value={form.observaciones} onChange={(v) => update('observaciones', v)} error={errores.observaciones} maxLength={LIMITES_SANIDAD.observaciones} disabled={enviando} />
      <Fallo fallo={fallo} />
      <Acciones enviando={enviando} deshabilitado={deshabilitado} textoEnviar="Registrar diagnóstico" onCancelar={onCancelar} />
    </form>
  );
}

// ---------------------------------------------------------------------------
// Tratamiento
// ---------------------------------------------------------------------------

export function FormTratamiento({ form, errores, update, limites, diagnosticos, productosUsables, productosEstado, producto, onModoProducto, onProducto, enviando, deshabilitado, fallo, onEnviar, onCancelar }) {
  const p = 'san-trat';
  const fin = finPrevistoForm(form);
  return (
    <form className="gan-form gan-repro-form gan-sanidad-form" onSubmit={onEnviar} noValidate aria-label="Registrar tratamiento">
      <h4>Nuevo tratamiento</h4>
      <div className="gan-repro-form-grid">
        <CampoSelect
          id={`${p}-diagnosticoId`}
          label="Diagnóstico relacionado"
          value={form.diagnosticoId}
          onChange={(v) => update('diagnosticoId', v)}
          error={errores.diagnosticoId}
          opciones={diagnosticos.map((d) => ({ value: String(d.diagnosticoId), label: `${d.diagnostico} · ${formatFecha(d.fechaDiagnostico)}${d.cierre ? ' (cerrado)' : ''}` }))}
          vacio="Sin diagnóstico relacionado"
          disabled={enviando}
        />
        <Campo id={`${p}-motivo`} label="Motivo" value={form.motivo} onChange={(v) => update('motivo', v)} error={errores.motivo} required maxLength={LIMITES_SANIDAD.motivo} disabled={enviando} />
        <Campo id={`${p}-fechaInicio`} label="Fecha de inicio" type="date" value={form.fechaInicio} min={limites.min} max={limites.max} onChange={(v) => update('fechaInicio', v)} error={errores.fechaInicio} required disabled={enviando} />
      </div>
      <ProductoCampos
        prefijo={p}
        form={form}
        errores={errores}
        productosUsables={productosUsables}
        productosEstado={productosEstado}
        producto={producto}
        onModo={onModoProducto}
        onProducto={onProducto}
        update={update}
        conAplicacion={false}
        disabled={enviando}
      />
      <DosisUnidadVia prefijo={p} form={form} errores={errores} update={update} disabled={enviando} />
      <div className="gan-repro-form-grid">
        <Campo id={`${p}-frecuenciaHoras`} label="Frecuencia (cada cuántas horas)" type="number" inputMode="numeric" min={1} step={1} value={form.frecuenciaHoras} onChange={(v) => update('frecuenciaHoras', v)} error={errores.frecuenciaHoras} disabled={enviando} />
        <Campo id={`${p}-duracionDias`} label="Duración (días)" type="number" inputMode="numeric" min={1} step={1} value={form.duracionDias} onChange={(v) => update('duracionDias', v)} error={errores.duracionDias} disabled={enviando} />
      </div>
      {fin ? <p className="gan-hato-hint" data-fin-previsto={fin}>Fin previsto: {formatFecha(fin)} (derivado de la fecha de inicio y la duración).</p> : null}
      <Profesional prefijo={p} form={form} errores={errores} update={update} disabled={enviando} />
      <CampoArea id={`${p}-observaciones`} label="Observaciones" value={form.observaciones} onChange={(v) => update('observaciones', v)} error={errores.observaciones} maxLength={LIMITES_SANIDAD.observaciones} disabled={enviando} />
      <Fallo fallo={fallo} />
      <Acciones enviando={enviando} deshabilitado={deshabilitado} textoEnviar="Registrar tratamiento" onCancelar={onCancelar} />
    </form>
  );
}

// ---------------------------------------------------------------------------
// Aplicación (vacunación / medicamento)
// ---------------------------------------------------------------------------

export function FormAplicacion({ form, errores, update, onTipo, limites, tratamientos, productosUsables, productosEstado, producto, ajustado, onModoProducto, onProducto, onRetiro, enviando, deshabilitado, fallo, onEnviar, onCancelar }) {
  const p = 'san-apl';
  const vacunacion = form.tipo === 'VACUNACION';
  return (
    <form className="gan-form gan-repro-form gan-sanidad-form" onSubmit={onEnviar} noValidate aria-label="Registrar aplicación">
      <h4>Nueva aplicación</h4>
      <div className="gan-repro-form-grid">
        <CampoSelect id={`${p}-tipo`} label="Tipo" value={form.tipo} onChange={onTipo} error={errores.tipo} required opciones={OPCIONES_TIPO_APLICACION} vacio={null} disabled={enviando} />
        {!vacunacion ? (
          <CampoSelect
            id={`${p}-tratamientoId`}
            label="Tratamiento"
            value={form.tratamientoId}
            onChange={(v) => update('tratamientoId', v)}
            error={errores.tratamientoId}
            opciones={tratamientos.map((t) => ({ value: String(t.tratamientoId), label: `${t.motivo} · ${t.productoNombre} · ${formatFecha(t.fechaInicio)}` }))}
            vacio="Sin tratamiento"
            disabled={enviando}
          />
        ) : null}
        <Campo id={`${p}-fechaAplicacion`} label="Fecha" type="date" value={form.fechaAplicacion} min={limites.min} max={limites.max} onChange={(v) => update('fechaAplicacion', v)} error={errores.fechaAplicacion} required disabled={enviando} />
        <Campo id={`${p}-horaAplicacion`} label="Hora" type="time" value={form.horaAplicacion} onChange={(v) => update('horaAplicacion', v)} error={errores.horaAplicacion} disabled={enviando} />
      </div>
      <ProductoCampos
        prefijo={p}
        form={form}
        errores={errores}
        productosUsables={productosUsables}
        productosEstado={productosEstado}
        producto={producto}
        onModo={onModoProducto}
        onProducto={onProducto}
        update={update}
        conAplicacion
        disabled={enviando}
      />
      <div className="gan-repro-form-grid">
        <Campo
          id={`${p}-enfermedadObjetivo`}
          label="Enfermedad objetivo"
          value={form.enfermedadObjetivo}
          onChange={(v) => update('enfermedadObjetivo', v)}
          error={errores.enfermedadObjetivo}
          required={vacunacion}
          maxLength={LIMITES_SANIDAD.enfermedadObjetivo}
          disabled={enviando}
        />
        <Campo id={`${p}-loteProducto`} label="Lote" value={form.loteProducto} onChange={(v) => update('loteProducto', v)} error={errores.loteProducto} maxLength={LIMITES_SANIDAD.loteProducto} disabled={enviando} />
        <Campo id={`${p}-fechaVencimientoProducto`} label="Vencimiento del producto" type="date" value={form.fechaVencimientoProducto} onChange={(v) => update('fechaVencimientoProducto', v)} error={errores.fechaVencimientoProducto} disabled={enviando} />
        <Campo id={`${p}-proximaDosis`} label="Próxima dosis" type="date" value={form.proximaDosis} min={form.fechaAplicacion || undefined} onChange={(v) => update('proximaDosis', v)} error={errores.proximaDosis} disabled={enviando} />
      </div>
      <DosisUnidadVia prefijo={p} form={form} errores={errores} update={update} disabled={enviando} />
      <RetiroCampos prefijo={p} clave="Leche" titulo="Retiro de leche" unidad="horas" form={form} errores={errores} onCambio={onRetiro} producto={producto} conOrigen disabled={enviando} />
      <RetiroCampos prefijo={p} clave="Carne" titulo="Retiro de carne" unidad="días" form={form} errores={errores} onCambio={onRetiro} producto={producto} conOrigen disabled={enviando} />
      {ajustado ? (
        <CampoArea id={`${p}-retiroAjusteMotivo`} label="Motivo del ajuste" value={form.retiroAjusteMotivo} onChange={(v) => update('retiroAjusteMotivo', v)} error={errores.retiroAjusteMotivo} required maxLength={LIMITES_SANIDAD.retiroAjusteMotivo} rows={2} disabled={enviando} />
      ) : null}
      <p className="gan-hato-hint">{AVISO_RETIRO}</p>
      <div className="gan-repro-form-grid">
        <Campo id={`${p}-responsable`} label="Responsable" value={form.responsable} onChange={(v) => update('responsable', v)} error={errores.responsable} required maxLength={LIMITES_SANIDAD.responsable} disabled={enviando} />
      </div>
      <CampoArea id={`${p}-observaciones`} label="Observaciones" value={form.observaciones} onChange={(v) => update('observaciones', v)} error={errores.observaciones} maxLength={LIMITES_SANIDAD.observaciones} disabled={enviando} />
      <Fallo fallo={fallo} />
      <Acciones enviando={enviando} deshabilitado={deshabilitado} textoEnviar="Registrar aplicación" onCancelar={onCancelar} />
    </form>
  );
}

// ---------------------------------------------------------------------------
// Cierre único (diagnóstico / tratamiento)
// ---------------------------------------------------------------------------

export function FormCierre({ tipo, titulo, form, errores, update, max, enviando, deshabilitado, fallo, onEnviar, onCancelar }) {
  const p = `san-cierre-${tipo.toLowerCase()}`;
  const tratamiento = tipo === 'TRATAMIENTO';
  return (
    <form className="gan-form gan-repro-form gan-sanidad-form" onSubmit={onEnviar} noValidate aria-label={titulo}>
      <h4>{titulo}</h4>
      <p className="gan-hato-hint">El cierre es único y no se edita después.</p>
      <div className="gan-repro-form-grid">
        <CampoSelect
          id={`${p}-resultado`}
          label="Resultado"
          value={form.resultado}
          onChange={(v) => update('resultado', v)}
          error={errores.resultado}
          required
          opciones={tratamiento ? OPCIONES_RESULTADO_TRATAMIENTO : OPCIONES_RESULTADO_DIAGNOSTICO}
          disabled={enviando}
        />
        <Campo id={`${p}-fecha`} label="Fecha de cierre" type="date" value={form.fecha} max={max} onChange={(v) => update('fecha', v)} error={errores.fecha} required disabled={enviando} />
      </div>
      <CampoArea
        id={`${p}-observaciones`}
        label={tratamiento && form.resultado === 'SUSPENDIDO' ? 'Observaciones (motivo de la suspensión)' : 'Observaciones'}
        value={form.observaciones}
        onChange={(v) => update('observaciones', v)}
        error={errores.observaciones}
        required={tratamiento && form.resultado === 'SUSPENDIDO'}
        maxLength={LIMITES_SANIDAD.observaciones}
        disabled={enviando}
      />
      <Fallo fallo={fallo} />
      <Acciones enviando={enviando} deshabilitado={deshabilitado} textoEnviar="Confirmar cierre" onCancelar={onCancelar} />
    </form>
  );
}

// ---------------------------------------------------------------------------
// Anulación (alertdialog): motivo obligatorio + confirmación explícita
// ---------------------------------------------------------------------------

export function DialogoAnularSanidad({ titulo, descripcion, motivo, setMotivo, confirmado, setConfirmado, error, fallo, enviando, deshabilitado, onCancelar, onConfirmar }) {
  const dialogRef = useRef(null);
  const motivoRef = useRef(null);

  useEffect(() => {
    motivoRef.current?.focus();
  }, []);

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!enviando) onCancelar();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = [...(dialogRef.current?.querySelectorAll('textarea, input, button:not([disabled])') ?? [])];
    if (!focusables.length) return;
    const primero = focusables[0];
    const ultimo = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === primero) {
      event.preventDefault();
      ultimo.focus();
    } else if (!event.shiftKey && document.activeElement === ultimo) {
      event.preventDefault();
      primero.focus();
    }
  }

  return (
    <div className="gan-cierre-overlay">
      <div
        ref={dialogRef}
        className="gan-cierre-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="san-anular-titulo"
        aria-describedby="san-anular-texto"
        onKeyDown={onKeyDown}
      >
        <h3 id="san-anular-titulo">{titulo}</h3>
        <p id="san-anular-texto">
          {descripcion} El registro no se elimina: queda en el historial marcado como anulado. La anulación no se puede revertir.
        </p>
        <label className="gan-field" htmlFor="san-anular-motivo">
          <span>Motivo<b>*</b></span>
          <textarea
            id="san-anular-motivo"
            ref={motivoRef}
            rows={3}
            value={motivo}
            maxLength={LIMITES_SANIDAD.motivoAnulacion}
            required
            disabled={enviando}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? 'san-anular-motivo-error' : undefined}
            onChange={(event) => setMotivo(event.target.value)}
          />
          {error ? <span id="san-anular-motivo-error" className="gan-field-error" role="alert">{error}</span> : null}
        </label>
        <label className="gan-repro-confirmar" htmlFor="san-anular-confirmo">
          <input id="san-anular-confirmo" type="checkbox" checked={confirmado} disabled={enviando} onChange={(event) => setConfirmado(event.target.checked)} />
          <span>Confirmo que quiero anular este registro.</span>
        </label>
        <Fallo fallo={fallo} />
        <div className="gan-hato-actions gan-cierre-dialog-acciones">
          <button type="button" className="gan-secondary-button" onClick={onCancelar} disabled={enviando}>Cancelar</button>
          <button
            type="button"
            className="gan-submit gan-cierre-confirmar"
            onClick={onConfirmar}
            disabled={enviando || deshabilitado || !confirmado}
            aria-busy={enviando ? 'true' : undefined}
          >
            {enviando ? 'Anulando…' : 'Confirmar anulación'}
          </button>
        </div>
      </div>
    </div>
  );
}
