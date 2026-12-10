import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    // Keep real DOM interaction suites within the shared runner's CPU budget.
    // This changes scheduling only; assertions and the 5-second per-test deadline stay intact.
    maxWorkers: 1,
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'node', environment: 'node',
          exclude: [...configDefaults.exclude, '**/dist/**', 'src/react/**', 'src/admin/react/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom', environment: 'jsdom',
          include: ['src/react/**/*.{test,spec}.?(c|m)[jt]s?(x)','src/admin/react/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
        },
      },
    ],
    setupFiles: ['./test-setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'json'],
      include: ['src/**'],
      exclude: ['src/**/*.test.ts', 'src/**/__tests__/**'],
    },
  },
});
