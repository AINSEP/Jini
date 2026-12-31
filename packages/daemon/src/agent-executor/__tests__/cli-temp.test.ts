import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promises as fs } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createCliIsolationRoot } from '../cli-isolation.js';

it('reclaims an isolation root after its creator exits while preserving live roots', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'isolation-test-'));
  try {
    const live = await createCliIsolationRoot()(parent);
    const child = `import { createCliIsolationRoot } from './src/agent-executor/cli-isolation.ts';
      console.log(await createCliIsolationRoot()(process.argv[1]));`;
    const abandoned = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', child, parent], { encoding: 'utf8' }).trim();
    expect((await stat(abandoned)).isDirectory()).toBe(true);
    const warn = vi.fn();
    const remove = fs.rm.bind(fs);
    // Cleanup removes by real path, which differs from the launch path where the temp folder is a link.
    const abandonedReal = await realpath(abandoned);
    const blocked = vi.spyOn(fs, 'rm').mockImplementation(async (path, options) => {
      if (path === abandonedReal) throw Object.assign(new Error('volume unavailable at private-directory'), { code: 'ENODEV' });
      await remove(path, options);
    });
    try {
      const current = await createCliIsolationRoot({ warn })(parent);
      expect((await stat(current)).isDirectory()).toBe(true);
      expect(warn).toHaveBeenCalledWith({ message: expect.stringContaining('volume unavailable') });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private-directory');
    } finally { blocked.mockRestore(); }
    await createCliIsolationRoot()(parent);
    await expect(stat(abandoned)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.parse(await readFile(join(live, '.jini-owner.json'), 'utf8'))).toMatchObject({ pid: process.pid, start: expect.any(String) });
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
