// Installed agent plugins are copied outside node_modules ancestry. Bundle the stdio server
// so it can start there without package-manager access or host-specific module resolution.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const plugin = new URL('../spreadsheets/', import.meta.url);
await build({
  entryPoints: [fileURLToPath(new URL('lib/server.ts', plugin))],
  outfile: fileURLToPath(new URL('runtime/server.cjs', plugin)),
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  bundle: true,
  minify: true,
  legalComments: 'inline',
});
