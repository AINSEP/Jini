import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('prints registry drift and makes its exit status opt-in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jini-app-map-'));
  try {
    const host = join(dir, 'host.mjs');
    writeFileSync(host, `export default { ports: {
      nav: { list: () => [{ id: 'reports', path: '/reports', title: 'Reports' }] },
      tools: { list: () => [] },
    } };`);
    const bin = fileURLToPath(new URL('../check-app-map.ts', import.meta.url));
    const run = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
    const advisory = run(host);
    expect(advisory.status, advisory.stderr).toBe(0);
    const strict = run(host, '--strict');
    expect(strict.status, strict.stderr).toBe(1);
    expect(strict.stdout).toBe(advisory.stdout);
    expect(JSON.parse(strict.stdout)).toEqual({
      pagesWithoutProse: ['reports'], proseForMissingPages: [], toolsWithoutPage: [], staleNames: [],
    });

    writeFileSync(host, 'export default {};');
    const invalid = run(host, '--strict');
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('app_map_check_failed: Host module');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
