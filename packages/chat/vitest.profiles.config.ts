import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

// Measure the other chat layers independently. The existing chat-core gate still owns its 98% threshold.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    coverage: {
      provider: 'v8',
      all: true,
      include: ['src/react/**', 'src/server/**'],
      reporter: ['json'],
      reportOnFailure: true,
      reportsDirectory: 'coverage/profiles',
    },
  },
});
