import { build } from 'esbuild';
import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = new URL('../office/slides/', import.meta.url);
const officeSource = new URL('../../office/src/', import.meta.url);
const result = await build({
  // Build from the workspace sources because Office's integration tests depend on this plugin.
  alias: {
    '@jini-ai/office/storage': fileURLToPath(new URL('storage.ts', officeSource)),
    '@jini-ai/office/slides/react': fileURLToPath(new URL('slides/react/index.ts', officeSource)),
  },
  entryPoints: {
    slides: fileURLToPath(new URL('mount.tsx', dir)),
    'sheet-chrome': fileURLToPath(new URL('spreadsheets/react/index.tsx', officeSource)),
    react: fileURLToPath(import.meta.resolve('react-dom/client')),
  },
  outdir: fileURLToPath(dir),
  chunkNames: 'chunk-[hash]',
  outExtension: { '.js': '.bundle.mjs' },
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  format: 'esm',
  bundle: true,
  splitting: true,
  minify: true,
  metafile: true,
  write: false,
  legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{
    name: 'slides-schema-locale',
    setup(builder) {
      // The page translates its labels separately. Zod loads its English default directly.
      builder.onLoad({ filter: /node_modules\/zod\/v4\/locales\/index\.js$/ }, () => ({ contents: 'export {};' }));
    },
  }],
});
// Multiple entry points give React its own chunk. Publish only chunks reachable from the two editor mounts.
const outputs = new Map(Object.entries(result.metafile.outputs));
const pages = [...outputs.keys()].filter(path => ['slides.bundle.mjs', 'sheet-chrome.bundle.mjs'].includes(basename(path)));
const reachable = new Set();
function visit(path) {
  if (reachable.has(path)) return;
  reachable.add(path);
  for (const dependency of outputs.get(path).imports) visit(dependency.path);
}
pages.forEach(visit);
const assets = result.outputFiles.filter(file =>
  [...reachable].some(path => resolve(path) === file.path));
// A rebuild may assign new content hashes. Keep stale generated modules out of the published plugin.
for (const entry of await readdir(dir)) {
  if (!/^chunk-[A-Z0-9]+(?:\.bundle)?\.mjs$/u.test(entry) || assets.some(asset => basename(asset.path) === entry)) continue;
  await unlink(new URL(entry, dir));
}
for (const asset of assets) {
  if (asset.contents.byteLength > 256 * 1024) throw new Error(`Office plugin asset exceeds the fragment runtime limit: ${asset.path}`);
  await writeFile(asset.path, asset.contents);
}
const modules = assets.map(({ path }) => basename(path));
const fragment = await readFile(new URL('../ui/office.html', dir), 'utf8');
const declared = ['slides/styles.css', ...modules.map(name => `slides/${name}`)];
await writeFile(new URL('../ui/office-built.html', dir), fragment.replace('slides/page.mjs', ['slides/page.mjs', ...declared].join(' ')));
// The filmstrip's drag to reorder needs the sorter's base styles; the Slides rules come after and win.
const sheets = [new URL('../../ui/src/features/sortable/style.css', import.meta.url), new URL('../styles/chrome.css', officeSource), new URL('slides/styles.css', officeSource)];
await writeFile(new URL('styles.css', dir), (await Promise.all(sheets.map(sheet => readFile(sheet, 'utf8')))).join('\n'));
