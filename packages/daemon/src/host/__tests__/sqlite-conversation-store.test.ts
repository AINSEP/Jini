import { expect, it } from 'vitest';
import { createSqliteConversationStore } from '../store/sql/sqlite.js';
import { fixture, gap, type Message } from './sqlite-conversation-fixture.js';

it('creates blank conversations, orders summaries, renames and removes without crossing conversations', async () => {
  const { store, db } = await fixture({});
  const first = await store.create({});
  const second = await store.create({});
  expect(first).toEqual({ id: 'c1', title: null, messageCount: 0, createdAt: 101, updatedAt: 101 });
  expect(await store.list({})).toEqual([second, first]);
  await store.saveMessage({ conversationId: first.id, message: { id: 'shared', role: 'user', content: 'first' } });
  await store.saveMessage({ conversationId: second.id, message: { id: 'shared', role: 'user', content: 'second' } });
  await store.rename({ id: first.id, title: 'Renamed' });
  expect(await store.list({})).toEqual([
    { ...first, title: 'Renamed', messageCount: 1, updatedAt: 105 },
    { ...second, title: 'second', messageCount: 1, updatedAt: 104 },
  ]);
  await store.remove({ id: first.id });
  await store.remove({ id: 'missing' });
  expect(await store.loadMessages({ conversationId: first.id })).toEqual([]);
  expect(await store.loadMessages({ conversationId: second.id })).toEqual([{ id: 'shared', role: 'user', content: 'second' }]);
  expect(db.prepare('SELECT conversation_id FROM jini_daemon_messages').all()).toEqual([{ conversation_id: second.id }]);
});

it('upserts complete message JSON in place and derives a title only from the first nonblank user message', async () => {
  const { store, kernel, now, newId } = await fixture({});
  const { id } = await store.create({});
  const assistant: Message = { id: 'a', role: 'assistant', content: 'Partial', resumable: true,
    lastRunEventId: 'event-8', events: [{ type: 'tool_result', result: { nested: [0, false] } }],
    attachments: [{ path: '/image', kind: 'image' }], extension: { nested: [null, { hostField: 'kept' }] } };
  await store.saveMessage({ conversationId: id, message: assistant });
  await store.saveMessage({ conversationId: id, message: { id: 'blank', role: 'user', content: ' \n ' } });
  expect((await store.list({}))[0]?.title).toBeNull();
  await store.saveMessage({ conversationId: id, message: { id: 'u', role: 'user', content: `${'x'.repeat(70)}\nnext` } });
  const updated = { ...assistant, content: 'Complete', resumable: false, lastRunEventId: 'event-9' };
  await store.saveMessage({ conversationId: id, message: updated });
  const reopened = await createSqliteConversationStore<Message>({ kernel, now, newId });
  expect(await reopened.loadMessages({ conversationId: id })).toEqual([
    updated, { id: 'blank', role: 'user', content: ' \n ' }, { id: 'u', role: 'user', content: `${'x'.repeat(70)}\nnext` },
  ]);
  expect(await reopened.list({})).toEqual([{ id, title: 'x'.repeat(60), messageCount: 3, createdAt: 101, updatedAt: 105 }]);
  await store.rename({ id, title: '' });
  await store.saveMessage({ conversationId: id, message: { id: 'later', role: 'user', content: 'Do not retitle' } });
  expect((await store.list({}))[0]?.title).toBe('');
});

it('rejects missing conversations and rolls back message writes when the summary update fails', async () => {
  const { store, db } = await fixture({});
  await expect(store.rename({ id: 'missing', title: 'title' })).rejects.toThrow('Conversation does not exist.');
  await expect(store.saveMessage({ conversationId: 'missing', message: { id: 'm', role: 'user', content: 'text' } }))
    .rejects.toThrow('Conversation does not exist.');
  const before = await store.create({});
  db.exec("CREATE TRIGGER refuse_update BEFORE UPDATE ON jini_daemon_conversations BEGIN SELECT RAISE(ABORT, 'blocked summary'); END");
  await expect(store.saveMessage({ conversationId: before.id, message: { id: 'm', role: 'user', content: 'text' } }))
    .rejects.toThrow('blocked summary');
  expect(await store.loadMessages({ conversationId: before.id })).toEqual([]);
  expect(await store.list({})).toEqual([before]);
});

