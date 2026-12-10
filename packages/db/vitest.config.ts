import { configDefaults, coverageConfigDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: 'node',
    exclude: [...configDefaults.exclude, '**/*.postgres.test.ts', '**/dist/**'],
    // PGlite opens take seconds (WASM start-up, initdb on a new data dir).
    testTimeout: 60_000,
    hookTimeout: 120_000,
    coverage: {
      provider: 'v8',
      // The v8 text table silently drops rows when there are many files; read the
      // JSON reporters to assess coverage across the full set of files.
      reporter: ['text', 'json-summary', 'json'],
      include: ['src/**'],
      exclude: [...coverageConfigDefaults.exclude, 'src/**/__tests__/**', 'src/testing/**'],
    },
  },
});
