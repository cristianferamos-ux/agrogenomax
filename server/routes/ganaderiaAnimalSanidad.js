// FASE 6A.2 -- SANIDAD INDIVIDUAL. Monta en
// /api/ganaderia/animales/:animalId/sanidad (server/index.js), ANTES del
// router de animales. Mismo contrato de seguridad que pesajes/reproducción:
// sesión obligatoria, CSRF, tenant y actor EXCLUSIVAMENTE de req.ganaderiaAuth
// (organizacionId/rol en el body son FORBIDDEN_FIELDS) y rol de la matriz
// central (ganaderiaPermisos.js) evaluado antes de tocar la base de negocio.
// El rol de la SESIÓN también decide la historia de un animal SALIDO/MUERTO
// (solo owner/admin; regla del motor compartido). Solo Postgres-AGX-Business
// (sanidadRepository.js); nunca los routers legacy server/routes/vacunaciones.js
// ni server/routes/tratamientos.js (desmontados).
//
//   GET  /                                    -> 200 { ok, animalId, orden, diagnosticos[], tratamientos[], aplicaciones[] }
//   GET  /diagnosticos | /tratamientos | /aplicaciones  -> 200 { ok, animalId, orden, <lista>[] }
//   POST /diagnosticos                        (operación)      -> 201 | 200 yaExistia
//   POST /diagnosticos/:diagnosticoId/cerrar  (operación)      -> 200 (yaExistia true|false)
//   POST /diagnosticos/:diagnosticoId/anular  (administración) -> 200 (yaExistia true|false)
//   POST /tratamientos                        (operación)      -> 201 | 200 yaExistia
//   POST /tratamientos/:tratamientoId/cerrar  (operación)      -> 200   FINALIZADO | SUSPENDIDO
//   POST /tratamientos/:tratamientoId/anular  (administración) -> 200
//   POST /aplicaciones                        (operación)      -> 201 | 200 yaExistia
//   POST /aplicaciones/:aplicacionId/anular   (administración) -> 200
//   400 INVALID_* / FORBIDDEN_FIELDS / SNAPSHOT_DESDE_CATALOGO / RETIRO_AJUSTE_MOTIVO_REQUERIDO / ...,
//   403 ROLE_FORBIDDEN, 404 ANIMAL_NOT_FOUND | <REGISTRO>_NOT_FOUND | PRODUCTO_NOT_FOUND,
//   409 ANIMAL_ANULADO | ANIMAL_YA_SALIDO | ANIMAL_YA_MUERTO | FECHA_POSTERIOR_A_CIERRE_ANIMAL |
//       <REGISTRO>_YA_CERRADO | <REGISTRO>_YA_ANULADO | <REGISTRO>_ANULADO | *_CON_*_ACTIVOS |
//       PRODUCTO_ARCHIVADO | PRODUCTO_TIPO_INCOMPATIBLE | RETIRO_NO_COINCIDE_CON_PRODUCTO |
//       FECHA_* | CLIENT_OPERATION_ID_REUSED
//
// `identidadEsperada` opcional (mismo middleware que pesajes/reproducción):
// solo se COMPARA con la sesión; rol -> identidad -> ids -> validación.
import { Router } from 'express';
import { createRequireGanaderiaCsrf, createRequireGanaderiaSession } from '../security/ganaderiaSession.js';
import { createRequireAdministracion, createRequireOperacion } from '../security/ganaderiaPermisos.js';
import { requireIdentidadEsperada } from '../security/identidadEsperada.js';
import { resolveFechaHoraNegocio } from '../services/ganaderia/motorDescansoAuto/businessTimezone.js';
import { isValidPositiveId } from '../services/ganaderia/animalValidation.js';
import {
  validateAnularSanidadBody,
  validateCerrarDiagnosticoBody,
  validateCerrarTratamientoBody,
  validateCrearAplicacionBody,
  validateCrearDiagnosticoBody,
  validateCrearTratamientoBody,
} from '../services/ganaderia/sanidadValidation.js';
import {
  anularAplicacionIdempotente,
  anularDiagnosticoIdempotente,
  anularTratamientoIdempotente,
  cerrarDiagnosticoIdempotente,
  cerrarTratamientoIdempotente,
  obtenerSanidadAnimal,
  registrarAplicacionIdempotente,
  registrarDiagnosticoIdempotente,
  registrarTratamientoIdempotente,
} from '../services/ganaderia/sanidadRepository.js';

function sendSemanticError(res, error) {
  if (typeof error?.status === 'number' && typeof error?.code === 'string') {
    res.status(error.status).json({ error: error.code, message: error.message });
    return true;
  }
  return false;
}

const PARAMS_REGISTRO = Object.freeze({
  diagnosticoId: 'INVALID_DIAGNOSTICO_ID',
  tratamientoId: 'INVALID_TRATAMIENTO_ID',
  aplicacionId: 'INVALID_APLICACION_ID',
});

