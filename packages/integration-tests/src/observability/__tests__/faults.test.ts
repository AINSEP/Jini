import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('runs the shared fault check through the reference HTTP server and its trace store', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'observability-faults-'));
  try {
    await writeFile(join(directory, 'browser.js'), '');
    const child = fork(new URL('./fixtures/server-fixture.ts', import.meta.url), [directory, '1.0.0', 'faults'], {
      execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], timeout: 20000,
    });
    let stderr = '';
    child.stderr!.setEncoding('utf8').on('data', text => { stderr += text; });
    expect(await once(child, 'close'), stderr).toEqual([0, null]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30000);
