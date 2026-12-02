import { expect, it, vi } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '../../tool-executor.js';
import { buildReviewQueueTools } from '../review-queue.js';

function fixture(enabled = true) {
  const read = vi.fn(async () => [{ id: 'item', title: 'Call supplier', owner: null, dueAt: null,
    source: { id: 'note-1', kind: 'note', href: '/notes/1' } }]);
  const registry = createToolRegistry({});
  const tools = buildReviewQueueTools({ toolId: 'review_list', enabled,
    authorize: async ({ principal }) => principal.id === 'owner', read });
  for (const tool of tools) registry.register(tool);
  return { read, tools, executor: createToolExecutor({ registry }) };
}
const call = { toolId: 'review_list', input: {}, principal: { id: 'owner' }, run: { id: 'run' } };

it('contributes nothing unless the host opts in', () => {
  expect(fixture(false).tools).toEqual([]);
});
it('reads pending items with source links and explicit unresolved owner/date through the existing executor', async () => {
  const f = fixture();
  expect(f.tools[0]!.descriptor).toMatchObject({ readOnly: true, sideEffects: 'none' });
  const result = await f.executor.execute(call);
  expect(result.status).toBe('completed');
  expect(f.read).toHaveBeenCalledWith({ principal: call.principal, run: call.run, signal: expect.any(AbortSignal) });
  expect(result.output).toEqual({ items: [{ id: 'item', title: 'Call supplier', owner: null, dueAt: null,
    state: 'pending', source: { id: 'note-1', kind: 'note', href: '/notes/1' } }] });
});
it('refuses unauthorized reads without querying the provider', async () => {
  const f = fixture();
  expect((await f.executor.execute({ ...call, principal: { id: 'other' } })).status).toBe('denied');
  expect(f.read).not.toHaveBeenCalled();
});

it('withholds provider output when access is revoked during the read', async () => {
  let allowed = true;
  const registry = createToolRegistry({});
  const tools = buildReviewQueueTools({ toolId: 'review_list', enabled: true,
    authorize: async () => allowed, read: async () => { allowed = false; return []; } });
  for (const tool of tools) registry.register(tool);
  const result = await createToolExecutor({ registry }).execute(call);
  expect(result.status).toBe('failed');
  expect(result.output).toBeUndefined();
});

it('uses the existing per-run catalog to hide and refuse the queue in a run without review scope', async () => {
  const { createRunToolViews } = await import('../run-tools.js');
  const f = fixture();
  const registry = createToolRegistry({});
  for (const tool of f.tools) registry.register(tool);
  const views = createRunToolViews<string>({ localRegistry: registry,
    localExecutor: createToolExecutor({ registry }),
    catalogFor: ({ scope }) => ({ search: () => [], describe: ({ id }) => {
      const descriptor = scope === 'review' ? registry.list({}).find(tool => tool.id === id) : undefined;
      return descriptor ? { ...descriptor, description: 'Pending review', source: 'host' } : null;
    } }),
  });
  try {
    await views.prepare({ runId: 'hidden', principal: call.principal, scope: null });
    expect(views.get({ runId: 'hidden' })!.registry.list({})).toEqual([]);
    await expect(views.executor.execute({ ...call, run: { id: 'hidden' } })).rejects.toThrow();
    expect(f.read).not.toHaveBeenCalled();
    await views.prepare({ runId: 'visible', principal: call.principal, scope: 'review' });
    expect((await views.executor.execute({ ...call, run: { id: 'visible' } })).status).toBe('completed');
  } finally { await views.close({}); }
});
