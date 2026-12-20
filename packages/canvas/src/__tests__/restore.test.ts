import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor, type ExecutionDelegate } from '@jini-ai/daemon';
import { describe, expect, it, vi } from 'vitest';
import { createDesignCanvas, type CanvasSnapshot, type DesignCommandInput } from '../index.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';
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

const removal = { boardId: 'demo', screenId: 'start', expectedRevision: 0, screenRevision: 4 } satisfies DesignCommandInput<'design.screen.remove'>;

function preparedRemoval({ delegate, now = () => 0, allowed = true }: {
  delegate: ExecutionDelegate; now?: () => number; allowed?: boolean;
}) {
  const { seed, dependencies } = designFixture();
  const principal = { id: 'owner', roles: [] };
  const before: CanvasSnapshot = {
    ...seed,
    screens: [{ ...seed.screens[0]!, revision: 4 }, seed.screens[1]!],
    components: [{ id: 'title', text: 'Old' }],
    instances: [{ screenId: 'start', handle: 'title', componentId: 'title' }],
    hotspots: [
      { id: 'out', screenId: 'start', handle: 'title', action: 'navigate', targetId: 'detail' },
      { id: 'in', screenId: 'detail', handle: 'back', action: 'navigate', targetId: 'start' },
    ],
  };
  const store = createMemoryCanvasStore({ boards: [before] });
  const registry = createToolRegistry({});
  const run = { id: 'remove' };
  const turn = { boardId: before.id, principal, run };
  const canvas = createDesignCanvas({ ...dependencies, store, now, policy: { authorize: () => allowed ? 'allow' : 'deny' } }, {
    restoreApprovalMs: 20, designCommands: { ids: { newId: () => 'unused' }, authorize: async () => turn },
  });
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate });
  const execute = (toolId: string, input: unknown, runId = run.id) => executor.execute({ principal, run: { id: runId }, toolId, input });
  const remove = (input: unknown = removal, signal?: AbortSignal) =>
    executor.execute({ principal, run, toolId: 'design.screen.remove', input }, signal ? { signal } : {});
  const read = () => store.read({ boardId: before.id });
  const history = () => store.checkpoints({ boardId: before.id });
  return { canvas, executor, store, before, turn, principal, read, history, execute, remove };
}

