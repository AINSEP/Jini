import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  // The React bindings (src/react/skills) build with tsconfig.react.json's react-jsx, which the root
  // tsconfig.json excludes; compile test JSX with the same automatic runtime.
  esbuild: { jsx: 'automatic' },
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    // Vitest 3 fakes every timer API by default, requestAnimationFrame included, which replaces the
    // frame stubs the settle tests install themselves. Keep Vitest 2's default set.
    fakeTimers: { toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date'] },
    // The root half of this package (everything outside src/core/dom/) is DOM-free by
    // construction — see tsconfig.json's exclude and archived provenance ledger's "DOM split" section — so it
    // runs under vitest's default 'node' environment. Only src/core/dom/** (the browser
    // PageDriver) needs a DOM to exercise, hence the scoped override rather than a package-wide
    // 'jsdom' environment.
    projects: [
      {
        extends: true,
        test: {
          name: 'node', environment: 'node',
          exclude: [...configDefaults.exclude, '**/dist/**', 'src/core/dom/**', 'src/react/skills/__tests__/*.test.tsx'],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom', environment: 'jsdom',
          include: ['src/core/dom/**/*.{test,spec}.?(c|m)[jt]s?(x)','src/react/skills/__tests__/*.test.tsx'],
        },
      },
    ],
    coverage: {
      provider: 'v8',
      // The v8 text table silently drops rows once there are many files —
      // json-summary/json are what a coverage-driven pass should actually
      // read (see ADS-memory/reports/jini-port's Phase 6.5 method).
      reporter: ['text', 'json-summary', 'json'],
      include: ['src/**'],
      exclude: ['src/**/*.test.ts'],
      thresholds: {
        // This package is a relocation of already-100%-covered chat-core/agentic and
        // chat-react/agent-bridge/dom-page-driver code (2026-07-26 extraction, see
        // ADS-memory/reports/proposals/PLAN-jini-agentic-extraction-2026-07-26.md). Set with the
        // same small safety margin below the measured 100% that the source packages use.
        statements: 98,
        branches: 98,
        functions: 98,
        lines: 98,
      },
    },
  },
});
