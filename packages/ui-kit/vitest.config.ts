import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    // Match executable tests explicitly; typecheck fixtures run through tsc.
    projects: [
      {
        extends: true,
        test: {
          name: 'node', environment: 'node',
          include: ['src/**/*.test.ts'],
          exclude: [...configDefaults.exclude, '**/dist/**', 'src/react/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom', environment: 'jsdom',
          include: ['src/react/**/*.test.ts'],
        },
      },
    ],
  },
});