function withIds(fn) {
  return async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (!isValidPositiveId(req.params.animalId)) {
        res.status(400).json({ error: 'INVALID_ANIMAL_ID' });
        return;
      }
      for (const [param, code] of Object.entries(PARAMS_REGISTRO)) {
        if (req.params[param] !== undefined && !isValidPositiveId(req.params[param])) {
          res.status(400).json({ error: code });
          return;
        }
      }
      const { fecha: hoy, hora: horaAhora } = resolveFechaHoraNegocio();
      await fn(req, res, { hoy, horaAhora });
    } catch (error) {
      if (sendSemanticError(res, error)) return;
      next(error);
    }
  };
}

// Actor y rol: SIEMPRE de la sesión.
const sesion = (req) => ({ actorCuentaId: req.ganaderiaAuth.cuentaId, rol: req.ganaderiaAuth.rol });

export default function createGanaderiaAnimalSanidadRouter({
  appEnv,
  csrfServerSecret,
  allowedOrigins,
  repo = {
    obtenerSanidadAnimal,
    registrarDiagnosticoIdempotente,
    cerrarDiagnosticoIdempotente,
    anularDiagnosticoIdempotente,
    registrarTratamientoIdempotente,
    cerrarTratamientoIdempotente,
    anularTratamientoIdempotente,
    registrarAplicacionIdempotente,
    anularAplicacionIdempotente,
  },
} = {}) {
  const router = Router({ mergeParams: true });

  router.use(createRequireGanaderiaSession({ appEnv }));
  router.use(createRequireGanaderiaCsrf({ csrfServerSecret, allowedOrigins }));
  const requireOperacion = createRequireOperacion();
  const requireAdministracion = createRequireAdministracion();

  const lectura = (partes) => withIds(async (req, res) => {
    const data = await repo.obtenerSanidadAnimal(req.ganaderiaAuth.organizacionId, req.params.animalId, partes ? { partes } : {});
    if (!data) {
      res.status(404).json({ error: 'ANIMAL_NOT_FOUND' });
      return;
    }
    res.json({ ok: true, ...data });
  });

  router.get('/', lectura(null));
  router.get('/diagnosticos', lectura(['diagnosticos']));
  router.get('/tratamientos', lectura(['tratamientos']));
  router.get('/aplicaciones', lectura(['aplicaciones']));

  // Alta: 201 nuevo, 200 reintento idempotente.
  const alta = (validar, registrar) => withIds(async (req, res, ctx) => {
    const value = validar(req.body, ctx);
    const result = await repo[registrar](req.ganaderiaAuth.organizacionId, req.params.animalId, value, sesion(req));
    res.status(result.yaExistia ? 200 : 201).json({ ok: true, ...result });
  });
  // Cierre / anulación: no crean recurso -> 200 siempre (yaExistia distingue el reintento).
  const transicion = (validar, accion, param) => withIds(async (req, res, ctx) => {
    const value = validar(req.body, ctx);
    const result = await repo[accion](req.ganaderiaAuth.organizacionId, req.params.animalId, req.params[param], value, sesion(req));
    res.status(200).json({ ok: true, ...result });
  });

  router.post('/diagnosticos', requireOperacion, requireIdentidadEsperada,
    alta(validateCrearDiagnosticoBody, 'registrarDiagnosticoIdempotente'));
  router.post('/diagnosticos/:diagnosticoId/cerrar', requireOperacion, requireIdentidadEsperada,
    transicion(validateCerrarDiagnosticoBody, 'cerrarDiagnosticoIdempotente', 'diagnosticoId'));
  router.post('/diagnosticos/:diagnosticoId/anular', requireAdministracion, requireIdentidadEsperada,
    transicion(validateAnularSanidadBody, 'anularDiagnosticoIdempotente', 'diagnosticoId'));

  router.post('/tratamientos', requireOperacion, requireIdentidadEsperada,
    alta(validateCrearTratamientoBody, 'registrarTratamientoIdempotente'));
  router.post('/tratamientos/:tratamientoId/cerrar', requireOperacion, requireIdentidadEsperada,
    transicion(validateCerrarTratamientoBody, 'cerrarTratamientoIdempotente', 'tratamientoId'));
  router.post('/tratamientos/:tratamientoId/anular', requireAdministracion, requireIdentidadEsperada,
    transicion(validateAnularSanidadBody, 'anularTratamientoIdempotente', 'tratamientoId'));

  router.post('/aplicaciones', requireOperacion, requireIdentidadEsperada,
    alta(validateCrearAplicacionBody, 'registrarAplicacionIdempotente'));
  router.post('/aplicaciones/:aplicacionId/anular', requireAdministracion, requireIdentidadEsperada,
    transicion(validateAnularSanidadBody, 'anularAplicacionIdempotente', 'aplicacionId'));

  return router;
}
