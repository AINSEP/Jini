import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createNativeTurnCapture, planTurnUndo } from '../../core/index.js';
import { readNativeWriteEvidence } from '../index.js';
import { openFileTreeProject } from './filesystem.js';

it.skipIf(process.platform === 'win32')('restores an on-disk edit under revision CAS while leaving deferred files on disk', async () => {
  const base = await fs.mkdtemp(join(tmpdir(), 'native-turn-evidence-'));
  try {
    const root = join(base, 'app');
    await fs.mkdir(root);
    await fs.writeFile(join(root, 'edit.txt'), 'before');
    const project = await openFileTreeProject({ root, stateDir: join(base, 'state'), policy: { allows: () => true } });
    const capture = createNativeTurnCapture({ turnId: 'turn', initial: { generation: 1, files: { 'edit.txt': 'before' } } });
    await fs.writeFile(join(root, 'edit.txt'), 'after');
    await fs.writeFile(join(root, 'created.txt'), 'created');

    const files = { 'edit.txt': 'after', 'created.txt': 'created' };
    capture.observe({ toolUseId: 'write', evidence: await Promise.all(Object.keys(files).map(path =>
      readNativeWriteEvidence({ root, path, maxBytes: 32 }))) });
    const source = { generation: 2, files };
    capture.checkpoint({ source, canAttribute: true, pendingShell: false });
    const receipt = capture.finish({ source });
    const expectedRevision = await project.capture();
    const plan = planTurnUndo({ receipt, current: new Map(Object.entries(files)) });
    if (plan.status !== 'ready') throw new Error(JSON.stringify(plan));
    expect(plan.needsDelete).toEqual(['created.txt']);
    const result = await project.applyTurn({ expectedRevision, changes: plan.writes.map(write => ({
      op: 'replace', id: write.path, content: write.after,
    })) });
    expect(result.status).toBe('committed');

    const edit = await fs.readFile(join(root, 'edit.txt'), 'utf8');
    const created = await fs.readFile(join(root, 'created.txt'), 'utf8');
    expect([edit, created]).toEqual(['before', 'created']);
    expect(planTurnUndo({ receipt, current: new Map([['edit.txt', edit], ['created.txt', created]]) }))
      .toEqual({ status: 'blocked', conflicts: ['edit.txt'] });
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')('refuses linked, oversized and invalid UTF-8 evidence', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'native-evidence-invalid-'));
  try {
    await fs.writeFile(join(root, 'long.txt'), 'long text');
    await fs.writeFile(join(root, 'invalid.txt'), new Uint8Array([0xc0, 0x80]));
    await fs.symlink('long.txt', join(root, 'link.txt'));
    for (const path of ['long.txt', 'invalid.txt', 'link.txt']) {
      expect(await readNativeWriteEvidence({ root, path, maxBytes: 3 })).toEqual({ kind: 'untracked' });
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
