import { describe, expect, it, vi } from 'vitest';
import { createCommandHistory, type CommandHistoryPorts, type CommandHistoryState } from '../command-history.js';
import { createHistoryToolRegistrations } from '../index.js';
import * as serverCore from '../index.js';
import * as editorTools from '../../tools.js';

function fixture() {
  let current: CommandHistoryState = { revision: '0', past: [], future: [] };
  const stale = new Set<string>();
  const applied: string[][] = [];
  const save: CommandHistoryPorts['store']['save'] = async ({ expectedRevision, history }) => {
    if (current.revision !== expectedRevision) return false;
    current = structuredClone({ ...history, revision: String(Number(expectedRevision) + 1) });
    return true;
  };
  const ports: CommandHistoryPorts = {
    store: { get: async () => structuredClone(current), save },
    replay: {
      verify: async ({ steps }) => steps.filter(step => stale.has(step.id)).map(step => step.id),
      commit: async ({ expectedRevision, history, steps, direction }) => {
        const conflicts = steps.filter(step => stale.has(step.id)).map(step => step.id);
        if (conflicts.length) return { status: 'blocked', conflicts };
        if (!(await save({ scope: 'library', expectedRevision, history }))) return { status: 'stale' };
        applied.push(steps.map(step => String(step[direction])));
        return { status: 'applied' };
      },
    },
  };
  return { ports, stale, applied };
}

const first = { id: 'op-1', actor: 'owner', label: 'Move image', undo: 'old-folder', redo: 'new-folder' } as const;
const second = { id: 'op-2', actor: 'agent', label: 'Rename folder', undo: 'old-name', redo: 'new-name' } as const;
const checkpoint = { scope: 'library', checkpointId: 'turn-1' };

