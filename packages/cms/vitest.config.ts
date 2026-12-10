import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    // The browser surface (`src/react`) is the one place a DOM exists; every other layer stays node.
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'node', environment: 'node',
          exclude: [...configDefaults.exclude, '**/dist/**', 'src/react/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom', environment: 'jsdom',
          include: ['src/react/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
        },
      },
    ],
    setupFiles: ['./test-setup.ts'],
    // Deliberately NO `environment: 'jsdom'`, matching `@jini-ai/admin`'s core layer. Neither
    // the core nor Node-bound domain adapters may touch the DOM: core is universal, adapters are Node-bound.
    // A test that reaches for `window` should fail loudly rather than be quietly accommodated.
    //
    // There is no `./react` or `./browser` layer here on purpose — admin panels for CMS content
    // belong to `@jini-ai/admin`, which already owns that surface. If a browser layer is ever
    // genuinely needed, add it by glob (as admin does) rather than by flipping the default, which
    // would erase this guard for the remaining layers.
    coverage: {
      provider: 'v8',
      // The v8 text table silently drops rows once there are many files — json-summary/json are
      // what a coverage-driven pass should actually read.
      reporter: ['text', 'json-summary', 'json', 'lcov'],
      // The packaging guard is a node script, not a module under src/, but it carries real
      // logic; `.mjs` only so its own tests (scripts/__tests__/*.ts) are not measured.
      include: ['src/**', 'scripts/**/*.mjs'],
      exclude: ['src/**/*.test.ts', 'src/**/__tests__/**'],
      // No thresholds yet, and that is a deliberate omission rather than an oversight: this package
      // is a placeholder whose only runtime statements are layer markers. Sibling packages set
      // 98–100% against real measured coverage; setting a number here would either be vacuously
      // true or block the first real port commit. Add thresholds in the same commit that lands the
      // first ported module, measured against what that module actually achieves.
    },
  },
});
