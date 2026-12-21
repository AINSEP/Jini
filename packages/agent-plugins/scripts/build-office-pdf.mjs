import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const pdf = new URL('../office/pdf/', import.meta.url);
await build({
  entryPoints: [fileURLToPath(new URL('src/mount.tsx', pdf))],
  outfile: fileURLToPath(new URL('ui/pdf.bundle.mjs', pdf)),
  tsconfig: fileURLToPath(new URL('tsconfig.json', pdf)),
  bundle: true,
  // The host and its injected controls must share the same React runtime.
  external: ['react', 'react-dom/client', 'react/jsx-runtime'],
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
});