it('serializes concurrent message writes without losing messages and joins host transactions', async () => {
  const { store, kernel } = await fixture({});
  const { id } = await store.create({});
  const messages = Array.from({ length: 8 }, (_, n) => ({ id: `m${n}`, role: 'user', content: `turn ${n}` }));
  await Promise.all(messages.map(message => store.saveMessage({ conversationId: id, message })));
  expect(await store.loadMessages({ conversationId: id })).toEqual(messages);
  const before = await store.list({});
  const failure = new Error('Host refused the composed update');
  await expect(kernel.transaction(async () => {
    await store.saveMessage({ conversationId: id, message: { id: 'rollback', role: 'assistant', content: 'discard' } });
    await store.rename({ id, title: 'discard' });
    await store.appendToolGap({ entry: gap({ id: 'discard' }) });
    throw failure;
  })).rejects.toBe(failure);
  expect(await store.list({})).toEqual(before);
  expect(await store.loadMessages({ conversationId: id })).toEqual(messages);
  expect(await store.listToolGaps({})).toEqual([]);
});

it('upserts bounded tool gaps by append order, retains revisions, and clamps read limits', async () => {
  const { store, db } = await fixture({});
  for (let n = 0; n < 1001; n++) await store.appendToolGap({ entry: gap({ id: `g${n}` }) });
  const revised = { ...gap({ id: 'g1' }), gapLine: 'Tool gap: revised explanation' };
  await store.appendToolGap({ entry: revised });
  expect(db.prepare('SELECT count(*) AS count FROM jini_daemon_tool_gaps').get()).toEqual({ count: 1000 });
  expect(await store.listToolGaps({}, { limit: 2 })).toEqual([revised, gap({ id: 'g1000' })]);
  expect(await store.listToolGaps({}, { limit: 0 })).toEqual([revised]);
  expect(await store.listToolGaps({}, { limit: 2.9 })).toEqual([revised, gap({ id: 'g1000' })]);
  expect(await store.listToolGaps({}, { limit: Number.NEGATIVE_INFINITY })).toEqual([revised]);
  expect((await store.listToolGaps({})).length).toBe(100);
  expect((await store.listToolGaps({}, { limit: Number.NaN })).length).toBe(100);
  expect((await store.listToolGaps({}, { limit: Number.POSITIVE_INFINITY })).length).toBe(200);
  expect((await store.listToolGaps({}, { limit: 500 })).length).toBe(200);
  expect(db.prepare('SELECT id FROM jini_daemon_tool_gaps WHERE id = ?').all('g0')).toEqual([]);
});

it('retains tool-gap audits after transcript writes and conversation deletion', async () => {
  const { store } = await fixture({});
  const { id } = await store.create({});
  const entry = { ...gap({ id: 'audit' }), chatId: id, type: 'native_tool_used' as const };
  await store.appendToolGap({ entry });
  await store.saveMessage({ conversationId: id, message: { id: 'm', role: 'user', content: 'Request' } });
  await store.remove({ id });
  expect(await store.list({})).toEqual([]);
  expect(await store.listToolGaps({})).toEqual([entry]);
});

it('refuses unencodable messages without losing existing transcript data', async () => {
  const { store } = await fixture({});
  const before = await store.create({});
  const message = { id: 'bad', role: 'user', content: 'private text', extension: { nested: [1n] } };
  await expect(store.saveMessage({ conversationId: before.id, message }))
    .rejects.toThrow('Conversation message could not be encoded. Nothing was written.');
  expect(await store.list({})).toEqual([before]);
  expect(await store.loadMessages({ conversationId: before.id })).toEqual([]);
});

it('reports unreadable stored JSON without echoing the private stored value', async () => {
  const { store, db } = await fixture({});
  const { id } = await store.create({});
  await store.saveMessage({ conversationId: id, message: { id: 'm', role: 'user', content: 'Request' } });
  await store.appendToolGap({ entry: gap({ id: 'audit' }) });
  db.prepare('UPDATE jini_daemon_messages SET json = ?').run('private transcript broken JSON');
  db.prepare('UPDATE jini_daemon_tool_gaps SET json = ?').run('private audit broken JSON');
  const messages = store.loadMessages({ conversationId: id });
  await expect(messages).rejects.toThrow('Stored conversation message could not be read.');
  await expect(messages).rejects.not.toThrow('private transcript');
  const audit = store.listToolGaps({});
  await expect(audit).rejects.toThrow('Stored conversation audit entry could not be read.');
  await expect(audit).rejects.not.toThrow('private audit');
  expect(db.prepare('SELECT json FROM jini_daemon_messages').all()).toEqual([{ json: 'private transcript broken JSON' }]);
});

it('awaits removal listeners and stops notifying them after unsubscribe', async () => {
  const { store } = await fixture({});
  const first = await store.create({});
  const second = await store.create({});
  const removed: string[] = [];
  const unsubscribe = store.onRemoved!(async ({ id }) => {
    expect(await store.list({})).toEqual([second]);
    removed.push(id);
  });
  await store.remove({ id: first.id });
  expect(removed).toEqual([first.id]);
  unsubscribe();
  await store.remove({ id: second.id });
  expect(removed).toEqual([first.id]);
});