describe('durable command history', () => {
  it('exports history registrations from server core and not the editor tools module', () => {
    expect(serverCore).toHaveProperty('createHistoryToolRegistrations', expect.any(Function));
    expect(editorTools).not.toHaveProperty('createHistoryToolRegistrations');
  });
  it('replays a persisted turn in reverse, then redoes it forward, with deduplicated steps and public attribution', async () => {
    const { ports, applied } = fixture();
    const history = createCommandHistory(ports);
    await history.record({ ...checkpoint, step: first });
    await history.record({ ...checkpoint, step: second });
    await history.record({ ...checkpoint, step: second });

    const reloaded = createCommandHistory(ports);
    const preview = await reloaded.preview({ scope: checkpoint.scope, direction: 'undo' });
    expect(preview.checkpoint?.steps).toEqual([
      { id: 'op-1', actor: 'owner', label: 'Move image', reversible: true },
      { id: 'op-2', actor: 'agent', label: 'Rename folder', reversible: true },
    ]);
    await expect(reloaded.apply({ ...checkpoint, direction: 'undo', expectedRevision: preview.revision })).resolves.toEqual({ status: 'applied' });
    const redo = await reloaded.preview({ scope: checkpoint.scope, direction: 'redo' });
    await expect(reloaded.apply({ ...checkpoint, direction: 'redo', expectedRevision: redo.revision })).resolves.toEqual({ status: 'applied' });
    expect(applied).toEqual([['old-name', 'old-folder'], ['new-folder', 'new-name']]);
  });

  it.each(['irreversible', 'unverified'] as const)('blocks the entire mixed checkpoint when one step is %s', async reason => {
    const { ports, applied } = fixture();
    const history = createCommandHistory(ports);
    await history.record({ ...checkpoint, step: first });
    await history.record({ ...checkpoint, step: { id: 'blocked', actor: 'agent', label: 'Publish', reason } });
    const preview = await history.preview({ scope: checkpoint.scope, direction: 'undo' });
    expect(preview.blockers).toEqual([{ stepId: 'blocked', reason }]);
    await expect(history.apply({ ...checkpoint, direction: 'undo', expectedRevision: preview.revision })).resolves.toEqual({ status: 'blocked', blockers: preview.blockers });
    expect(applied).toEqual([]);
  });

  it('names a step changed after preview and makes no writes', async () => {
    const { ports, stale, applied } = fixture();
    const history = createCommandHistory(ports);
    await history.record({ ...checkpoint, step: first });
    const preview = await history.preview({ scope: checkpoint.scope, direction: 'undo' });
    expect(preview.blockers).toEqual([]);
    stale.add(first.id);
    await expect(history.apply({ ...checkpoint, direction: 'undo', expectedRevision: preview.revision })).resolves.toEqual({
      status: 'blocked', blockers: [{ stepId: first.id, reason: 'stale' }],
    });
    expect(applied).toEqual([]);
  });

  it('invalidates a stale preview and clears redo on a new write', async () => {
    const { ports } = fixture();
    const history = createCommandHistory(ports);
    await history.record({ ...checkpoint, step: first });
    const before = await history.preview({ scope: checkpoint.scope, direction: 'undo' });
    await history.apply({ ...checkpoint, direction: 'undo', expectedRevision: before.revision });
    await history.record({ ...checkpoint, checkpointId: 'turn-2', step: second });
    expect((await history.preview({ scope: checkpoint.scope, direction: 'redo' })).checkpoint).toBeNull();
    await expect(history.apply({ ...checkpoint, direction: 'undo', expectedRevision: before.revision })).resolves.toEqual({ status: 'stale' });
  });

  it('returns stale for a late receipt from a checkpoint before the current head', async () => {
    const { ports } = fixture();
    const history = createCommandHistory(ports);
    await history.record({ ...checkpoint, step: first });
    await history.record({ ...checkpoint, checkpointId: 'turn-2', step: second });
    await expect(history.record({ ...checkpoint, step: { ...first, id: 'late' } })).resolves.toEqual({ status: 'stale' });
    expect((await history.list({ scope: checkpoint.scope })).items.map(({ id }) => id)).toEqual(['turn-2', 'turn-1']);
  });

  it('keeps step identity and record ordering after trimming and reloading history', async () => {
    const { ports } = fixture();
    const history = createCommandHistory(ports, { limit: 1 });
    await history.record({ ...checkpoint, step: first });
    await history.record({ ...checkpoint, checkpointId: 'turn-2', step: second });
    const undo = await history.preview({ scope: checkpoint.scope, direction: 'undo' });
    await history.apply({ ...checkpoint, checkpointId: 'turn-2', direction: 'undo', expectedRevision: undo.revision });
    const redo = await history.preview({ scope: checkpoint.scope, direction: 'redo' });
    await history.apply({ ...checkpoint, checkpointId: 'turn-2', direction: 'redo', expectedRevision: redo.revision });
    const reloaded = createCommandHistory(ports, { limit: 1 });
    expect((await reloaded.list({ scope: checkpoint.scope })).items.map(({ id }) => id)).toEqual(['turn-2']);
    await expect(reloaded.record({ ...checkpoint, checkpointId: 'different-turn', step: first })).resolves.toEqual({ status: 'duplicate' });
    await expect(reloaded.record({ ...checkpoint, step: { ...first, id: 'late' } })).resolves.toEqual({ status: 'stale' });
    expect((await reloaded.list({ scope: checkpoint.scope })).items.map(({ id }) => id)).toEqual(['turn-2']);
  });

  it('does not reaccept a discarded redo step on a new branch', async () => {
    const { ports } = fixture();
    const history = createCommandHistory(ports);
    await history.record({ ...checkpoint, step: first });
    const preview = await history.preview({ scope: checkpoint.scope, direction: 'undo' });
    await history.apply({ ...checkpoint, direction: 'undo', expectedRevision: preview.revision });
    await history.record({ ...checkpoint, checkpointId: 'turn-2', step: second });
    await expect(history.record({ ...checkpoint, step: first })).resolves.toEqual({ status: 'duplicate' });
  });

  it('caps retired step IDs even when one trimmed checkpoint contains more steps than the limit', async () => {
    const { ports } = fixture();
    const history = createCommandHistory(ports, { limit: 2 });
    for (const id of ['a', 'b', 'c']) await history.record({ ...checkpoint, step: { ...first, id } });
    for (const id of ['d', 'e']) await history.record({ ...checkpoint, checkpointId: id, step: { ...second, id } });
    const saved = () => ports.store.get({ scope: checkpoint.scope });
    expect((await saved()).retiredCheckpoints).toEqual([{ id: checkpoint.checkpointId, stepIds: ['b', 'c'] }]);
    const reloaded = createCommandHistory(ports, { limit: 2 });
    await expect(reloaded.record({ ...checkpoint, checkpointId: 'new', step: { ...first, id: 'c' } }))
      .resolves.toEqual({ status: 'duplicate' });
    await reloaded.record({ ...checkpoint, checkpointId: 'f', step: { ...second, id: 'f' } });
    expect((await saved()).retiredCheckpoints).toEqual([{ id: checkpoint.checkpointId, stepIds: ['c'] }, { id: 'd', stepIds: ['d'] }]);
    expect((await reloaded.list({ scope: checkpoint.scope })).items.map(({ id }) => id)).toEqual(['f', 'e']);
  });

  it('keeps the newest abandoned redo receipts within the same retired step limit', async () => {
    const { ports } = fixture();
    const history = createCommandHistory(ports, { limit: 2 });
    for (const id of ['a', 'b', 'c']) await history.record({ ...checkpoint, checkpointId: id, step: { ...first, id } });
    for (const id of ['c', 'b']) {
      const preview = await history.preview({ scope: checkpoint.scope, direction: 'undo' });
      await history.apply({ ...checkpoint, checkpointId: id, direction: 'undo', expectedRevision: preview.revision });
    }
    await history.record({ ...checkpoint, checkpointId: 'new', step: second });
    expect((await ports.store.get({ scope: checkpoint.scope })).retiredCheckpoints)
      .toEqual([{ id: 'b', stepIds: ['b'] }, { id: 'c', stepIds: ['c'] }]);
  });

  it('publishes matching read registrations and preserves the required write authorization', () => {
    const { ports } = fixture();
    const policy = { authorize: vi.fn(() => 'deny' as const) };
    const registrations = createHistoryToolRegistrations({ history: createCommandHistory(ports), policy });
    expect(registrations.map(({ descriptor }) => [descriptor.id, descriptor.readOnly])).toEqual([
      ['history.list', true], ['history.preview', true], ['history.apply', false],
    ]);
    expect(registrations.every(item => item.policy === policy)).toBe(true);
  });

  it('does not read history from a model-supplied foreign scope', async () => {
    const { ports } = fixture();
    const get = vi.fn(ports.store.get);
    const history = createCommandHistory({ ...ports, store: { ...ports.store, get } });
    const list = createHistoryToolRegistrations({ history, policy: { authorize: () => 'allow' } })[0]!;
    await list.handler({ principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'call',
      signal: new AbortController().signal, input: { scope: 'foreign' } });
    expect(get).toHaveBeenCalledExactlyOnceWith({ scope: 'owner' });
    expect(list.descriptor.inputSchema).not.toMatchObject({ properties: { scope: expect.anything() } });
  });
});
