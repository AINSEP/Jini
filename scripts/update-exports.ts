/**
 * `pnpm exports:update` — rewrite large `exports` maps in their compact form and refresh each
 * package's `public-exports.json` to what the map resolves.
 *
 * To publish a new module, add its explicit key to `exports` (or let an existing pattern reach it);
 * to keep a new module private under a pattern, add `"./dir/name": null`. Then run this and review
 * the diff of `public-exports.json`: it is the change to the package's public surface.
 */
import { rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { compressExports, expandExports, LIST_FILE, readExportList, shouldCompress, sourceModules } from './lib/exports-map.mjs';
import { sourcePackageDirectories } from './lib/package-sources.js';
import { REPO_ROOT } from './lib/walk-imports.js';

function formatList(list: Record<string, unknown>): string {
  const lines = Object.entries(list).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
  return `{\n${lines.join(',\n')}\n}\n`;
}

for (const { directory, manifest } of sourcePackageDirectories({ packagesDir: join(REPO_ROOT, 'packages') })) {
  const map = manifest.exports;
  if (!map) continue;
  const modules = sourceModules(directory);
  const current = readExportList(directory);
  if (!current && !shouldCompress({ map, modules })) {
    // A list left over from a map that never needed generating would only go stale.
    rmSync(join(directory, LIST_FILE), { force: true });
    continue;
  }
  const list = expandExports({ map, list: current ?? map, modules });
  const file = join(directory, 'package.json');
  const source = readFileSync(file, 'utf8');
  const next = { ...JSON.parse(source), exports: compressExports({ list, modules }) };
  writeFileSync(file, JSON.stringify(next, null, 2) + (source.endsWith('\n') ? '\n' : ''));
  writeFileSync(join(directory, LIST_FILE), formatList(list));
  console.log(`[exports] ${relative(REPO_ROOT, directory)}: ${Object.keys(list).length} public subpaths, ${Object.keys(next.exports).length} keys`);
}
