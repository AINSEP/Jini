import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    // Node by default: contract, policy, plugins, render and server are universal and must not need a DOM.
    // Browser-client suites opt in per file with `// @vitest-environment jsdom`.
    // The React settings panel (moved from admin) needs a DOM for every test in its tree.
    projects: [
      {
        extends: true,
        test: {
          name: 'node', environment: 'node',
          include: ['src/**/__tests__/**/*.test.{ts,tsx}'],
          exclude: [...configDefaults.exclude, '**/dist/**', 'src/react/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom', environment: 'jsdom',
          include: ['src/react/**/__tests__/**/*.test.{ts,tsx}'],
        },
      },
    ],
    setupFiles: ['./vitest.setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**'],
      exclude: ['src/**/__tests__/**', 'src/client/entry.ts'],
    },
  },
});
