import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const dir = new URL('../office/slides/', import.meta.url);
await build({
  entryPoints: [fileURLToPath(new URL('mount.tsx', dir))],
  outfile: fileURLToPath(new URL('slides.mjs', dir)),
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  format: 'esm',
  bundle: true,
  minify: true,
  legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"' },
});
await copyFile(fileURLToPath(import.meta.resolve('@jini-ai/office/slides/styles.css')), new URL('styles.css', dir));
