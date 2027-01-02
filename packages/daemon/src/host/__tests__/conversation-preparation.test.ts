import { expect, it, vi } from 'vitest';
import type { MessagePreparationOptions } from '@jini-ai/core/chat-storage';
import { createJsonConversationStore } from '../store/json.js';
import { createSqliteConversationStore } from '../store/sql/sqlite.js';
import { fixture, type Message } from './sqlite-conversation-fixture.js';

const KEY = ['sk', 'x7Qp'.repeat(8)].join('-');

async function open(kind: 'json' | 'sqlite', options?: MessagePreparationOptions) {
  if (kind === 'sqlite') {
    const { db, kernel, now, newId } = await fixture({});
    const store = await createSqliteConversationStore<Message>({ kernel, now, newId }, options);
    return { store, bytes: () => JSON.stringify([db.prepare('SELECT * FROM jini_daemon_messages').all(), db.prepare('SELECT * FROM jini_daemon_conversations').all()]) };
  }
  let saved = '{}';
  const store = createJsonConversationStore<Message>({
    file: { read: () => ({ state: 'ok', value: JSON.parse(saved) as unknown }), write: ({ value }) => { saved = JSON.stringify(value); }, withLock: ({ critical }) => critical() },
    now: () => 1, newId: () => 'c1',
  }, options);
  return { store, bytes: () => saved };
}

// REGRESSION: both daemon stores wrote messages exactly as received, unlike the chat stores.
it.each(['json', 'sqlite'] as const)('%s store prepares messages like every other chat store', async kind => {
  const onSecretRedacted = vi.fn();
  const redactAssistantReply = ({ text }: { text: string }) => text.replaceAll(KEY, '[gone]');
  const { store, bytes } = await open(kind, { onSecretRedacted, redactAssistantReply });
  const { id: conversationId } = await store.create({});
  await store.saveMessage({ conversationId, message: { id: 'u', role: 'user', content: `use ${KEY}`, attachments: [{ path: '/a' }] } as Message });
  // A streamed reply is saved again and again as it grows; the last piece completes the value.
  for (const end of [6, 20, KEY.length]) {
    const events = [{ kind: 'text', text: KEY.slice(0, 5) }, { kind: 'text', text: KEY.slice(5, end) }, { kind: 'raw', line: 'r'.repeat(5_000) }];
    await store.saveMessage({ conversationId, message: { id: 'a', role: 'assistant', content: KEY.slice(0, end), events } as Message });
  }
  const [user, reply] = await store.loadMessages({ conversationId });
  expect(user).toEqual({ id: 'u', role: 'user', content: 'use [token removed]', attachments: [{ path: '/a' }] });
  expect(reply).toMatchObject({ content: '[gone]', events: [{ kind: 'text', text: '[gone]' }, { kind: 'raw' }] });
  expect(bytes()).toContain('truncated before persisting');
  expect(bytes()).not.toContain('x7Qp');
  expect((await store.list({}))[0]?.title).toBe('use [token removed]');
  expect(onSecretRedacted.mock.calls).toEqual([[{ secretRedacted: true, count: 1 }]]);
});

it('does not report when the write failed', async () => {
  const onSecretRedacted = vi.fn();
  for (const kind of ['json', 'sqlite'] as const) {
    const { store } = await open(kind, { onSecretRedacted });
    await expect((async () => store.saveMessage({ conversationId: 'missing', message: { id: 'u', role: 'user', content: KEY } as Message }))()).rejects.toThrow();
  }
  expect(onSecretRedacted).not.toHaveBeenCalled();
});

it('prepares imported history the same way', async () => {
  const { store } = await open('sqlite');
  const imported = { conversations: [{ id: 'old', title: null, createdAt: 1, updatedAt: 1, messages: [{ id: 'u', role: 'user', content: `use ${KEY}` }] }] };
  const sqlite = store as Awaited<ReturnType<typeof createSqliteConversationStore<Message>>>;
  await sqlite.importLegacySnapshot({ sourceId: 's', readSnapshot: () => ({ state: 'ok', value: imported }) });
  expect((await store.loadMessages({ conversationId: 'old' }))[0]?.content).toBe('use [token removed]');
});
