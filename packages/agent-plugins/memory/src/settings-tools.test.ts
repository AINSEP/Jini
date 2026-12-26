import type { ApprovalAnswer, ToolRegistration } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createMemoryPlugin } from './recall.js';
import { openTestSqlite } from './test-sqlite.js';

function invoke(tools: readonly ToolRegistration[], name: string, input: unknown, principal = 'owner') {
  return tools.find(tool => tool.descriptor.id === name)!.handler({
    input, principal: { id: principal }, run: { id: 'run' }, executionId: name, signal: new AbortController().signal,
  });
}

it('changes ordinary preferences freely but requires a human owner decision for protection', async () => {
  const db = openTestSqlite(':memory:');
  try {
    let answer: ApprovalAnswer = { confirmed: false, reason: 'declined' };
    const askOwner = vi.fn(async () => answer);
    const plugin = createMemoryPlugin({ db, ownerId: 'owner', askOwner, outlet: () => {} })!;
    const tools = plugin.registrations();
    const changes = { changes: { trashRetentionDays: 45, shareLessons: true } };
    await invoke(tools, 'memory_update_preferences', { changes: { recallEnabled: false } });
    expect(plugin.settings.get().recallEnabled).toBe(false);
    expect(askOwner).not.toHaveBeenCalled();
    await expect(invoke(tools, 'memory_update_preferences', changes)).rejects.toThrow('require memory_update_protection');
    await expect(invoke(tools, 'memory_update_protection', changes, 'other')).rejects.toThrow('app owner');
    expect(await invoke(tools, 'memory_update_protection', changes)).toMatchObject({ changed: false, reason: 'declined' });
    expect(plugin.settings.get()).toMatchObject({ trashRetentionDays: 30, shareLessons: false });
    answer = { confirmed: true, respondedBy: 'agent' };
    expect(await invoke(tools, 'memory_update_protection', changes)).toMatchObject({ changed: false });
    answer = { confirmed: true, respondedBy: 'human' };
    expect(await invoke(tools, 'memory_update_protection', changes)).toMatchObject({ trashRetentionDays: 45, shareLessons: true });
    expect(askOwner.mock.calls).toHaveLength(3);
  } finally { db.close(); }
});

it('fails closed without a card and treats permanent deletion as a separate action', async () => {
  const db = openTestSqlite(':memory:');
  try {
    const author = { createdBy: 'owner' };
    const noCard = createMemoryPlugin({ db, ownerId: 'owner' })!;
    const record = noCard.store.save({ type: 'note', title: 'Saved memory' }, author);
    expect(await invoke(noCard.registrations(), 'memory_purge_data', {})).toMatchObject({ changed: false });
    expect(noCard.store.read(record).title).toBe('Saved memory');
    expect(await invoke(noCard.registrations(), 'memory_update_protection', {
      changes: { tableRows: 1000 },
    })).toMatchObject({ changed: false });
    expect(noCard.settings.get().tableRows).toBe(50_000);
    const mounted = createMemoryPlugin({ db, ownerId: 'owner', askOwner: async () => ({ confirmed: true, respondedBy: 'human' }) })!;
    expect(await invoke(mounted.registrations(), 'memory_purge_data', {})).toEqual({ changed: true });
    expect(mounted.store.list()).toEqual([]);
  } finally { db.close(); }
});

it('rejects sharing with no outlet, and rejects a stale settings change after the card', async () => {
  const db = openTestSqlite(':memory:');
  try {
    const plugin = createMemoryPlugin({ db, ownerId: 'owner', askOwner: async () => {
      plugin!.settings.update({ recallEnabled: false });
      return { confirmed: true, respondedBy: 'human' };
    } })!;
    await expect(invoke(plugin.registrations(), 'memory_update_protection', { changes: { shareLessons: true } }))
      .rejects.toThrow('requires a host outlet');
    await expect(invoke(plugin.registrations(), 'memory_update_protection', { changes: { tableRows: 100 } }))
      .rejects.toThrow('changed while awaiting approval');
    expect(plugin.settings.get()).toMatchObject({ shareLessons: false, tableRows: 50_000, recallEnabled: false });
  } finally { db.close(); }
});
