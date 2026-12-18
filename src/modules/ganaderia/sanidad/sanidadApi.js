// FASE 6B -- cliente HTTP de Sanidad (backend 6A.2). Habla EXCLUSIVAMENTE
// con /api/ganaderia/* (Postgres-AGX-Business, sesión + CSRF) vía el cliente
// autenticado compartido (credentials:'include'); nunca con las rutas legacy
// /api/vacunaciones ni /api/tratamientos (desmontadas). Ningún POST/PATCH se
// reintenta automáticamente: la idempotencia la da el clientOperationId que
// arma el modelo (uno por intención). Solo online: sin IndexedDB ni outbox.
import { getJsonWithSession, patchJsonWithCsrf, postJsonWithCsrf } from '../auth/ganaderiaAuthedRequest.js';

const BASE = '/api/ganaderia';
const sanidadBase = (animalId) => `${BASE}/animales/${encodeURIComponent(animalId)}/sanidad`;

// ---------------------------------------------------------------------------
// Sanidad individual del animal
// ---------------------------------------------------------------------------

/** GET -> { ok, animalId, orden, diagnosticos[], tratamientos[], aplicaciones[] }. */
export function getSanidadAnimal(animalId) {
  return getJsonWithSession(sanidadBase(animalId));
}

export function registrarDiagnostico(animalId, body) {
  return postJsonWithCsrf(`${sanidadBase(animalId)}/diagnosticos`, body);
}

export function cerrarDiagnostico(animalId, diagnosticoId, body) {
  return postJsonWithCsrf(`${sanidadBase(animalId)}/diagnosticos/${encodeURIComponent(diagnosticoId)}/cerrar`, body);
}

export function anularDiagnostico(animalId, diagnosticoId, body) {
  return postJsonWithCsrf(`${sanidadBase(animalId)}/diagnosticos/${encodeURIComponent(diagnosticoId)}/anular`, body);
}

export function registrarTratamiento(animalId, body) {
  return postJsonWithCsrf(`${sanidadBase(animalId)}/tratamientos`, body);
}

export function cerrarTratamiento(animalId, tratamientoId, body) {
  return postJsonWithCsrf(`${sanidadBase(animalId)}/tratamientos/${encodeURIComponent(tratamientoId)}/cerrar`, body);
}

export function anularTratamiento(animalId, tratamientoId, body) {
  return postJsonWithCsrf(`${sanidadBase(animalId)}/tratamientos/${encodeURIComponent(tratamientoId)}/anular`, body);
}

export function registrarAplicacion(animalId, body) {
  return postJsonWithCsrf(`${sanidadBase(animalId)}/aplicaciones`, body);
}

export function anularAplicacion(animalId, aplicacionId, body) {
  return postJsonWithCsrf(`${sanidadBase(animalId)}/aplicaciones/${encodeURIComponent(aplicacionId)}/anular`, body);
}

// ---------------------------------------------------------------------------
// Catálogo sanitario de la organización
// ---------------------------------------------------------------------------

/** GET ?estado=ACTIVO|ARCHIVADO|TODOS&tipo=VACUNA|MEDICAMENTO|OTRO -> { ok, productos[] }. */
export function listProductosSanitarios({ estado, tipo } = {}) {
  const params = new URLSearchParams();
  if (estado) params.set('estado', estado);
  if (tipo) params.set('tipo', tipo);
  const query = params.toString();
  return getJsonWithSession(`${BASE}/sanidad/productos${query ? `?${query}` : ''}`);
}

/** POST (owner/admin). Sin identidadEsperada: la ruta del catálogo no la admite. */
export function crearProductoSanitario(body) {
  return postJsonWithCsrf(`${BASE}/sanidad/productos`, body);
}

/** PATCH (owner/admin): { ...cambios, estado?, actualizadoEnEsperado }. `tipo` nunca se envía (inmutable). */
export function editarProductoSanitario(productoId, body) {
  return patchJsonWithCsrf(`${BASE}/sanidad/productos/${encodeURIComponent(productoId)}`, body);
}
