// FASE 6B -- campos reutilizables de los formularios de Sanidad (ficha del
// animal y catálogo). Mismas clases que el resto de Ganadería (gan-field,
// gan-field-error, gan-hato-hint): no es un sistema visual paralelo.
import {
  MODOS_PRODUCTO,
  MODOS_RETIRO,
  OPCIONES_MODO_RETIRO,
  OPCIONES_ORIGEN_RETIRO,
  OPCIONES_UNIDAD,
  OPCIONES_VIA,
  ETIQUETAS_TIPO_PRODUCTO,
  etiquetaUnidad,
  origenesRetiroDisponibles,
  retiroFijadoAlProducto,
  textoRetiro,
} from './sanidadModel.js';

export function campoError(id, mensaje) {
  return mensaje ? <span id={id} className="gan-field-error" role="alert">{mensaje}</span> : null;
}

function aria(id, error, ayuda = null) {
  const describedBy = [error ? `${id}-error` : null, ayuda ? `${id}-ayuda` : null].filter(Boolean).join(' ');
  return { 'aria-invalid': error ? 'true' : undefined, 'aria-describedby': describedBy || undefined };
}

/** Texto de una línea / número / fecha / hora. */
export function Campo({ id, label, value, onChange, error, required = false, type = 'text', maxLength, min, max, step, inputMode, disabled, ayuda }) {
  return (
    <label className="gan-field" htmlFor={id}>
      <span>{label}{required ? <b>*</b> : <span className="gan-hato-hint"> (opcional)</span>}</span>
      <input
        id={id}
        type={type}
        value={value ?? ''}
        maxLength={maxLength}
        min={min}
        max={max}
        step={step}
        inputMode={inputMode}
        required={required}
        disabled={disabled}
        autoComplete="off"
        {...aria(id, error, ayuda)}
        onChange={(event) => onChange(event.target.value)}
      />
      {ayuda ? <span id={`${id}-ayuda`} className="gan-hato-hint">{ayuda}</span> : null}
      {campoError(`${id}-error`, error)}
    </label>
  );
}

export function CampoArea({ id, label, value, onChange, error, required = false, maxLength, rows = 3, disabled }) {
  const largo = String(value ?? '').trim().length;
  return (
    <label className="gan-field" htmlFor={id}>
      <span>{label}{required ? <b>*</b> : <span className="gan-hato-hint"> (opcional)</span>}</span>
      <textarea
        id={id}
        rows={rows}
        value={value ?? ''}
        maxLength={maxLength}
        required={required}
        disabled={disabled}
        {...aria(id, error, maxLength ? true : null)}
        onChange={(event) => onChange(event.target.value)}
      />
      {maxLength ? <span id={`${id}-ayuda`} className="gan-hato-hint">{largo}/{maxLength}</span> : null}
      {campoError(`${id}-error`, error)}
    </label>
  );
}

