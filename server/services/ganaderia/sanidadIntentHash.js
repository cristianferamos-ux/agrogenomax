// FASE 6A.2: hash canónico versionado de la intención de un ALTA sanitaria
// (agx.sanidad_*.intent_hash, inmutable). Única fuente del protocolo de
// reintento de los POST de creación (mismo criterio que
// reproduccionIntentHash.js).
//
// Entrada: el valor YA normalizado por sanidadValidation.js (la entrada del
// cliente, NO el snapshot del catálogo: un reintento coincide aunque el
// catálogo haya cambiado entre medias). Orden de campos fijo (v1); cambiarlo
// o agregar campos exige v2. `entidad` separa los cuatro tipos de alta: el
// mismo id con el mismo cuerpo en otra entidad nunca es "la misma intención".
import crypto from 'crypto';
import { CAMPOS_APLICACION, CAMPOS_DIAGNOSTICO, CAMPOS_PRODUCTO, CAMPOS_TRATAMIENTO } from './sanidadValidation.js';
import { CAMPOS_SNAPSHOT_PREVALIDADO } from './engine/sanidadRegistro.js';

export const SANIDAD_INTENT_HASH_VERSION = 'v1';

export const CAMPOS_INTENCION_SANIDAD = Object.freeze({
  PRODUCTO: CAMPOS_PRODUCTO,
  DIAGNOSTICO: CAMPOS_DIAGNOSTICO,
  TRATAMIENTO: CAMPOS_TRATAMIENTO,
  APLICACION: CAMPOS_APLICACION,
});

// Un snapshot PREVALIDADO (uso interno, p. ej. sync offline futuro) forma
// parte de la intención: se agrega al final con su marcador. Sin él (ruta
// online, snapshot del catálogo vigente) el canónico v1 no cambia.
export function buildSanidadIntentCanonical(entidad, value, { snapshotPrevalidado = null } = {}) {
  const campos = CAMPOS_INTENCION_SANIDAD[entidad];
  if (!campos) throw new Error(`Entidad sanitaria desconocida: ${entidad}`);
  const base = [entidad, ...campos.map((c) => (value[c] === undefined ? null : value[c]))];
  if (snapshotPrevalidado) {
    base.push('SNAPSHOT_PREVALIDADO', ...CAMPOS_SNAPSHOT_PREVALIDADO.map((c) => snapshotPrevalidado[c] ?? null));
  }
  return JSON.stringify(base);
}

export function computeSanidadIntentHash(entidad, value, opciones) {
  const digest = crypto.createHash('sha256').update(buildSanidadIntentCanonical(entidad, value, opciones), 'utf8').digest('hex');
  return `${SANIDAD_INTENT_HASH_VERSION}:${digest}`;
}
