import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** The packed-entry cases import the built public entries, exactly as a consumer does. */
function built(path: string): string {
  return fileURLToPath(new URL(`./dist/${path}`, import.meta.url));
}

const builtEntries = existsSync(built('notifications/core/index.js'))
  ? {
      '@jini-ai/rn-app-modules/notifications/core': built('notifications/core/index.js'),
      '@jini-ai/rn-app-modules/notifications/testing': built('notifications/testing/index.js'),
    }
  : {};

export default defineConfig({
  resolve: { alias: builtEntries },
  test: { environment: 'node' },
});
