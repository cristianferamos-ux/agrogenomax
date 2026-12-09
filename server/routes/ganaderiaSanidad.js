// FASE 6A.2 -- catálogo sanitario de la organización (agx.sanidad_productos,
// 0029). Monta en /api/ganaderia/sanidad (server/index.js). Sesión + CSRF +
// RBAC central: leer = los 4 roles; gestionar (crear, editar, archivar) =
// owner/admin. El operador usa el catálogo al registrar pero no lo administra.
// Tenant y actor SOLO de req.ganaderiaAuth.
//
//   GET   /productos[?estado=ACTIVO|ARCHIVADO|TODOS&tipo=...]  -> 200 { ok, productos[] }  (por defecto ACTIVO)
//   POST  /productos                 (administración) -> 201 | 200 yaExistia
//   PATCH /productos/:productoId     (administración) -> 200 { ok, producto, sinCambios }
//   400 INVALID_* / FORBIDDEN_FIELDS / PRODUCTO_TIPO_INMUTABLE, 403 ROLE_FORBIDDEN,
//   404 PRODUCTO_NOT_FOUND, 409 PRODUCTO_DUPLICADO | PRODUCTO_MODIFICADO | CLIENT_OPERATION_ID_REUSED
import { Router } from 'express';
import { createRequireGanaderiaCsrf, createRequireGanaderiaSession } from '../security/ganaderiaSession.js';
import { createRequireAdministracion } from '../security/ganaderiaPermisos.js';
import { isValidPositiveId } from '../services/ganaderia/animalValidation.js';
import {
  validateCrearProductoBody,
  validateEditarProductoBody,
  validateListProductosQuery,
} from '../services/ganaderia/sanidadValidation.js';
import { crearProductoIdempotente, editarProducto, listarProductos } from '../services/ganaderia/sanidadRepository.js';

function handler(fn) {
  return async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await fn(req, res);
    } catch (error) {
      if (typeof error?.status === 'number' && typeof error?.code === 'string') {
        res.status(error.status).json({ error: error.code, message: error.message });
        return;
      }
      next(error);
    }
  };
}

export default function createGanaderiaSanidadRouter({
  appEnv,
  csrfServerSecret,
  allowedOrigins,
  repo = { listarProductos, crearProductoIdempotente, editarProducto },
} = {}) {
  const router = Router({ mergeParams: true });

  router.use(createRequireGanaderiaSession({ appEnv }));
  router.use(createRequireGanaderiaCsrf({ csrfServerSecret, allowedOrigins }));
  const requireAdministracion = createRequireAdministracion();

  router.get('/productos', handler(async (req, res) => {
    const filtros = validateListProductosQuery(req.query);
    res.json({ ok: true, productos: await repo.listarProductos(req.ganaderiaAuth.organizacionId, filtros) });
  }));

  router.post('/productos', requireAdministracion, handler(async (req, res) => {
    const value = validateCrearProductoBody(req.body);
    const { organizacionId, cuentaId } = req.ganaderiaAuth;
    const result = await repo.crearProductoIdempotente(organizacionId, value, { actorCuentaId: cuentaId });
    res.status(result.yaExistia ? 200 : 201).json({ ok: true, ...result });
  }));

  router.patch('/productos/:productoId', requireAdministracion, handler(async (req, res) => {
    if (!isValidPositiveId(req.params.productoId)) {
      res.status(400).json({ error: 'INVALID_PRODUCTO_ID' });
      return;
    }
    const value = validateEditarProductoBody(req.body);
    const { organizacionId, cuentaId } = req.ganaderiaAuth;
    const result = await repo.editarProducto(organizacionId, req.params.productoId, value, { actorCuentaId: cuentaId });
    res.status(200).json({ ok: true, ...result });
  }));

  return router;
}
