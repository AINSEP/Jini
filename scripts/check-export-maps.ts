/**
 * Large `exports` maps slow module loading, so they are kept compact (see `lib/exports-map.mjs`).
 *   EXP-surface  the map resolves something other than `public-exports.json` lists
 *   EXP-size     a compact map has accumulated explicit keys again
 *   EXP-compact  a map without a list has grown large enough to need one
 */
import { join } from 'node:path';
import type { Violation } from './check-engine-boundaries.js';
import { exportListProblems, exportMapOversize, readExportList, shouldCompress, sourceModules } from './lib/exports-map.mjs';
import { sourcePackageDirectories } from './lib/package-sources.js';
import { REPO_ROOT } from './lib/walk-imports.js';

export function checkExportMaps({ repoRoot = REPO_ROOT }: { repoRoot?: string } = {}): Violation[] {
  return sourcePackageDirectories({ packagesDir: join(repoRoot, 'packages') }).flatMap(({ directory, manifest }) => {
    const map = manifest.exports;
    if (!map) return [];
    const file = join(directory, 'package.json').slice(repoRoot.length + 1);
    const modules = sourceModules(directory);
    const list = readExportList(directory);
    if (!list) {
      return shouldCompress({ map, modules })
        ? [{ rule: 'EXP-compact', file, reason: 'this exports map is large and repetitive; run `pnpm exports:update` and commit the result' }]
        : [];
    }
    const violations = exportListProblems({ map, list, modules }).map(problem => ({
      rule: 'EXP-surface', file,
      reason: `${problem}. If intended, run \`pnpm exports:update\`; to keep a module private, add a null key for it first`,
    }));
    const oversize = exportMapOversize({ map, list, modules });
    if (oversize) violations.push({ rule: 'EXP-size', file, reason: `${oversize.actual} exports keys where ${oversize.generated} suffice; run \`pnpm exports:update\`` });
    return violations;
  });
}
