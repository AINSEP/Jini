/** Generate distribution metadata from the same package version and payloads as build.ts. */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface DistributionManifest {
  name: string;
  version: string;
  files: readonly string[];
  exports: Record<string, unknown>;
}

async function writeJson(file: string, value: unknown): Promise<void> {
  const content = JSON.stringify(value, null, 2) + '\n';
  const previous = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (previous === content) return;
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, content);
  await rename(temporary, file);
}

async function writeReleaseMetadata(): Promise<void> {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const manifestPath = join(root, 'package.json');
  const pkg = JSON.parse(await readFile(manifestPath, 'utf8')) as DistributionManifest;
  const ids = pkg.files.flatMap(file => {
    const id = /^plugins\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(file)?.[1];
    return id ? [id] : [];
  }).sort();
  if (pkg.name !== '@jini-ai/provider-plugins' || ids.length === 0) {
    throw new Error('The provider distribution must name its plugin folders.');
  }
  const index = new Map(ids.map(id => [id, { id, version: pkg.version, path: `plugins/${id}/${pkg.version}` }]));
  for (const entry of index.values()) {
    const manifest = JSON.parse(await readFile(join(root, entry.path, 'jini.plugin.json'), 'utf8')) as { id: string; version: string };
    if (manifest.id !== entry.id || manifest.version !== entry.version) {
      throw new Error(`Build the ${entry.id} plugin for version ${entry.version} before generating release metadata.`);
    }
  }
  const exports = { ...pkg.exports };
  for (const [key, target] of Object.entries(exports)) {
    // Host libraries and wildcard subpaths are not manifest aliases.
    if (typeof target !== 'string' || !/^\.\/plugins\/[^/]+\/[^/]+\/jini\.plugin\.json$/.test(target)) continue;
    const entry = index.get(key.slice(2));
    if (!entry) throw new Error(`The provider export ${key} has no matching plugin folder.`);
    exports[key] = `./${entry.path}/jini.plugin.json`;
  }
  await writeJson(manifestPath, { ...pkg, exports });
  await writeJson(join(root, 'catalog.json'), [...index.values()]);
}

await writeReleaseMetadata();
