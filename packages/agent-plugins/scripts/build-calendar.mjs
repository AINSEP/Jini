import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// An installed calendar folder has no access to the host's node_modules.
await build({
  stdin: {
    contents: "export { Temporal } from '@js-temporal/polyfill';",
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
  },
  outfile: fileURLToPath(new URL('../calendar/lib/temporal.bundle.mjs', import.meta.url)),
  bundle: true, platform: 'browser', format: 'esm', minify: true, legalComments: 'inline',
});
