import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { ConfigurationError, getConfig } from './config/env.js';
import { errorHandler, notFound } from './middleware/errors.js';
import { buildExpressCorsPolicy, createCorsMiddleware } from './security/corsPolicy.js';
import { createPermissionsPolicyMiddleware, createSecurityHeadersMiddleware } from './security/securityHeaders.js';
import { createLivenessHandler } from './health/liveness.js';
import { createGracefulShutdown, resolveShutdownTimeoutMs } from './lifecycle/gracefulShutdown.js';
import { createRequestLogging } from './observability/requestLogging.js';
import { closeMainDbPool } from './db.js';
import { closeCatastroxDbPool } from './catastroxDb.js';
import { closeAgxAuthPool } from './db/agxAuthPool.js';
import { createDeliveryWorker } from './services/catastrox/deliveryWorker.js';
import { findAutonomousDeliveryJobIds, processDeliveryJob } from './services/catastrox/deliveryJobService.js';
import catastroxRouter from './routes/catastrox.js';
import catastroxPaymentsRouter from './routes/catastroxPayments.js';
import createGanaderiaAdminRouter from './routes/ganaderiaAdmin.js';
import createGanaderiaAuthRouter from './routes/ganaderiaAuth.js';
import createGanaderiaPrediosRouter from './routes/ganaderiaPredios.js';
import createGanaderiaPotrerosRouter from './routes/ganaderiaPotreros.js';
import createGanaderiaPotreroFichaProductivaRouter from './routes/ganaderiaPotreroFichaProductiva.js';
import createGanaderiaPotreroCapacidadPastoreoRouter from './routes/ganaderiaPotreroCapacidadPastoreo.js';
import createGanaderiaPotreroContextoAgroclimaticoRouter from './routes/ganaderiaPotreroContextoAgroclimatico.js';
import createGanaderiaPotreroRecomendacionPastoreoRouter from './routes/ganaderiaPotreroRecomendacionPastoreo.js';
import createGanaderiaPotreroDescansoReentradaRouter from './routes/ganaderiaPotreroDescansoReentrada.js';
import createGanaderiaPotreroCicloPastoreoRouter from './routes/ganaderiaPotreroCicloPastoreo.js';
import createGanaderiaCatalogoPasturasRouter from './routes/ganaderiaCatalogoPasturas.js';
import createGanaderiaCategoriasProductivasRouter from './routes/ganaderiaCategoriasProductivas.js';
import createGanaderiaAnimalesRouter from './routes/ganaderiaAnimales.js';
import { createGanaderiaAnimalQrRouter, createGanaderiaQrRouter } from './routes/ganaderiaAnimalQr.js';
import createGanaderiaAnimalPesajesRouter from './routes/ganaderiaAnimalPesajes.js';
import createGanaderiaAnimalReporteRouter from './routes/ganaderiaAnimalReporte.js';
import createGanaderiaAnimalTimelineRouter from './routes/ganaderiaAnimalTimeline.js';
import createGanaderiaAnimalCierreRouter from './routes/ganaderiaAnimalCierre.js';
import createGanaderiaAnimalReproduccionRouter from './routes/ganaderiaAnimalReproduccion.js';
import createGanaderiaReproduccionRouter from './routes/ganaderiaReproduccion.js';
import createGanaderiaAnimalSanidadRouter from './routes/ganaderiaAnimalSanidad.js';
import createGanaderiaSanidadRouter from './routes/ganaderiaSanidad.js';
import createGanaderiaAdminQrRouter from './routes/ganaderiaAdminQr.js';
import createGanaderiaSyncRouter from './routes/ganaderiaSync.js';
import createGanaderiaCatalogoRazasRouter from './routes/ganaderiaCatalogoRazas.js';
import createHealthRouter from './routes/health.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true });
dotenv.config({ path: path.resolve(__dirname, '.env'), quiet: true });

