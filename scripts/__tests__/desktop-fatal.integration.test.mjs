import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it.each([['exception', 'Uncaught exception'], ['rejection', 'Unhandled rejection']])(
  'exits nonzero with one safe incident when a real child process gets an %s', (mode, step) => {
    const script = fileURLToPath(new URL('./fixtures/error-gate/desktop-fatal.mjs', import.meta.url));
    const child = spawnSync(process.execPath, [script, mode], { encoding: 'utf8', timeout: 5000 });
    expect([child.status, child.signal, child.stderr]).toEqual([1, null, '']);
    expect(child.stdout.trim().split('\n').map(line => JSON.parse(line))).toEqual([
      { operation: 'process.fatal', step, listeners: [0, 0] },
      { notice: 'The desktop host stopped unexpectedly. Reopen the application. (error ERR-AAAA-BBBB-CCCC-0001)' },
    ]);
  },
);
