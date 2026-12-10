import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    maxWorkers: 1,
    coverage: { provider: 'v8', include: ['src/**'], reporter: ['text', 'json-summary', 'json', 'lcov'] },
  },
});
