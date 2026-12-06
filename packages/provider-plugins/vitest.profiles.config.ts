import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

// Preserve the existing payment coverage config and measure the telemetry adapters with the normal test setup.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    coverage: {
      provider: 'v8',
      all: true,
      include: ['src/observability-opentelemetry/**', 'src/observability-sentry/**', 'src/ai-trace-langfuse/**', 'src/analytics-posthog/**'],
      reporter: ['json'],
      reportOnFailure: true,
      reportsDirectory: 'coverage/profiles',
    },
  },
});
