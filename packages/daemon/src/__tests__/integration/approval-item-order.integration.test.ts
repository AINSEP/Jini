import { describe, expect, it, vi } from 'vitest';
import { createToolRegistry, type ToolDescriptor, type ToolExecutionOptions } from '@jini-ai/core';
import { createToolExecutor } from '../../tool-executor.js';

/**
 * @file An approval that is waiting for a person holds up only later writes to the same item in the
 * same run. Those keep their arrival order; everything else continues.
 */

const run = { id: 'run' };
const principal = { id: 'owner' };

/** A settle-able promise per name, so a test decides when each card is shown and answered. */
function setup({ delegateDecides = true }: { delegateDecides?: boolean } = {}) {
  const log: string[] = [];
  const cards: { executionId: string; toolId: string; id: unknown }[] = [];
  const registry = createToolRegistry({});
  const register = (id: string, extra: Partial<ToolDescriptor> = {}) => registry.register({
    descriptor: { id, ...extra }, policy: { authorize: () => 'allow' },
    handler: async ({ input }) => { log.push(`${id}:${(input as { id?: string }).id ?? ''}`); return 'done'; },
  });
  register('delete_post', { requiresConfirmation: true });
  register('update_post');
  register('rename_post', { requiresConfirmation: true });
  register('read_post', { readOnly: true });
  const executor = createToolExecutor({ registry }, delegateDecides ? {
    writeKeys: ({ toolId, input }) => Object.keys(input as object).length === 0 ? [toolId] : undefined,
    delegate: { onConfirm: request => {
    cards.push({ executionId: request.executionId, toolId: request.tool.id, id: (request.input as { id?: string }).id });
  } } } : {});
  const call = (toolId: string, input: Record<string, unknown>, options: { signal?: AbortSignal; runId?: string } = {}) =>
    executor.execute({ principal, run: options.runId ? { id: options.runId } : run, toolId, input }, options.signal ? { signal: options.signal } : {});
  const answer = (index: number, decision: 'confirm' | 'deny') => executor.resumeConfirmation({ executionId: cards[index]!.executionId, decision });
  return { registry, executor, log, cards, call, answer };
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

describe('writes while an approval is waiting', () => {
  it('lets reads and writes to other items continue', async () => {
    const h = setup();
    const waiting = h.call('delete_post', { id: 'a' });
    await settle();
    await expect(h.call('update_post', { id: 'b' })).resolves.toMatchObject({ status: 'completed' });
    await expect(h.call('read_post', { id: 'a' })).resolves.toMatchObject({ status: 'completed' });
    await expect(h.call('update_post', { id: 'a' }, { runId: 'other' })).resolves.toMatchObject({ status: 'completed' });
    expect(h.log).toEqual(['update_post:b', 'read_post:a', 'update_post:a']);
    h.answer(0, 'confirm');
    await expect(waiting).resolves.toMatchObject({ status: 'completed' });
  });

  it('runs each waiting call only after its own approval', async () => {
    const h = setup();
    const first = h.call('delete_post', { id: 'a' });
    const second = h.call('delete_post', { id: 'b' });
    await settle();
    h.answer(1, 'confirm');
    await expect(second).resolves.toMatchObject({ status: 'completed' });
    expect(h.log).toEqual(['delete_post:b']);
    h.answer(0, 'confirm');
    await expect(first).resolves.toMatchObject({ status: 'completed' });
    expect(h.log).toEqual(['delete_post:b', 'delete_post:a']);
  });

  it('never runs a refused call, and the write queued behind it then runs', async () => {
    const h = setup();
    const refused = h.call('delete_post', { id: 'a' });
    await settle();
    const later = h.call('update_post', { id: 'a' });
    await settle();
    expect(h.log).toEqual([]);
    h.answer(0, 'deny');
    await expect(refused).resolves.toMatchObject({ status: 'confirmation-denied' });
    await expect(later).resolves.toMatchObject({ status: 'completed' });
    expect(h.log).toEqual(['update_post:a']);
  });

  it('keeps writes to one item in arrival order, whatever the tool and field name', async () => {
    const h = setup();
    const remove = h.call('delete_post', { id: 'a' });
    await settle();
    const update = h.call('update_post', { postId: 'a' });
    const rename = h.call('rename_post', { id: 'a' });
    const batch = h.call('update_post', { ids: ['z', 'a'] });
    await settle();
    // The second card for this item is not shown until the first is settled.
    expect(h.cards).toHaveLength(1);
    expect(h.log).toEqual([]);
    h.answer(0, 'confirm');
    await remove;
    await update;
    await settle();
    expect(h.log).toEqual(['delete_post:a', 'update_post:']);
    expect(h.cards).toHaveLength(2);
    h.answer(1, 'confirm');
    await Promise.all([rename, batch]);
    expect(h.log).toEqual(['delete_post:a', 'update_post:', 'rename_post:a', 'update_post:']);
  });

  it('orders calls that name no item against the same tool only', async () => {
    const h = setup();
    const waiting = h.call('delete_post', {});
    await settle();
    const same = h.call('delete_post', {});
    await expect(h.call('update_post', {})).resolves.toMatchObject({ status: 'completed' });
    await settle();
    expect(h.cards).toHaveLength(1);
    h.answer(0, 'confirm');
    await waiting;
    await settle();
    h.answer(1, 'confirm');
    await expect(same).resolves.toMatchObject({ status: 'completed' });
  });

  it('does not count a workspace id as the changed item', async () => {
    const h = setup();
    const waiting = h.call('delete_post', { id: 'a', workspaceId: 'w' });
    await settle();
    await expect(h.call('update_post', { id: 'b', workspaceId: 'w' })).resolves.toMatchObject({ status: 'completed' });
    h.answer(0, 'deny');
    await waiting;
  });

  it('cancels a queued write without running it', async () => {
    const h = setup();
    const waiting = h.call('delete_post', { id: 'a' });
    await settle();
    const transport = new AbortController();
    const queued = h.call('update_post', { id: 'a' }, { signal: transport.signal });
    await settle();
    transport.abort();
    await expect(queued).resolves.toMatchObject({ status: 'cancelled' });
    h.answer(0, 'confirm');
    await waiting;
    expect(h.log).toEqual(['delete_post:a']);
  });

  it('queues behind an approval a handler opens itself, until that call has finished', async () => {
    const h = setup();
    let progress!: NonNullable<ToolExecutionOptions['onApprovalStateChange']>;
    let finish!: () => void;
    h.registry.register({ descriptor: { id: 'publish_post' }, policy: { authorize: () => 'allow' }, handler: async (_context, options) => {
      progress = options!.onApprovalStateChange!;
      progress({ pending: true });
      await new Promise<void>(resolve => { finish = resolve; });
      h.log.push('publish_post:a');
      return 'published';
    } });
    const publishing = h.call('publish_post', { id: 'a' });
    await settle();
    const later = h.call('update_post', { id: 'a' });
    await settle();
    progress({ pending: false });
    await settle();
    expect(h.log).toEqual([]);
    finish();
    await Promise.all([publishing, later]);
    expect(h.log).toEqual(['publish_post:a', 'update_post:a']);
  });

  it('refuses a nested write that would overtake a waiting approval, and allows one to another item', async () => {
    const h = setup();
    const outcomes: unknown[] = [];
    h.registry.register({ descriptor: { id: 'batch' }, policy: { authorize: () => 'allow' }, handler: async (_context, options) => {
      for (const id of ['a', 'b']) {
        outcomes.push(await options!.invokeTool!({ toolId: 'update_post', input: { id } }).catch((error: Error) => error));
      }
      return 'ran';
    } });
    const waiting = h.call('delete_post', { id: 'a' });
    await settle();
    await expect(h.call('batch', {})).resolves.toMatchObject({ status: 'completed' });
    expect(outcomes[0]).toBeInstanceOf(Error);
    expect(JSON.parse((outcomes[0] as Error).message)).toMatchObject({ status: 'awaiting_approval', started: false, pendingToolId: 'delete_post' });
    expect(outcomes[1]).toBe('done');
    h.answer(0, 'confirm');
    await waiting;
  });

  it('lets a nested call change the item its own parent holds', async () => {
    const h = setup();
    const spy = vi.fn();
    h.registry.register({ descriptor: { id: 'archive_post', requiresConfirmation: true }, policy: { authorize: () => 'allow' }, handler: async (_context, options) => {
      spy(await options!.invokeTool!({ toolId: 'update_post', input: { id: 'a' } }));
      return 'archived';
    } });
    const archiving = h.call('archive_post', { id: 'a' });
    await settle();
    h.answer(0, 'confirm');
    await expect(archiving).resolves.toMatchObject({ status: 'completed' });
    expect(spy).toHaveBeenCalledWith('done');
  });
});

it('reserves order before asynchronous authorization finishes', async () => {
  const h = setup();
  let release!: () => void;
  const policy = new Promise<void>(resolve => { release = resolve; });
  h.registry.register({
    descriptor: { id: 'delayed', requiresConfirmation: true },
    policy: { authorize: async () => { await policy; return 'allow' as const; } },
    handler: async () => { h.log.push('delayed'); return 'done'; },
  });
  const first = h.call('delayed', { id: 'a' });
  const later = h.call('update_post', { id: 'a' });
  await h.call('update_post', { id: 'b' });
  expect(h.log).toEqual(['update_post:b']);
  release();
  await settle();
  h.answer(0, 'confirm');
  await Promise.all([first, later]);
  expect(h.log).toEqual(['update_post:b', 'delayed', 'update_post:a']);
});

for (const input of [{ prompt: 'draw' }, { id: 'a' }]) {
  it(`starts parallel writes without approval for ${JSON.stringify(input)}`, async () => {
    const h = setup();
    let finish!: () => void;
    const running = new Promise<void>(resolve => { finish = resolve; });
    h.registry.register({
      descriptor: { id: 'draw' }, policy: { authorize: () => 'allow' },
      handler: async () => { h.log.push('started'); await running; return 'done'; },
    });
    const calls = [h.call('draw', input), h.call('draw', input)];
    await settle();
    try {
      expect(h.log).toEqual(['started', 'started']);
      expect(h.cards).toHaveLength(0);
    } finally {
      finish();
      await Promise.all(calls);
    }
  });
}

it('holds a write until approval and releases it before the approved handler finishes', async () => {
  const h = setup();
  let finish!: () => void;
  const running = new Promise<void>(resolve => { finish = resolve; });
  h.registry.register({
    descriptor: { id: 'publish', requiresConfirmation: true }, policy: { authorize: () => 'allow' },
    handler: async () => { h.log.push('publishing'); await running; return 'done'; },
  });
  const first = h.call('publish', { id: 'a' });
  const later = h.call('update_post', { id: 'a' });
  await settle();
  expect(h.cards).toHaveLength(1);
  expect(h.log).toEqual([]);
  h.answer(0, 'confirm');
  await settle();
  try {
    expect(h.log).toEqual(['publishing', 'update_post:a']);
  } finally {
    finish();
    await Promise.all([first, later]);
  }
});
