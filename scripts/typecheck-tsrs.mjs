// Runs tsrs (Rust TypeScript checker) over every workspace package that declares a `typecheck`
// script, using that package's own tsconfig.json. Runs alongside `pnpm typecheck` (tsc); replaces nothing.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const failed = [];
let checked = 0;
for (const group of ['packages', 'examples']) {
  const base = join(root, group);
  if (!existsSync(base)) continue;
  for (const name of readdirSync(base).sort()) {
    const dir = join(base, name);
    const pkgPath = join(dir, 'package.json');
    if (!existsSync(pkgPath) || !existsSync(join(dir, 'tsconfig.json'))) continue;
    if (!JSON.parse(readFileSync(pkgPath, 'utf8')).scripts?.typecheck) continue;
    checked += 1;
    const r = spawnSync('pnpm', ['exec', 'tsrs', '-p', 'tsconfig.json', '--noEmit'], { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) {
      failed.push(`${group}/${name}`);
      console.log(`--- ${group}/${name} (exit ${r.status})\n${(r.stdout + r.stderr).trim()}`);
    }
  }
}
console.log(`tsrs: ${checked} packages checked, ${failed.length} failed${failed.length ? `: ${failed.join(', ')}` : ''}`);
// tsrs 7.1.0-beta reports diagnostics tsc does not (e.g. TS7031 in test files, TS2304/TS2591 for
// node globals), so the default run is report-only. Pass --strict to fail on any diagnostic.
process.exit(failed.length && process.argv.includes('--strict') ? 1 : 0);
// tsrs is pinned to 7.1.0-beta.tsrs5 in package.json under the 14-day minimumReleaseAge;
// move to 7.1.0-rc.2+ (Jenzi's version) after 2026-12-22.
