// Installed agent plugins are copied outside node_modules ancestry. Bundle the stdio server
// so it can start there without package-manager access or host-specific module resolution.
import { build } from 'esbuild';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const plugin = new URL('../spreadsheets/', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('plugin.json', plugin), 'utf8'));
const root = fileURLToPath(new URL('../', import.meta.url));
const officeWorker = fileURLToPath(new URL('./sqlite-worker.adapter.js', import.meta.resolve('@jini-ai/office/spreadsheets/sqlite')));

async function packageOwner(input) {
  let directory = dirname(resolve(root, input));
  while (directory !== dirname(directory)) {
    const manifestPath = join(directory, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      // Bundled ESM/CJS subfolders may declare only their module type.
      if (manifest.name) return { directory, manifest };
    }
    directory = dirname(directory);
  }
  throw new Error('Missing license owner for ' + input);
}

async function licenseText({ directory, manifest }) {
  const names = (await readdir(directory)).filter(name => /^(?:licen[cs]e|copying|notice)(?:[._-]|$)/i.test(name)).sort();
  const texts = await Promise.all(names.map(name => readFile(join(directory, name), 'utf8')));
  return [manifest.name + '@' + manifest.version + ' (' + manifest.license + ')', ...texts].join('\n\n');
}

async function writeLicenses(inputs) {
  const packages = new Map();
  for (const input of inputs) {
    if (!input.includes('node_modules/')) continue;
    const owner = await packageOwner(input);
    packages.set(owner.manifest.name + '@' + owner.manifest.version, owner);
  }
  const texts = await Promise.all([...packages.keys()].sort().map(key => licenseText(packages.get(key))));
  await writeFile(new URL('runtime/THIRD-PARTY.txt', plugin), texts.join('\n\n---\n\n') + '\n');
}

function bundle(entry, output, format) {
  return build({
    absWorkingDir: root,
    entryPoints: [entry === 'sqlite-worker' ? officeWorker : fileURLToPath(new URL("lib/" + entry + ".ts", plugin))],
    outfile: fileURLToPath(new URL(output, plugin)),
    platform: 'node',
    target: 'node22',
    format,
    bundle: true,
    minify: true,
    metafile: true,
    legalComments: 'inline',
    external: ['better-sqlite3', '@e965/xlsx', '@duckdb/node-api'],
    define: {
      IMPORT_WORKER_PATH: 'spreadsheetImportWorker',
      // Preserve module-relative URLs when the shared adapter is bundled as CommonJS.
      ...(format === 'cjs' ? { 'import.meta.url': 'spreadsheetModuleUrl' } : {}),
      SPREADSHEET_DUCKDB_WORKER: 'spreadsheetDuckdbWorker',
      WORKBOOK_SQLITE_WORKER: 'spreadsheetSqliteWorker',
      SPREADSHEET_VERSION: JSON.stringify(version),
    },
    banner: { js: format === 'esm'
      ? "import { fileURLToPath } from 'node:url'; const spreadsheetImportWorker = fileURLToPath(new URL('../../spreadsheets/runtime/import-worker.cjs', import.meta.url)); const spreadsheetDuckdbWorker = fileURLToPath(new URL('../../spreadsheets/runtime/duckdb-worker.cjs', import.meta.url)); const spreadsheetSqliteWorker = fileURLToPath(new URL('../../spreadsheets/runtime/sqlite-worker.cjs', import.meta.url));"
      : "const spreadsheetModuleUrl = require('node:url').pathToFileURL(__filename).href; const spreadsheetImportWorker = __dirname + '/import-worker.cjs'; const spreadsheetDuckdbWorker = __dirname + '/duckdb-worker.cjs'; const spreadsheetSqliteWorker = __dirname + '/sqlite-worker.cjs';" },
  });
}

// Bundled CommonJS workbook code imports Node builtins at runtime.
const bundles = await Promise.all([
  bundle('import-worker', 'runtime/import-worker.cjs', 'cjs'),
  bundle('server', 'runtime/server.cjs', 'cjs'),
  bundle('engine', '../dist/spreadsheets/analysis.mjs', 'esm'),
  bundle('sqlite-worker', 'runtime/sqlite-worker.cjs', 'cjs'),
  bundle('duckdb-worker', 'runtime/duckdb-worker.cjs', 'cjs'),
  bundle('duckdb', '../dist/spreadsheets/duckdb.mjs', 'esm'),
  bundle('sqlite', '../dist/spreadsheets/sqlite.mjs', 'esm'),
]);
await writeLicenses(bundles.flatMap(result => Object.keys(result.metafile.inputs)));