// Fail-fast (ADR-014 §13/§21): ningún puerto se abre ni se procesa
// tráfico si APP_ENV no puede resolverse o la configuración es inválida.
// CORRECCIÓN LOTE-002: server/db.js y server/catastroxDb.js ya no
// construyen su pg.Pool como efecto colateral de importarse -- lo hacen
// de forma perezosa (getDbPool()/getCatastroxDbPool()), y exigen que
// getConfig() ya se haya ejecutado con éxito (assertConfigValidated()).
// Ningún Pool existe todavía en este punto del arranque.
let appConfig;
try {
  appConfig = getConfig();
} catch (error) {
  if (error instanceof ConfigurationError) {
    console.error(`[config] ${error.code}: ${error.message}`);
  } else {
    console.error('[config] Error inesperado validando la configuración del ambiente.', error);
  }
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 3000;

// TRUST_PROXY_HOPS (server/config/env.js, default 0 = no confiar en ningún
// proxy): número exacto de saltos de reverse proxy confiables delante de
// este backend. Con 0 (default), Express nunca lee X-Forwarded-For y
// req.ip es siempre el socket TCP real -- restrictivo por diseño. Solo
// cuando se configura explícitamente con la topología real (p. ej.
// Cloudflare + ALB) req.ip empieza a resolverse desde X-Forwarded-For, y
// únicamente respetando ese número exacto de saltos.
app.set('trust proxy', appConfig.trustProxyHops);

// Correlation ID / logging estructurado (LOTE-010, ADR-012 §25): montado
// inmediatamente después de crear `app`, antes de CORS, express.json,
// health y cualquier ruta de negocio -- correlationId debe existir durante
// todo el ciclo de vida de la solicitud. X-Request-ID ya está permitido
// por CORS (server/security/corsPolicy.js -- DEFAULT_CORS_HEADERS).
app.use(createRequestLogging());

// Cabeceras de seguridad HTTP (server/security/securityHeaders.js):
// montadas antes de CORS y de cualquier ruta de negocio, igual que el
// resto de middleware transversal. Este backend nunca sirve el SPA (ver
// comentario en securityHeaders.js) -- CSP estricta por diseño.
app.use(createSecurityHeadersMiddleware({ appEnv: appConfig.appEnv }));
app.use(createPermissionsPolicyMiddleware());

// CORS (LOTE-004, ADR-014 §7 Barrera 4/§21): allowlist explícita derivada
// de APP_ENV (server/config/env.js -- appConfig.cors.allowedOrigins), sin
// reflejo de Origin, sin comodines, sin `CORS_ORIGIN` heredada. Montado
// antes de cualquier ruta de negocio.
const corsPolicy = buildExpressCorsPolicy({
  appEnv: appConfig.appEnv,
  allowedOrigins: appConfig.cors.allowedOrigins,
});
app.use(createCorsMiddleware(corsPolicy));
app.use(express.json({ limit: '2mb' }));

// Liveness / health de plataforma (LOTE-005, ADR-012 §5.1/§90): registrado
// antes de cualquier ruta de negocio, sin abrir pools ni depender de
// dependencias funcionales pesadas -- es el único contrato que el target
// group del ALB consumirá en ECS.
app.get('/api/health/live', createLivenessHandler(appConfig.appEnv));

app.get('/', (_req, res) => {
  res.json({ ok: true, service: 'AgroGenomaX API' });
});

// Readiness por dominio (LOTE-007, ADR-012 §7/§35.A): el token nunca se
// guarda en appConfig (server/config/env.js jamás expone secretos) -- se
// lee directamente de process.env, igual que DATABASE_URL en server/db.js.
app.use('/api/health', createHealthRouter({ healthMonitorToken: process.env.HEALTH_MONITOR_TOKEN }));
// BFF-001 (ADR-009, aprobado v3): sesión segura de Ganadería -- aislado
// de cualquier router de negocio, pool propio (agx_auth, ver
// server/db/agxAuthPool.js), nunca responde en demo. AGX-SUPERADMIN-AUTH-005:
// deploy mínimo -- solo auth/admin/recovery, sin AGX_BUSINESS_DATABASE_URL.
app.use(
  '/api/ganaderia/auth',
  createGanaderiaAuthRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    fingerprintSecret: process.env.AGX_AUTH_FINGERPRINT_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
app.use('/api/catastrox', catastroxRouter);
app.use('/api/catastrox/payments', catastroxPaymentsRouter);

// SPRINT-2-CLIENT-PROVISIONING: router administrativo AISLADO de
// /api/ganaderia/auth -- exige identidad + rol interno super_admin (nunca
// solo sesión). Ver server/routes/ganaderiaAdmin.js para el detalle de
// la precondición de grants de producción todavía pendiente (informe
// Sprint 2, sección N) -- este mount es código, no implica que el
// endpoint pueda escribir hoy en Postgres-AGX producción.
app.use(
  '/api/ganaderia/admin',
  createGanaderiaAdminRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D11.3 (R1): Administración > inventario de chapetas QR. Misma
// autorización que /api/ganaderia/admin (identidad + super_admin + CSRF);
// la base se opera con el rol agx_qr_admin (AGX_BUSINESS_QR_ADMIN_DATABASE_URL).
app.use(
  '/api/ganaderia/admin/qr',
  createGanaderiaAdminQrRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3C1-MIS-PREDIOS-API: primera vertical de negocio sobre
// Postgres-AGX-Business (agx.predios/agx.predio_snapshots_catastrales,
// RLS+FORCE, agx_app). Deliberadamente separado de /api/predios legacy
// (Postgres legacy, sin aislamiento por organización, ver comentario
// debajo) -- exige sesión CON organización activa resuelta server-side
// (createRequireGanaderiaSession, no solo identidad) + CSRF en toda
// mutación. Nunca usa server/db.js/DATABASE_URL.
app.use(
  '/api/ganaderia/predios',
  createGanaderiaPrediosRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D3-POTREROS-API-FOUNDATION: subordinado a /api/ganaderia/predios
// -- regla de dominio ORGANIZACIÓN -> PREDIO -> POTRERO, no existe potrero
// global. Mismo criterio de aislamiento que el router de predios (sesión
// con organización + CSRF), sobre Postgres-AGX-Business (agx.potreros).
app.use(
  '/api/ganaderia/predios/:predioId/potreros',
  createGanaderiaPotrerosRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D6-FICHA-PRODUCTIVA: subordinado a
// /api/ganaderia/predios/:predioId/potreros/:potreroId -- regla de
// dominio ORGANIZACIÓN -> PREDIO -> POTRERO -> FICHA PRODUCTIVA. Mismo
// criterio de aislamiento (sesión con organización + CSRF) que el resto
// de routers Ganadería sobre Postgres-AGX-Business.
app.use(
  '/api/ganaderia/predios/:predioId/potreros/:potreroId/ficha-productiva',
  createGanaderiaPotreroFichaProductivaRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D7-CAPACIDAD-PASTOREO: subordinado a
// /api/ganaderia/predios/:predioId/potreros/:potreroId -- regla de
// dominio ORGANIZACIÓN -> PREDIO -> POTRERO -> FICHA PRODUCTIVA ->
// CÁLCULO DE CAPACIDAD DE PASTOREO. Mismo criterio de aislamiento
// (sesión con organización + CSRF) que el resto de routers Ganadería
// sobre Postgres-AGX-Business.
app.use(
  '/api/ganaderia/predios/:predioId/potreros/:potreroId/capacidad-pastoreo',
  createGanaderiaPotreroCapacidadPastoreoRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D7.1-AGROCLIMA: subordinado a
// /api/ganaderia/predios/:predioId/potreros/:potreroId -- regla de
// dominio ORGANIZACIÓN -> PREDIO -> POTRERO -> CONTEXTO AGROCLIMÁTICO.
// Mismo criterio de aislamiento (sesión con organización + CSRF) que el
// resto de routers Ganadería sobre Postgres-AGX-Business.
app.use(
  '/api/ganaderia/predios/:predioId/potreros/:potreroId/contexto-agroclimatico',
  createGanaderiaPotreroContextoAgroclimaticoRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D7.2-RECOMENDACION-PASTOREO-AUTO: subordinado a
// /api/ganaderia/predios/:predioId/potreros/:potreroId -- regla de
// dominio ORGANIZACIÓN -> PREDIO -> POTRERO -> FICHA PRODUCTIVA (+
// CONTEXTO AGROCLIMÁTICO opcional) -> CATEGORÍA PRODUCTIVA ->
// RECOMENDACIÓN DE PASTOREO. Mismo criterio de aislamiento (sesión con
// organización + CSRF) que el resto de routers Ganadería sobre
// Postgres-AGX-Business. "Modo técnico" (capacidad-pastoreo, arriba)
// permanece intacto y disponible en paralelo.
app.use(
  '/api/ganaderia/predios/:predioId/potreros/:potreroId/recomendacion-pastoreo',
  createGanaderiaPotreroRecomendacionPastoreoRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D8-DESCANSO-REENTRADA: subordinado a
// /api/ganaderia/predios/:predioId/potreros/:potreroId -- regla de
// dominio ORGANIZACIÓN -> PREDIO -> POTRERO -> FICHA PRODUCTIVA (+
// CONTEXTO AGROCLIMÁTICO opcional) -> RECOMENDACIÓN DE PASTOREO GUARDADA
// -> RECOMENDACIÓN DE DESCANSO. Mismo criterio de aislamiento (sesión con
// organización + CSRF) que el resto de routers Ganadería sobre
// Postgres-AGX-Business.
app.use(
  '/api/ganaderia/predios/:predioId/potreros/:potreroId/descanso-reentrada',
  createGanaderiaPotreroDescansoReentradaRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D9.1: ciclo REAL de pastoreo -- separado estrictamente de la
// planificación (recomendacion-pastoreo/descanso-reentrada arriba).
// Mismo criterio de aislamiento (sesión con organización + CSRF).
app.use(
  '/api/ganaderia/predios/:predioId/potreros/:potreroId/ciclos-pastoreo',
  createGanaderiaPotreroCicloPastoreoRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D6-FICHA-PRODUCTIVA: catálogo de pasturas -- transversal a la
// organización activa (sistema + personalizado), NO subordinado a
// predio/potrero.
app.use(
  '/api/ganaderia/catalogo-pasturas',
  createGanaderiaCatalogoPasturasRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D7.2-RECOMENDACION-PASTOREO-AUTO: catálogo de categorías
// productivas -- transversal a la organización activa (sistema
// únicamente en v1), NO subordinado a predio/potrero.
app.use(
  '/api/ganaderia/categorias-productivas',
  createGanaderiaCategoriasProductivasRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D11.3 (R1): uso de chapetas QR por la organización
// (Postgres-AGX-Business, 0023). /animales/:id/qr montado ANTES del router
// de animales para que no pase por él. Sesión con organización + CSRF.
// Nunca /api/qr legacy.
// FASE 1A: pesajes posteriores (agx.animal_pesajes, 0024) con el mismo
// patrón: montado ANTES del router de animales; sesión con organización +
// CSRF. Nunca /api/pesajes legacy.
app.use(
  '/api/ganaderia/animales/:animalId/pesajes',
  createGanaderiaAnimalPesajesRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
// FASE 1D.2: línea de tiempo DERIVADA del animal (solo lectura, sin tabla
// propia). Sesión con organización; montada ANTES del router de animales.
app.use(
  '/api/ganaderia/animales/:animalId/timeline',
  createGanaderiaAnimalTimelineRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
// FASE 2A: cierre operativo (salida / muerte) en Postgres-AGX-Business
// (0025). Endpoints explícitos, sesión con organización + CSRF; montados
// ANTES del router de animales.
for (const [ruta, tipo] of [['salida', 'SALIDA'], ['muerte', 'MUERTE']]) {
  app.use(
    `/api/ganaderia/animales/:animalId/${ruta}`,
    createGanaderiaAnimalCierreRouter({
      tipo,
      appEnv: appConfig.appEnv,
      csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
      allowedOrigins: appConfig.cors.allowedOrigins,
    }),
  );
}
// FASE 4A: historial y estado reproductivo (agx.reproduccion_eventos, 0026)
// en Postgres-AGX-Business. Sesión con organización + CSRF + RBAC central;
// montado ANTES del router de animales. Nunca /api/reproduccion legacy.
app.use(
  '/api/ganaderia/animales/:animalId/reproduccion',
  createGanaderiaAnimalReproduccionRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
// FASE 4C: tablero reproductivo de la organización (solo lectura, alertas
// derivadas en SQL sobre agx.reproduccion_eventos). Sesión + lectura.
app.use(
  '/api/ganaderia/reproduccion',
  createGanaderiaReproduccionRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
// FASE 6A.2: sanidad individual (agx.sanidad_*, 0029) en Postgres-AGX-Business.
// Sesión con organización + CSRF + RBAC central; el router por animal va ANTES
// del router de animales. Nunca los legacy /api/vacunaciones ni /api/tratamientos.
app.use(
  '/api/ganaderia/animales/:animalId/sanidad',
  createGanaderiaAnimalSanidadRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
// Catálogo sanitario de la organización: leer = 4 roles; gestionar = owner/admin.
app.use(
  '/api/ganaderia/sanidad',
  createGanaderiaSanidadRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
// FASE 1C.2: reporte productivo individual en PDF (pdfkit, servidor). Solo
// GET con sesión de organización; montado ANTES del router de animales.
app.use(
  '/api/ganaderia/animales/:animalId/reporte-productivo.pdf',
  createGanaderiaAnimalReporteRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
app.use(
  '/api/ganaderia/animales/:animalId/qr',
  createGanaderiaAnimalQrRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
app.use(
  '/api/ganaderia/qr',
  createGanaderiaQrRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D11.3 (R1): PULL de la sincronización offline-first (sesión con
// organización). El PUSH usa los endpoints de escritura idempotentes.
app.use(
  '/api/ganaderia/sync',
  createGanaderiaSyncRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D11.2: registro manual de animales y catálogo de razas
// (Postgres-AGX-Business, 0022). Sesión con organización + CSRF. Nunca
// /api/animales, /api/qr ni /api/razas legacy.
app.use(
  '/api/ganaderia/animales',
  createGanaderiaAnimalesRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);
app.use(
  '/api/ganaderia/catalogo-razas',
  createGanaderiaCatalogoRazasRouter({
    appEnv: appConfig.appEnv,
    csrfServerSecret: process.env.AGX_CSRF_SERVER_SECRET,
    allowedOrigins: appConfig.cors.allowedOrigins,
  }),
);

// SPRINT-3D11.SECURITY-LEGACY: los routers de negocio legacy (predios,
// potreros, qr, animales, razas, pesajes, vacunaciones, tratamientos,
// reproduccion -- server/routes/*.js sobre el Postgres legacy de
// server/db.js) YA NO se montan. Exigían identidad pero nunca
// organización, la base legacy no tiene columna de tenant ni RLS, y
// GET /api/qr/:codigo era público con códigos secuenciales (auditoría
// read-only de producción 3D11.SECURITY-LEGACY). Sus rutas responden ahora
// el 404 genérico de notFound. Los archivos fuente y los datos legacy se
// conservan intactos; los dominios vigentes viven en /api/ganaderia/*.
// No volver a montarlos (ver server/__tests__/architecture/legacyRoutersUnmounted.test.js).

app.use(notFound);
app.use(errorHandler);

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`AgroGenomaX API running on port ${PORT} [APP_ENV=${appConfig.appEnv}]`);
});

// R4/B5-03 (durable autonomous delivery worker): arranca solo después de
// que la configuración ya fue validada y la app está lista para aceptar
// tráfico. Procesa QUEUED/FAILED-vencido/GENERATING-READY-stale sin
// depender de ninguna request HTTP -- NUNCA reclama SENDING de forma
// autónoma (política de seguridad obligatoria, ver
// server/services/catastrox/deliveryWorker.js y
// deliveryJobService.js#findAutonomousDeliveryJobIds).
const deliveryWorker = createDeliveryWorker({
  findJobIds: findAutonomousDeliveryJobIds,
  processJob: processDeliveryJob,
});
deliveryWorker.start();

// Graceful shutdown (LOTE-007, ADR-012 §21): señales registradas
// exclusivamente aquí, en el entrypoint real -- server/lifecycle/
// gracefulShutdown.js nunca las registra por sí mismo. Cierra el
// servidor HTTP antes que los pools (nunca al revés), respeta la
// inicialización perezosa (un pool nunca creado no se crea solo para
// cerrarlo) y nunca ejecuta process.exit() fuera de este único punto.
// El delivery worker se registra ANTES que los pools: su close() detiene
// el scheduling de inmediato y drena el batch en curso con un presupuesto
// acotado (deliveryWorker.js, drainBudgetMs) -- debe terminar (o ceder)
// antes de que los pools de Postgres se cierren debajo de él.
const gracefulShutdown = createGracefulShutdown({
  server,
  resources: [
    { name: 'catastrox_delivery_worker', close: deliveryWorker.stop },
    { name: 'agx_pg_pool', close: closeMainDbPool },
    { name: 'catastrox_pg_pool', close: closeCatastroxDbPool },
    { name: 'agx_auth_pg_pool', close: closeAgxAuthPool },
  ],
  timeoutMs: resolveShutdownTimeoutMs(),
});

process.once('SIGTERM', () => gracefulShutdown.handleSignal('SIGTERM'));
process.once('SIGINT', () => gracefulShutdown.handleSignal('SIGINT'));

