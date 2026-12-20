// Installed agent plugins are copied outside node_modules ancestry. Bundle the stdio server
// so it can start there without package-manager access or host-specific module resolution.
import { build } from 'esbuild';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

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

async function writeLicenses(plugin, inputs) {
  const packages = new Map();
  for (const input of inputs) {
    if (!input.includes('node_modules/')) continue;
    const owner = await packageOwner(input);
    packages.set(owner.manifest.name + '@' + owner.manifest.version, owner);
  }
  const texts = await Promise.all([...packages.keys()].sort().map(key => licenseText(packages.get(key))));
  await writeFile(new URL('runtime/THIRD-PARTY.txt', plugin), texts.join('\n\n---\n\n') + '\n');
}

async function bundle(name) {
  const plugin = new URL('../' + name + '/', import.meta.url);
  const result = await build({
    absWorkingDir: root,
    entryPoints: [fileURLToPath(new URL('lib/server.ts', plugin))],
    outfile: fileURLToPath(new URL('runtime/server.cjs', plugin)),
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    bundle: true,
    minify: true,
    metafile: true,
    legalComments: 'inline',
  });
  await writeLicenses(plugin, Object.keys(result.metafile.inputs));
}

await Promise.all(['spreadsheets', 'tables-arquero'].map(bundle));
