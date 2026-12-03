// FASE 1D.2 -- modelo PURO de la pestaña "Actividad" (sin React ni red).
// Presenta los eventos YA normalizados por el servidor (GET
// /api/ganaderia/animales/:id/timeline): nunca recalcula pesajes ni GMD
// (vienen del motor canónico) y nunca muestra datos técnicos.
import { TEXTO_MEDICION_NO_USADA } from './pesajesAnulacionModel.js';
import { formatDias, formatDiferenciaKg, formatFecha, formatGmd } from './pesajesModel.js';

export const TEXTO_CARGANDO_ACTIVIDAD = 'Cargando actividad…';
export const TEXTO_SIN_ACTIVIDAD = 'No hay actividad registrada.';
export const TEXTO_ERROR_ACTIVIDAD = 'No fue posible cargar la actividad.';

// Etiqueta de categoría en TEXTO (no depender solo del color/icono).
const ETIQUETAS = Object.freeze({
  ANIMAL_REGISTRADO: 'Registro',
  ANIMAL_CORREGIDO: 'Corrección',
  ANIMAL_ANULADO: 'Anulación',
  PESAJE_REGISTRADO: 'Pesaje',
  // FASE 5B: la anulación de un pesaje es un hecho aparte (insignia "Anulado").
  PESAJE_ANULADO: 'Pesaje',
  QR_ASIGNADO: 'Chapeta QR',
  QR_DESASIGNADO: 'Chapeta QR',
  QR_REEMPLAZADO: 'Chapeta QR',
  // FASE 2B: el cierre del animal tiene etiqueta propia (nunca "Actividad").
  ANIMAL_SALIDO: 'Salida',
  ANIMAL_MUERTO: 'Muerte',
  // FASE 4B: eventos reproductivos (tipos del timeline de la Fase 4A).
  CELO: 'Celo observado',
  SERVICIO: 'Servicio por monta',
  INSEMINACION: 'Inseminación artificial',
  IATF: 'IATF',
  TRANSFERENCIA_EMBRION: 'Transferencia de embrión',
  PRENEZ: 'Diagnóstico de preñez',
  ABORTO: 'Aborto',
  PARTO: 'Parto',
});

export function etiquetaTipoEvento(tipo) {
  return ETIQUETAS[tipo] ?? 'Actividad';
}

/**
 * FASE 4B: evento reproductivo anulado (sigue visible como historia).
 * FASE 5B: la ANULACIÓN de un pesaje es su propio hecho (PESAJE_ANULADO) y
 * lleva la insignia; el registro original (PESAJE_REGISTRADO) nunca la lleva.
 */
export function esEventoAnulado(evento) {
  if (evento?.tipo === 'PESAJE_ANULADO') return true;
  return evento?.origen === 'reproduccion_eventos' && evento?.datos?.estadoRegistro === 'ANULADO';
}

/** "dd/mm/yyyy" o "dd/mm/yyyy · HH:mm" (hora de Colombia, la calcula el servidor). */
export function fechaEvento(evento) {
  const fecha = formatFecha(evento?.fecha);
  return evento?.hora ? `${fecha} · ${evento.hora}` : fecha;
}

/** Detalles pertinentes (texto) según el tipo; [] si no aplica. */
export function detallesEvento(evento) {
  const d = evento?.datos ?? {};
  if (evento?.tipo === 'PESAJE_REGISTRADO') {
    const lineas = [];
    // FASE 5B: la fecha/hora del evento es la del REGISTRO (hecho); la fecha
    // productiva del pesaje se muestra aparte.
    if (d.fechaPesaje) lineas.push(`Fecha del pesaje: ${formatFecha(d.fechaPesaje)}`);
    // El servidor dice el papel del pesaje (estadoDerivacion): no tener
    // derivaciones NO significa ser el primero. Estado desconocido: nada.
    if (d.estadoDerivacion === 'ANULADO' || d.vigente === false) {
      lineas.push('Este pesaje fue anulado posteriormente.');
    } else if (d.estadoDerivacion === 'MISMO_DIA_NO_USADO') {
      lineas.push(TEXTO_MEDICION_NO_USADA);
    } else if (d.diasDesdeAnterior !== null && d.diasDesdeAnterior !== undefined) {
      lineas.push(`Diferencia: ${formatDiferenciaKg(d.diferenciaKg)}`);
      lineas.push(`Días desde el anterior: ${formatDias(d.diasDesdeAnterior)}`);
      lineas.push(`GMD: ${formatGmd(d.gmdKgDia)}`);
    } else if (d.estadoDerivacion === 'PRIMER_PESAJE') {
      lineas.push('Primer peso registrado');
    }
    if (d.observaciones) lineas.push(`Observaciones: ${d.observaciones}`);
    return lineas;
  }
  return [];
}

/** Resultado de la carga -> estado de la pestaña. */
export function estadoActividad(result) {
  if (result?.ok && Array.isArray(result.data?.eventos)) {
    return {
      status: result.data.eventos.length ? 'ok' : 'vacio',
      eventos: result.data.eventos,
      total: result.data.total ?? result.data.eventos.length,
      truncado: Boolean(result.data.truncado),
    };
  }
  if (result?.status === 404) return { status: 'not_found', eventos: [], total: 0, truncado: false };
  return { status: 'error', eventos: [], total: 0, truncado: false };
}
