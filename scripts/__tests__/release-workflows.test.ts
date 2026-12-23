import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

function releaseFile(path: string): string {
  return readFileSync(new URL(`../../.github/${path}`, import.meta.url), 'utf8');
}

it('restores one checksum-verified archive for both guards and publication', () => {
  const publish = releaseFile('workflows/publish.yml');
  expect(publish.match(/uses: \.\/\.github\/actions\/restore-release-archives\n/g)).toHaveLength(2);
  expect(publish).toContain("(matrix.check == 'packed-install' || matrix.check == 'packed-plugins')");
  const action = releaseFile('actions/restore-release-archives/action.yml');
  const script = action.split('run: |\n')[1]!;
  const scratch = mkdtempSync(join(tmpdir(), 'release-artifact-test-'));
  try {
    mkdirSync(join(scratch, 'archives'));
    writeFileSync(join(scratch, 'archives/fixture.tgz'), 'checked archive');
    expect(spawnSync('tar', ['-cf', 'release.tar', 'archives'], { cwd: scratch }).status).toBe(0);
    const file = join(scratch, 'release.tar');
    const checksum = createHash('sha256').update(readFileSync(file)).digest('hex');
    const restore = () => spawnSync('bash', ['-ec', script], { cwd: scratch, env: { ...process.env, CHECKSUM: checksum } });
    expect(restore().status).toBe(0);
    writeFileSync(join(scratch, 'archives/fixture.tgz'), 'changed archive');
    expect(spawnSync('tar', ['-cf', 'release.tar', 'archives'], { cwd: scratch }).status).toBe(0);
    rmSync(join(scratch, 'archives'), { recursive: true });
    expect(restore().status).toBe(1);
    expect(() => readFileSync(join(scratch, 'archives/fixture.tgz'))).toThrow('ENOENT');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