export function CampoSelect({ id, label, value, onChange, error, required = false, opciones, vacio = 'Selecciona...', disabled }) {
  return (
    <label className="gan-field" htmlFor={id}>
      <span>{label}{required ? <b>*</b> : <span className="gan-hato-hint"> (opcional)</span>}</span>
      <select id={id} value={value ?? ''} required={required} disabled={disabled} {...aria(id, error)} onChange={(event) => onChange(event.target.value)}>
        {vacio !== null ? <option value="">{vacio}</option> : null}
        {opciones.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {campoError(`${id}-error`, error)}
    </label>
  );
}

/** Dosis + unidad (+ otra) + vía (+ otra). */
export function DosisUnidadVia({ prefijo, form, errores, update, disabled }) {
  return (
    <div className="gan-repro-form-grid">
      <Campo id={`${prefijo}-dosis`} label="Dosis" value={form.dosis} onChange={(v) => update('dosis', v)} error={errores.dosis} required inputMode="decimal" disabled={disabled} />
      <CampoSelect id={`${prefijo}-unidad`} label="Unidad" value={form.unidad} onChange={(v) => update('unidad', v)} error={errores.unidad} required opciones={OPCIONES_UNIDAD} disabled={disabled} />
      {form.unidad === 'OTRA' ? (
        <Campo id={`${prefijo}-unidadOtra`} label="Otra unidad" value={form.unidadOtra} onChange={(v) => update('unidadOtra', v)} error={errores.unidadOtra} required maxLength={40} disabled={disabled} />
      ) : null}
      <CampoSelect id={`${prefijo}-via`} label="Vía" value={form.via} onChange={(v) => update('via', v)} error={errores.via} required opciones={OPCIONES_VIA} disabled={disabled} />
      {form.via === 'OTRA' ? (
        <Campo id={`${prefijo}-viaOtra`} label="Otra vía" value={form.viaOtra} onChange={(v) => update('viaOtra', v)} error={errores.viaOtra} required maxLength={40} disabled={disabled} />
      ) : null}
    </div>
  );
}

/** Datos del catálogo que fija el producto: SOLO lectura (snapshot del servidor). */
function SnapshotCatalogo({ producto, conAplicacion }) {
  if (!producto) return null;
  const filas = [
    ['Tipo', ETIQUETAS_TIPO_PRODUCTO[producto.tipo] ?? producto.tipo],
    ['Principio activo', producto.principioActivo],
    ['Concentración', producto.concentracion],
    ['Unidad', producto.unidad ? etiquetaUnidad(producto.unidad, producto.unidadOtra) : null],
    ...(conAplicacion ? [['Presentación', producto.presentacion], ['Fabricante', producto.fabricante]] : []),
    ['Retiro leche (catálogo)', textoRetiro(producto.retiroLecheHoras ?? null, 'leche')],
    ['Retiro carne (catálogo)', textoRetiro(producto.retiroCarneDias ?? null, 'carne')],
  ].filter(([, v]) => v);
  return (
    <dl className="gan-repro-detalle gan-sanidad-snapshot" aria-label="Datos del catálogo (no editables)">
      {filas.map(([label, valor]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{valor}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Producto: CATÁLOGO (producto activo y compatible; sus datos se muestran de
 * solo lectura y NO se envían) o PRODUCTO LIBRE (nombre, principio activo,
 * concentración y, en aplicaciones, presentación y fabricante).
 */
export function ProductoCampos({ prefijo, form, errores, productosUsables, productosEstado, producto, onModo, onProducto, update, conAplicacion, disabled }) {
  const catalogo = form.productoModo === MODOS_PRODUCTO.CATALOGO;
  return (
    <fieldset className="gan-sanidad-fieldset">
      <legend>Producto</legend>
      <div className="gan-segment" role="radiogroup" aria-label="Origen del producto">
        {[[MODOS_PRODUCTO.CATALOGO, 'Del catálogo'], [MODOS_PRODUCTO.LIBRE, 'Producto libre']].map(([modo, label]) => (
          <label key={modo} className={form.productoModo === modo ? 'is-active' : undefined}>
            <input type="radio" name={`${prefijo}-productoModo`} value={modo} checked={form.productoModo === modo} disabled={disabled} onChange={() => onModo(modo)} />
            {label}
          </label>
        ))}
      </div>
      {catalogo ? (
        <>
          {productosEstado === 'loading' ? <p className="gan-hato-hint">Cargando catálogo…</p> : null}
          {productosEstado === 'error' ? <p className="gan-hato-hint">No fue posible cargar el catálogo. Puedes registrar un producto libre.</p> : null}
          {productosEstado === 'ok' && !productosUsables.length ? (
            <p className="gan-hato-hint">No hay productos activos compatibles en el catálogo. Usa un producto libre o créalo en el catálogo sanitario.</p>
          ) : null}
          <CampoSelect
            id={`${prefijo}-productoId`}
            label="Producto del catálogo"
            value={form.productoId}
            onChange={onProducto}
            error={errores.productoId}
            required
            opciones={productosUsables.map((p) => ({ value: String(p.productoId), label: [p.nombreComercial, p.concentracion, p.presentacion].filter(Boolean).join(' · ') }))}
            disabled={disabled || productosEstado !== 'ok'}
          />
          <SnapshotCatalogo producto={producto} conAplicacion={conAplicacion} />
        </>
      ) : (
        <div className="gan-repro-form-grid">
          <Campo id={`${prefijo}-productoNombre`} label="Nombre del producto" value={form.productoNombre} onChange={(v) => update('productoNombre', v)} error={errores.productoNombre} required maxLength={160} disabled={disabled} />
          <Campo id={`${prefijo}-principioActivo`} label="Principio activo" value={form.principioActivo} onChange={(v) => update('principioActivo', v)} error={errores.principioActivo} maxLength={200} disabled={disabled} />
          <Campo id={`${prefijo}-concentracion`} label="Concentración" value={form.concentracion} onChange={(v) => update('concentracion', v)} error={errores.concentracion} maxLength={80} disabled={disabled} />
          {conAplicacion ? (
            <>
              <Campo id={`${prefijo}-presentacion`} label="Presentación" value={form.presentacion} onChange={(v) => update('presentacion', v)} error={errores.presentacion} maxLength={120} disabled={disabled} />
              <Campo id={`${prefijo}-fabricante`} label="Fabricante" value={form.fabricante} onChange={(v) => update('fabricante', v)} error={errores.fabricante} maxLength={120} disabled={disabled} />
            </>
          ) : null}
        </div>
      )}
    </fieldset>
  );
}

/**
 * Un retiro (leche en horas / carne en días): modo explícito
 * DESCONOCIDO | 0 | duración, más su origen. NULL y 0 nunca se confunden.
 * `conOrigen` = formulario de aplicación (el catálogo no registra origen).
 */
export function RetiroCampos({ prefijo, clave, titulo, unidad, form, errores, onCambio, producto = null, conOrigen = false, disabled }) {
  const modo = form[`retiro${clave}Modo`];
  const idBase = `${prefijo}-retiro${clave}`;
  const disponibles = origenesRetiroDisponibles(form, producto, clave);
  const opcionesOrigen = OPCIONES_ORIGEN_RETIRO.filter((o) => disponibles.includes(o.value));
  // Origen PRODUCTO: el valor es el del catálogo y no se edita.
  const fijado = conOrigen && retiroFijadoAlProducto(form, producto, clave);
  return (
    <fieldset className="gan-sanidad-fieldset">
      <legend>{titulo}</legend>
      <div className="gan-repro-form-grid">
        <CampoSelect
          id={`${idBase}Modo`}
          label="Retiro"
          value={modo}
          onChange={(v) => onCambio(clave, 'Modo', v)}
          opciones={OPCIONES_MODO_RETIRO}
          vacio={null}
          required
          disabled={disabled || fijado}
        />
        {modo === MODOS_RETIRO.VALOR ? (
          <Campo
            id={`${idBase}Valor`}
            label={`Duración registrada (${unidad})`}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={form[`retiro${clave}Valor`]}
            onChange={(v) => onCambio(clave, 'Valor', v)}
            error={errores[`retiro${clave}Valor`]}
            required
            disabled={disabled || fijado}
          />
        ) : null}
        {conOrigen && modo !== MODOS_RETIRO.DESCONOCIDO ? (
          <CampoSelect
            id={`${idBase}Origen`}
            label="Origen del retiro"
            value={form[`retiro${clave}Origen`]}
            onChange={(v) => onCambio(clave, 'Origen', v)}
            error={errores[`retiro${clave}Origen`]}
            opciones={opcionesOrigen}
            required
            disabled={disabled}
          />
        ) : null}
      </div>
      {fijado ? <p className="gan-hato-hint">Valor del catálogo. Para indicar otro valor elige origen Profesional o Manual.</p> : null}
    </fieldset>
  );
}
