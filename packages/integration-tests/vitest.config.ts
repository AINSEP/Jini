import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The consent and observability suites each launch Chrome on the same runner.
    fileParallelism: false,
    environmentMatchGlobs: [['src/**/react/**', 'jsdom']],
  },
});
