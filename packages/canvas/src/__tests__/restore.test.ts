import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor, type ExecutionDelegate } from '@jini-ai/daemon';
import { describe, expect, it, vi } from 'vitest';
import { createDesignCanvas } from '../index.js';
import { designFixture } from './design-fixture.js';

async function prepared(delegate: ExecutionDelegate, now: () => number = () => 0) {
  const { seed, store, dependencies } = designFixture();
  const run = { id: 'undo' };
  const { principal } = dependencies;
  const first = { boardId: seed.id, run: { id: 'first' }, principal, expectedRevision: 0 };
  await store.commit({ ...first, next: { ...seed, revision: 1, screens: [seed.screens[0]!] } });
  await store.finishTurn({ ...first, status: 'failed' });
  const checkpointId = (await store.checkpoints({ boardId: seed.id }))[0]!.id;
  const registry = createToolRegistry({});
  createDesignCanvas({ ...dependencies, now }, { restoreApprovalMs: 20 }).register({ registry });
  const executor = createToolExecutor({ registry }, { delegate });
  const restore = (signal?: AbortSignal) => executor.execute({
    principal, run, toolId: 'design.checkpoint.restore',
    input: { boardId: seed.id, checkpointId, expectedRevision: 1 },
  }, signal ? { signal } : {});
  return { store, restore, checkpointId };
}

describe('restore through ToolExecutor', () => {
  it('binds confirmation to immutable target, restores atomically, and retains pre-restore state', async () => {
    const onConfirm = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>(() => 'confirm');
    const { store, restore, checkpointId } = await prepared({ onConfirm });
    const result = await restore();
    expect(result).toMatchObject({ status: 'completed', output: { revision: 2 } });
    const request = onConfirm.mock.calls[0]![0];
    expect(request.principal.id).toBe('owner');
    expect(request.input).toEqual({ boardId: 'demo', checkpointId, expectedRevision: 1 });
    expect(Object.isFrozen(request.input)).toBe(true);
    const history = await store.checkpoints({ boardId: 'demo' });
    expect(history[1]).toMatchObject({ status: 'restore', before: { revision: 1 }, after: { revision: 2 } });
    expect(history[1]?.before.screens.map(row => row.id)).toEqual(['start']);
    expect(history[1]?.after.screens.map(row => row.id)).toEqual(['start', 'detail']);
  });

  it('does not write when the delegate denies, the caller cancels, or approval expires', async () => {
    const denied = await prepared({ onConfirm: () => 'deny' });
    expect((await denied.restore()).status).toBe('confirmation-denied');
    const controller = new AbortController();
    const cancelled = await prepared({ onConfirm: () => { queueMicrotask(() => controller.abort()); } });
    expect((await cancelled.restore(controller.signal)).status).toBe('cancelled');
    let now = 0;
    const expired = await prepared({ onConfirm: () => { now = 30; return 'confirm'; } }, () => now);
    expect((await expired.restore()).status).toBe('failed');
    for (const turn of [denied, cancelled, expired]) expect((await turn.store.read({ boardId: 'demo' }))?.revision).toBe(1);
  });
});
