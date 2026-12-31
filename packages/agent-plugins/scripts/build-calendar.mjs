/** A copied calendar payload must retain zone rules without a host node_modules tree. */
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const temporal = import.meta.resolve('@js-temporal/polyfill');
const jsbi = pathToFileURL(createRequire(temporal).resolve('jsbi'));
const notices = [temporal, jsbi].map(entry =>
  readFileSync(new URL('../LICENSE', entry), 'utf8')).join('\n');

// An installed calendar folder has no access to the host's node_modules.
await build({
  stdin: {
    contents: "export { Temporal } from '@js-temporal/polyfill';",
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
  },
  outfile: fileURLToPath(new URL('../calendar/lib/dist/temporal.mjs', import.meta.url)),
  banner: { js: '/*!\n' + notices + '\n*/' },
  bundle: true, platform: 'neutral', mainFields: ['module', 'main'], format: 'esm', minify: true, legalComments: 'inline',
});
