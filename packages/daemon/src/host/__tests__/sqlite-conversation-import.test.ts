import { expect, it } from 'vitest';
import { createSqliteConversationStore } from '../store/sql/sqlite.js';
import { fixture, gap, snapshot, type Message } from './sqlite-conversation-fixture.js';

it('imports exact identities, titles, timestamps, ordered full messages, blank chats and tool gaps', async () => {
  const { store } = await fixture({});
  const value = snapshot({});
  const original = JSON.stringify(value);
  expect(await store.importLegacySnapshot({ sourceId: 'legacy-v1', readSnapshot: () => ({ state: 'ok', value }) }))
    .toEqual({ status: 'imported', conversations: 2, messages: 2, toolGaps: 1 });
  expect(await store.list({})).toEqual([
    { id: 'blank', title: null, messageCount: 0, createdAt: 35, updatedAt: 35 },
    { id: 'legacy', title: 'Original title', messageCount: 2, createdAt: 12, updatedAt: 34 },
  ]);
  expect(await store.loadMessages({ conversationId: 'legacy' })).toEqual(value.conversations[0]?.messages);
  expect(await store.loadMessages({ conversationId: 'blank' })).toEqual([]);
  expect(await store.listToolGaps({})).toEqual(value.toolGaps);
  expect(JSON.stringify(value)).toBe(original);
});

it('persists a receipt across reopen, skips the old source and never resurrects deleted history', async () => {
  const { store, kernel, now, newId } = await fixture({});
  await store.importLegacySnapshot({ sourceId: 'legacy-v1', readSnapshot: () => ({ state: 'ok', value: snapshot({}) }) });
  await store.remove({ id: 'legacy' });
  await store.rename({ id: 'blank', title: 'New title' });
  const reopened = await createSqliteConversationStore<Message>({ kernel, now, newId });
  let reads = 0;
  expect(await reopened.importLegacySnapshot({ sourceId: 'legacy-v1', readSnapshot: () => { reads++; return { state: 'unreadable' }; } }))
    .toEqual({ status: 'already-imported', conversations: 2, messages: 2, toolGaps: 1 });
  expect(reads).toBe(0);
  expect(await reopened.list({})).toEqual([{ id: 'blank', title: 'New title', messageCount: 0, createdAt: 35, updatedAt: 101 }]);
  expect(await reopened.loadMessages({ conversationId: 'legacy' })).toEqual([]);
});

it('rolls back every imported table and its receipt on a write failure, then retries safely', async () => {
  const { store, db } = await fixture({});
  const existing = await store.create({});
  await store.appendToolGap({ entry: gap({ id: 'existing' }) });
  db.exec("CREATE TRIGGER refuse_receipt BEFORE INSERT ON jini_daemon_conversation_imports BEGIN SELECT RAISE(ABORT, 'interrupted import'); END");
  const input = { sourceId: 'legacy-v1', readSnapshot: () => ({ state: 'ok' as const, value: snapshot({}) }) };
  await expect(store.importLegacySnapshot(input)).rejects.toThrow('interrupted import');
  expect(await store.list({})).toEqual([existing]);
  expect(await store.loadMessages({ conversationId: 'legacy' })).toEqual([]);
  expect(await store.listToolGaps({})).toEqual([gap({ id: 'existing' })]);
  expect(db.prepare('SELECT * FROM jini_daemon_conversation_imports').all()).toEqual([]);
  db.exec('DROP TRIGGER refuse_receipt');
  expect(await store.importLegacySnapshot(input)).toEqual({ status: 'imported', conversations: 2, messages: 2, toolGaps: 1 });
  expect((await store.list({})).map(row => row.id)).toEqual([existing.id, 'blank', 'legacy']);
  expect(await store.loadMessages({ conversationId: 'legacy' })).toEqual(snapshot({}).conversations[0]?.messages);
});

it('leaves existing history untouched on an ID conflict, including when a preceding row was inserted', async () => {
  const { store } = await fixture({});
  const existing = await store.create({});
  const value = snapshot({});
  value.conversations[1]!.id = existing.id;
  await expect(store.importLegacySnapshot({ sourceId: 'legacy-v1', readSnapshot: () => ({ state: 'ok', value }) }))
    .rejects.toThrow('Legacy conversation IDs overlap existing history. Nothing was imported.');
  expect(await store.list({})).toEqual([existing]);
  expect(await store.loadMessages({ conversationId: 'legacy' })).toEqual([]);
});

it.each([
  null, {}, { conversations: 'wrong' }, { conversations: [null] },
  { conversations: [{ ...snapshot({}).conversations[0], createdAt: '12' }] },
  { conversations: [{ ...snapshot({}).conversations[0], updatedAt: Number.NaN }] },
  { conversations: [{ ...snapshot({}).conversations[0], title: 42 }] },
  { conversations: [{ ...snapshot({}).conversations[0], messages: [{ id: 'x', role: 'user', content: 1 }] }] },
  { conversations: [{ ...snapshot({}).conversations[0], messages: [{ id: 'x', role: 'user', content: '' }, { id: 'x', role: 'user', content: '' }] }] },
  { conversations: [snapshot({}).conversations[0], snapshot({}).conversations[0]] },
  { conversations: [], toolGaps: {} }, { conversations: [], toolGaps: [{ id: 'broken' }] },
])('rejects malformed snapshots without replacing history or writing a receipt (%#)', async value => {
  const { store, db } = await fixture({});
  const before = await store.create({});
  await expect(store.importLegacySnapshot({ sourceId: 'legacy-v1', readSnapshot: () => ({ state: 'ok', value }) }))
    .rejects.toThrow('Legacy conversation data is malformed. Nothing was imported.');
  expect(await store.list({})).toEqual([before]);
  expect(db.prepare('SELECT * FROM jini_daemon_conversation_imports').all()).toEqual([]);
});