describe('screen removal through ToolExecutor', () => {
  it('trashes the start, removes related data, and restores it with a separate single-use approval', async () => {
    const onConfirm = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>();
    const fixture = preparedRemoval({ delegate: { onConfirm }, now: () => 8 });
    const { canvas, executor, turn, before, read, history, remove, execute } = fixture;
    onConfirm.mockImplementationOnce(request => {
      expect(request.input).toEqual(removal);
      expect(Object.isFrozen(request.input)).toBe(true);
      queueMicrotask(() => executor.resumeConfirmation({ executionId: request.executionId, decision: 'confirm' }));
    }).mockReturnValue('confirm');

    const result = await remove();
    expect(result).toMatchObject({ status: 'completed', output: { revision: 1, screenId: 'start' } });
    expect(() => executor.resumeConfirmation({ executionId: result.executionId, decision: 'confirm' })).toThrow(/confirmation/i);
    const { startScreenId: _removedStart, ...remaining } = before;
    expect(await read()).toStrictEqual({ ...remaining, revision: 1, screens: [before.screens[1]], hotspots: [], instances: [],
      screenTrash: [{ id: 'start', deletedAt: 8, screen: { ...before.screens[0], revision: 5 } }],
    });
    await canvas.finishTurn({ ...turn, status: 'completed' });
    const checkpoints = await history();
    expect(checkpoints).toHaveLength(1);
    const checkpointId = checkpoints[0]!.id;
    expect((await execute('design.checkpoint.diff', { boardId: before.id, checkpointId })).output).toEqual([
      { kind: 'flow', id: 'start', change: 'updated' },
      { kind: 'screen', id: 'start', change: 'removed' },
      { kind: 'hotspot', id: 'out', change: 'removed' },
      { kind: 'hotspot', id: 'in', change: 'removed' },
      { kind: 'instance', id: '["start","title"]', change: 'removed' },
    ]);
    expect(await execute('design.checkpoint.restore', { boardId: before.id, checkpointId, expectedRevision: 1 }, 'restore'))
      .toMatchObject({ status: 'completed', output: { revision: 2 } });
    expect(onConfirm.mock.calls.map(([request]) => request.tool.id)).toEqual(['design.screen.remove', 'design.checkpoint.restore']);
    expect(await read()).toEqual({ ...before, revision: 2, screenTrash: [],
      screens: [{ ...before.screens[0], revision: 6 }, before.screens[1]],
    });
  });

  it('rejects policy and human denial, expiration, retargeting, and a changed principal', async () => {
    let now = 0;
    const onConfirm = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>();
    const denied = preparedRemoval({ allowed: false, delegate: { onConfirm } });
    expect(await denied.remove()).toMatchObject({ status: 'denied' });
    expect(onConfirm).not.toHaveBeenCalled();

    const pending = preparedRemoval({ delegate: { onConfirm }, now: () => now });
    onConfirm.mockReturnValueOnce('deny').mockImplementationOnce(() => { now = 20; return 'confirm'; });
    expect(await pending.remove()).toMatchObject({ status: 'confirmation-denied' });
    expect(await pending.remove()).toMatchObject({ status: 'failed',
      error: 'Removal approval for start expired. Request it again. Details: canvas.approval.expired',
    });

    onConfirm.mockImplementationOnce(request => {
      expect(Reflect.set(request.input as object, 'screenId', 'detail')).toBe(false);
      return 'deny';
    }).mockImplementationOnce(() => { pending.principal.id = 'other'; return 'confirm'; });
    expect(await pending.remove()).toMatchObject({ status: 'confirmation-denied' });
    expect(await pending.remove()).toMatchObject({ status: 'failed',
      error: 'Removal approval does not cover screen start for this principal. Details: canvas.approval.target',
    });

    for (const fixture of [denied, pending]) {
      expect(await fixture.read()).toEqual(fixture.before);
      expect(await fixture.history()).toEqual([]);
    }
  });

  it('fences both revisions, validates the request, and preserves cancellation', async () => {
    const controller = new AbortController();
    const onConfirm = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>(() => 'confirm');
    const fixture = preparedRemoval({ delegate: { onConfirm } });
    const { canvas, before, remove, read, history, store, turn } = fixture;
    expect(canvas.registrations.find(row => row.descriptor.id === 'design.screen.remove')?.descriptor)
      .toMatchObject({ readOnly: false, requiresConfirmation: true, sideEffects: 'mutates-durable-state' });
    const unbound = createDesignCanvas(designFixture().dependencies);
    expect(unbound.registrations.map(row => row.descriptor.id)).not.toContain('design.screen.remove');
    for (const patch of [{ extra: true }, { screenRevision: false }, { screenRevision: -1 }]) {
      expect(await remove({ ...removal, ...patch })).toMatchObject({ status: 'failed',
        error: expect.stringMatching(/must be .+ Details: canvas.input.field$/),
      });
    }
    expect(await remove({ ...removal, screenRevision: 3 })).toMatchObject({ status: 'failed',
      error: expect.stringMatching(/Screen start changed.*canvas.screen.stale$/),
    });
    expect(await remove({ ...removal, boardId: 'absent' })).toMatchObject({ status: 'failed',
      error: expect.stringMatching(/Board absent was not found.*canvas.board.missing$/),
    });
    onConfirm.mockImplementationOnce(() => { controller.abort(); });
    expect(await remove(removal, controller.signal)).toMatchObject({ status: 'cancelled' });
    expect(await read()).toEqual(before);
    expect(await history()).toEqual([]);

    const edited = { ...before, revision: 1, screens: [{ ...before.screens[0]!, title: 'Changed', revision: 5 }, before.screens[1]!] };
    onConfirm.mockImplementationOnce(async () => {
      expect(await store.commit({ ...turn, run: { id: 'edit' }, expectedRevision: 0, next: edited })).toBe(true);
      return 'confirm' as const;
    });
    expect(await remove()).toMatchObject({ status: 'failed', error: expect.stringMatching(/Board demo changed.*canvas.revision.stale$/) });
    expect(await read()).toEqual(edited);
    expect(await history()).toHaveLength(1);
  });
});
