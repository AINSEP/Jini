import { configDefaults, defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  // Sink regressions must exercise the current shared redactor without requiring a package build.
  resolve: { alias: [
    { find: /^@jini-ai\/core$/, replacement: fileURLToPath(new URL('../core/src/index.ts', import.meta.url)) },
    { find: /^@jini-ai\/core\/contracts\/server$/, replacement: fileURLToPath(new URL('../core/src/contracts/server.ts', import.meta.url)) },
    // The reporter and route must use the same ClientFacingError class for instanceof checks.
    { find: /^@jini-ai\/core\/errors\/(reporter|testing)$/, replacement: fileURLToPath(new URL('../core/src/errors/$1.ts', import.meta.url)) },
    { find: /^@jini-ai\/core\/origin-validation$/, replacement: fileURLToPath(new URL('../core/src/origin-validation.ts', import.meta.url)) },
    // Exercise public entry imports against current source without requiring a build first.
    { find: /^@jini-ai\/http-kit$/, replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)) },
    { find: /^@jini-ai\/http-kit\/(health|node-bridge|node-listener|observability|rate-limit|request-id)$/, replacement: fileURLToPath(new URL('./src/$1.ts', import.meta.url)) },
  ] },
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    coverage: {
      provider: 'v8',
      // The v8 text table silently drops rows once there are many files —
      // json-summary/json are what a coverage-driven pass should actually
      // read (see ADS-memory/reports/jini-port's Phase 6.5 method).
      reporter: ['text', 'json-summary', 'json'],
      // CR-R4: this package had no committed coverage gate at all (see
      // ADS-memory/reports/code-review/CR-backend-coverage-push-2026-07-20.md, R4).
      include: ['src/**'],
      exclude: ['src/**/*.test.ts'],
      thresholds: {
        // Measured 2026-07-22: genuine 100/100/100/100 across every file in this package (audit
        // fix — the prior runs.ts/terminals.ts branch gaps were closed with real refactors/tests,
        // not by lowering this threshold). Set at the real number, not a margin below it.
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