it('distinguishes missing and unreadable sources, redacts read errors, and retries when the source is repaired', async () => {
  const { store, db } = await fixture({});
  expect(await store.importLegacySnapshot({ sourceId: 'legacy-v1', readSnapshot: () => ({ state: 'missing' }) }))
    .toEqual({ status: 'missing' });
  await expect(store.importLegacySnapshot({ sourceId: 'legacy-v1', readSnapshot: () => ({ state: 'unreadable', text: 'private transcript' }) }))
    .rejects.toThrow('Legacy conversation data is unreadable. Nothing was imported.');
  const pending = store.importLegacySnapshot({ sourceId: 'legacy-v1', readSnapshot: () => { throw new Error('/private/secret.json'); } });
  await expect(pending).rejects.toThrow('Legacy conversation data could not be read. Nothing was imported.');
  await expect(pending).rejects.not.toThrow('/private/secret.json');
  expect(db.prepare('SELECT * FROM jini_daemon_conversation_imports').all()).toEqual([]);
  expect(await store.importLegacySnapshot({ sourceId: 'legacy-v1', readSnapshot: () => ({ state: 'ok', value: snapshot({}) }) }))
    .toEqual({ status: 'imported', conversations: 2, messages: 2, toolGaps: 1 });
});

it('accepts older snapshots without audit rows, preserves equal-time list order and deduplicates bounded audit revisions', async () => {
  const { store } = await fixture({});
  const value = snapshot({});
  value.conversations[1]!.updatedAt = 34;
  expect(await store.importLegacySnapshot({ sourceId: 'old-format', readSnapshot: () => ({ state: 'ok', value: { conversations: value.conversations } }) }))
    .toEqual({ status: 'imported', conversations: 2, messages: 2, toolGaps: 0 });
  expect((await store.list({})).map(row => row.id)).toEqual(['legacy', 'blank']);
  const revised = { ...gap({ id: 'g1' }), gapLine: 'Tool gap: explanation' };
  const toolGaps = [...Array.from({ length: 1001 }, (_, n) => gap({ id: `g${n}` })), revised];
  await store.importLegacySnapshot({ sourceId: 'audit', readSnapshot: () => ({ state: 'ok', value: { conversations: [], toolGaps } }) });
  expect(await store.listToolGaps({}, { limit: 2 })).toEqual([revised, gap({ id: 'g1000' })]);
});

it('serializes concurrent imports of the same source and reads the snapshot once', async () => {
  const { store } = await fixture({});
  let reads = 0;
  const input = { sourceId: 'legacy-v1', readSnapshot: () => { reads++; return { state: 'ok' as const, value: snapshot({}) }; } };
  expect(await Promise.all([store.importLegacySnapshot(input), store.importLegacySnapshot(input)]))
    .toEqual([
      { status: 'imported', conversations: 2, messages: 2, toolGaps: 1 },
      { status: 'already-imported', conversations: 2, messages: 2, toolGaps: 1 },
    ]);
  expect(reads).toBe(1);
});

it('requires a stable source identifier and an independent transaction before reading the source', async () => {
  const { store, kernel } = await fixture({});
  let reads = 0;
  const readSnapshot = () => { reads++; return { state: 'ok' as const, value: snapshot({}) }; };
  await expect(store.importLegacySnapshot({ sourceId: '', readSnapshot }))
    .rejects.toThrow('Legacy conversation import needs a stable source identifier.');
  await kernel.transaction(async () => {
    await expect(store.importLegacySnapshot({ sourceId: 'legacy', readSnapshot }))
      .rejects.toThrow('Legacy conversation import must run outside a host transaction.');
  });
  expect(reads).toBe(0);
  expect(await store.list({})).toEqual([]);
});

it('records an empty successful snapshot so stale source contents cannot reappear later', async () => {
  const { store } = await fixture({});
  expect(await store.importLegacySnapshot({ sourceId: 'legacy', readSnapshot: () => ({ state: 'ok', value: { conversations: [] } }) }))
    .toEqual({ status: 'imported', conversations: 0, messages: 0, toolGaps: 0 });
  expect(await store.importLegacySnapshot({ sourceId: 'legacy', readSnapshot: () => ({ state: 'ok', value: snapshot({}) }) }))
    .toEqual({ status: 'already-imported', conversations: 0, messages: 0, toolGaps: 0 });
  expect(await store.list({})).toEqual([]);
});

it('retains snapshot read failures without publishing source values', async () => {
  const { store } = await fixture({});
  const cause = new Error('private data');
  await expect(store.importLegacySnapshot({ sourceId: 'legacy', readSnapshot: () => { throw cause; } }))
    .rejects.toHaveProperty('cause', cause);
});

it('retains JSON causes without publishing transcript bytes', async () => {
  const { decodeConversationJson, encodeConversationJson } = await import('../store/sql/sqlite-validation.js');
  const { thrownStack } = await import('@jini-ai/core/redaction');
  const cause = new Error('private data');
  const value = { toJSON() { throw cause; } };
  const encode = () => encodeConversationJson({ value, failureMessage: 'write failed' });
  const decode = () => decodeConversationJson({ json: 'private data', kind: 'message' });
  for (const run of [encode, decode]) {
    const error = await Promise.resolve().then(run).catch(e => e);
    expect.soft(error instanceof Error && error.cause).toBeInstanceOf(Error);
    expect.soft(thrownStack({ error })).not.toContain('private data');
  }
});
