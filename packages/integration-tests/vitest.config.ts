import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    projects: [
      {
        extends: true,
        test: {
          name: 'node', environment: 'node',
          exclude: [...configDefaults.exclude, '**/dist/**', 'src/**/react/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom', environment: 'jsdom',
          include: ['src/**/react/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
        },
      },
    ],
  },
});
