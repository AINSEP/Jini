import { createToolRegistry, type ApprovalAnswer, type ToolRegistration } from '@jini-ai/core';
import { expect, test, vi } from 'vitest';
import { registerDocDeleteCommand, type DocRef } from '../src/docs.js';
import { createMemoryUnitOfWork } from '../src/memory/rows.js';

async function fixture(askHuman?: () => Promise<ApprovalAnswer>) {
  const store = createMemoryUnitOfWork<{ doc: string }>().store('doc');
  const ref = 'draft' as DocRef;
  await store.transact(async tx => {
    await tx.create(ref, 'Text');
    await tx.appendHistory(ref, { revision: 1, snapshot: 'Text' });
    await tx.setTrash(ref, 1, true);
  });
  const registry = createToolRegistry({});
  const register = vi.fn((entry: ToolRegistration) => registry.register(entry));
  registerDocDeleteCommand({ registry: { ...registry, register }, policy: { authorize: () => 'allow' },
    store, ...(askHuman && { askHuman }) });
  const entry = register.mock.calls[0]![0];
  const execute = (revision = 2) => entry.handler({
    input: { id: ref, revision }, executionId: 'delete', run: { id: 'run' },
    principal: { id: 'user' }, signal: new AbortController().signal,
  });
  const history = () => store.transact(tx => tx.readHistory(ref));
  return { store, ref, entry, execute, history };
}

test('one delete approval covers the exact document revision and its history', async () => {
  const ask = vi.fn(async () => ({ confirmed: true as const }));
  const { store, ref, entry, execute, history } = await fixture(ask);
  expect(entry.descriptor).toMatchObject({ id: 'doc.delete', readOnly: false, sideEffects: 'mutates-durable-state',
    metadata: { approval: { class: 'delete', confirmation: 'plan' } } });
  await expect(execute()).resolves.toEqual({ id: ref, deleted: true });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0]?.at(0)).toMatchObject({ description: { id: ref, revision: 2, summary: expect.stringContaining('history') } });
  expect(await store.read(ref)).toBeUndefined();
  expect(await history()).toEqual([]);
});

test('missing and declined approvals keep both the row and history', async () => {
  for (const ask of [undefined, async () => ({ confirmed: false, reason: 'declined' } as const)]) {
    const { store, ref, execute, history } = await fixture(ask);
    await expect(execute()).rejects.toMatchObject({ code: ask ? 'cancelled' : 'missing-capability' });
    expect(await store.read(ref)).toMatchObject({ trashed: true });
    expect(await history()).toHaveLength(1);
  }
});

test('checks revision and trash before asking and again after a restore during approval', async () => {
  const ask = vi.fn(async (): Promise<ApprovalAnswer> => ({ confirmed: true }));
  const { store, ref, execute, history } = await fixture(ask);
  await expect(execute(1)).rejects.toMatchObject({ code: 'stale-revision' });
  expect(ask).not.toHaveBeenCalled();
  ask.mockImplementationOnce(async () => {
    await store.transact(tx => tx.setTrash(ref, 2, false));
    return { confirmed: true };
  });
  await expect(execute()).rejects.toMatchObject({ code: 'stale-revision' });
  await expect(execute(3)).rejects.toMatchObject({ code: 'invalid-data' });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(await history()).toHaveLength(1);
});
