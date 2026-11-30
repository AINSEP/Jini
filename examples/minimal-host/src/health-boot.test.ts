// Milestone 1 red-spec ("Harnesses + sync-ownership manifest") — gate N:
// "`examples/minimal-host` installs only packed `@jini-ai/*` tarballs, OD-noun/
// import ban" and "health-boot from tarballs" (ADS-memory/reports/jini-port/extraction-plan.md
// §7, §8 task 1).
//
// This file pins the installed-artifact behavior. The harness now exists; retain
// its original packed-install assertions as the direct tool proof is added:
//
//   `scripts/health-boot.ts`, run as `tsx scripts/health-boot.ts` from the repo
//   root, must: pack every `@jini-ai/*` dependency of examples/minimal-host into
//   tarballs, install those tarballs (never a workspace link) into a scratch
//   copy of examples/minimal-host, boot/run its entry point from there, and
//   print one JSON line to stdout: `{ ok: true, marker: 'HEALTH_BOOT_OK',
//   packedTarballs: string[] }` where `packedTarballs` is non-empty and every
//   entry ends in `.tgz`.
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const harnessScript = path.join(repoRoot, 'scripts/health-boot.ts');

describe('milestone 1 gate N — health-boot from packed @jini-ai/* tarballs', () => {
  it('ships a health-boot harness script', () => {
    expect(existsSync(harnessScript)).toBe(true);
  });

  // A full pack-and-boot of the @jini-ai/* tarballs (~170 s in base). Vitest 2 never enforced the default 5 s on it.
  it('boots examples/minimal-host from packed tarballs, not workspace links', async () => {
    if (!existsSync(harnessScript)) {
      throw new Error(
        'scripts/health-boot.ts does not exist yet — milestone 1 impl must add the ' +
          'pack+install+boot harness. See ADS-memory/reports/jini-port/extraction-plan.md §7 + §8 task 1.',
      );
    }

    // Async so the worker keeps answering Vitest 3's RPC (a ~170 s execFileSync timed out onTaskUpdate).
    const raw = (await promisify(execFile)('tsx', [harnessScript], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
    const lastLine = raw.split('\n').filter(Boolean).pop();
    if (!lastLine) throw new Error('health-boot harness produced no stdout');

    const report = JSON.parse(lastLine);
    expect(report.ok).toBe(true);
    expect(report.marker).toBe('HEALTH_BOOT_OK');
    expect(report.toolBoundary).toBe(true);
    expect(Array.isArray(report.packedTarballs)).toBe(true);
    expect(report.packedTarballs.length).toBeGreaterThan(0);
    for (const tarball of report.packedTarballs) {
      expect(tarball).toMatch(/\.tgz$/);
    }
  }, 300_000);
});
