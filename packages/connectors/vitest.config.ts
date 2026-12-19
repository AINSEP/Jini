import { coverageConfigDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'json'],
      include: ['src/**'],
      exclude: [
        ...coverageConfigDefaults.exclude,
        'src/**/*.test.ts',
        'src/**/*.test.tsx',
        'src/**/__tests__/**',
        // Zero executable statements: the host-port surface is interfaces and type
        // aliases only and fully erases at compile time.
        'src/ports/index.ts',
      ],
      // The floor for a new package. It rises because more behavior is verified,
      // never because an exclude list or a threshold was widened.
      thresholds: { statements: 90, branches: 90, functions: 90, lines: 90 },
    },
  },
});
