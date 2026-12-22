import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openFileTreeProject } from './filesystem.js';

const objectReads = vi.hoisted(() => [] as string[]);
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: (...args: Parameters<typeof actual.open>) => {
      if (String(args[0]).includes('/objects/') && args[1] === 'r') objectReads.push(String(args[0]));
      return actual.open(...args);
    },
  };
});

it('reads each stored object once per capture of an unchanged tree', async () => {
  const base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'vibe-reads-')));
  try {
    const root = join(base, 'app');
    await fs.mkdir(root);
    await fs.writeFile(join(root, 'a.txt'), 'a');
    await fs.writeFile(join(root, 'b.txt'), 'b');
    const project = await openFileTreeProject({ root, stateDir: join(base, 'state'), policy: { allows: () => true } });
    objectReads.length = 0;
    await project.capture();
    expect(objectReads).toHaveLength(2);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});
