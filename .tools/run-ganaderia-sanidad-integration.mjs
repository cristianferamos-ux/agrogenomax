import { fileURLToPath } from 'node:url';
import { requireAnimalesIntegrationEnv } from './animales-integration-env.mjs';
import { runTestFiles } from './test-runner.mjs';

// FASE 6A.2: integración real de Sanidad individual (0029) contra la misma
// base desechable que la suite de animales (loopback, agx_app con RLS FORCE).
// Exige 0029 aplicada: los tests se auto-omiten sin ella y aquí una omisión
// es un fallo (requiredPasses).
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
try {
  await requireAnimalesIntegrationEnv();
  process.exitCode = await runTestFiles([
    'server/services/__tests__/sanidadIntegration.test.js',
    'server/services/__tests__/sanidadRutaIntegration.test.js',
  ], { requiredPasses: {
    'server/services/__tests__/sanidadIntegration.test.js': 40,
    'server/services/__tests__/sanidadRutaIntegration.test.js': 6,
  } });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
