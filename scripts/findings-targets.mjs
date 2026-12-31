/**
 * Chooses what a ready pull request scans with SonarJS and dependency-cruiser: the packages it
 * changes, or all of them when the change can move a finding anywhere. Prints one line of paths,
 * empty when there is nothing to scan.
 *
 *   node scripts/findings-targets.mjs <base-sha>
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Rules, baselines and the comparison itself. A new rule or a lower baseline applies to every package. */
const everyPackage = /^(development\/quality\/|\.dependency-cruiser\.mjs$|scripts\/findings-(ratchet|targets)\.mjs$|scripts\/findings-baseline\/(sonar|depcruise)\.json$)/;

export function findingsTargets({ changed, hasSources }) {
  if (changed.some(file => everyPackage.test(file))) return ['packages'];
  const packages = changed.flatMap(file => /^(packages\/[^/]+)\//.exec(file)?.[1] ?? []);
  // A scan of a folder with no sources writes an empty report, which the ratchet rightly refuses.
  return [...new Set(packages)].filter(hasSources).sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const changed = execFileSync('git', ['diff', '--name-only', '--no-renames', process.argv[2], 'HEAD'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean);
  console.log(findingsTargets({ changed, hasSources: dir => existsSync(join(root, dir, 'src')) }).join(' '));
}
