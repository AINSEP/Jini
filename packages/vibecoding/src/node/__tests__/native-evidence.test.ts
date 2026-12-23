import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { captureTurnSnapshot, createNativeTurnCapture, planTurnUndo } from '../../core/index.js';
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

it.skipIf(process.platform === 'win32').each([
  { kind: 'invalid UTF-8', before: Uint8Array.of(0xff, 0x00), after: Uint8Array.of(0x80, 0xff) },
  { kind: 'UTF-8 with NUL', before: Uint8Array.of(0x61, 0x00), after: Uint8Array.of(0x62, 0x00) },
])('retains binary undo bytes for $kind after snapshot expiry and refuses a conflicting hash', async ({ before, after }) => {
  const base = await fs.mkdtemp(join(tmpdir(), 'native-binary-evidence-'));
  try {
    const root = join(base, 'tree');
    const path = 'asset.bin';
    await fs.mkdir(root);
    await fs.writeFile(join(root, path), before);
    const project = await openFileTreeProject({ root, stateDir: join(base, 'state'), policy: { allows: () => true } },
      { historyLimit: 1 });
    const revisionSource = async (revision: Awaited<ReturnType<typeof project.getRevision>>) => {
      const { parts, binaries } = await project.readRevision(revision);
      const snapshot = await captureTurnSnapshot({
        maxFiles: 1, maxTreeBytes: 2,
        async *list() { for (const binary of binaries) yield { id: binary.path, maxBytes: binary.size, binary: true as const }; },
        read: ({ id }) => project.readBytes({ revisionId: revision.revisionId, relativePath: id }),
      }, { includeBinary: true });
      if (!snapshot.complete) throw new Error(snapshot.reason);
      return { generation: revision.generation, files: parts, ...(snapshot.binaries && { binaries: snapshot.binaries }) };
    };

    const original = await project.getRevision();
    const initial = await revisionSource(original);
    const capture = createNativeTurnCapture({ turnId: 'turn', initial });
    await fs.writeFile(join(root, path), after);
    expect(await readNativeWriteEvidence({ root, path, maxBytes: 2 })).toEqual({ kind: 'untracked' });
    const evidence = await readNativeWriteEvidence({ root, path, maxBytes: 2, includeBinary: true });
    capture.observe({ toolUseId: 'write', evidence: [evidence] });
    const changed = await project.capture();
    const source = await revisionSource(changed);
    const receipt = capture.finish({ source, canAttribute: true });
    expect(capture.preview()).toMatchObject({ changedPaths: [path], undoAvailable: true });

    for (const content of ['first', 'second']) {
      await fs.writeFile(join(root, 'text.txt'), content);
      await project.capture();
    }
    for (const revisionId of [original.revisionId, changed.revisionId]) {
      await expect(project.readBytes({ revisionId, relativePath: path })).rejects.toMatchObject({ code: 'SNAPSHOT_EXPIRED' });
    }

    const expectedRevision = await project.getRevision();
    const { binaries: [current] } = await project.readRevision(expectedRevision);
    const oldBinary = initial.binaries?.get(path);
    if (!oldBinary || !current) throw new Error('Expected a digest for both revisions');
    expect(planTurnUndo({ receipt, current: new Map([[path, { sha256: oldBinary.sha256, size: oldBinary.size }]]) }))
      .toEqual({ status: 'blocked', conflicts: [path] });
    const plan = planTurnUndo({ receipt, current: new Map([[path, current]]) });
    if (plan.status !== 'ready') throw new Error(JSON.stringify(plan));
    const write = plan.binaryWrites?.[0];
    if (!write || typeof write.after !== 'object' || write.before === null || typeof write.before !== 'object') {
      throw new Error('Expected both binary endpoints');
    }
    expect(new Uint8Array(await write.before.blob.arrayBuffer())).toEqual(after);
    const result = await project.applyTurn({ expectedRevision, changes: [
      { kind: 'replace', path, bytes: new Uint8Array(await write.after.blob.arrayBuffer()) },
    ] });
    expect(result.status).toBe('committed');
    expect(await project.readBytes({ revisionId: result.revision.revisionId, relativePath: path })).toEqual(before);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
