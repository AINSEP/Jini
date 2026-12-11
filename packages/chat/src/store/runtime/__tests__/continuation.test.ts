import { expect, it } from 'vitest';
import { createContinuationChat } from '../../continuation.js';
import { createInMemoryContinuationChatStore } from '../continuation-memory.js';

const clock = { nowMs: () => 42 };
const ids = { newId: () => 'child' };
const from = { sessionId: 'origin', messageId: 'anchor' };

it('creates an empty continuation with an origin, a prompt note and the source expiry', async () => {
  const store = createInMemoryContinuationChatStore({ clock });
  await store.create({ id: 'origin', title: 'Original chat', expiresAt: 100 });
  await store.appendMessage({ conversationId: 'origin', message: { id: 'anchor', role: 'user', content: 'Original question' } });
  expect(await createContinuationChat({ store, from, title: 'Next chat' }, { clock, ids })).toBe('child');
  expect(await store.get({ id: 'child' })).toEqual({
    id: 'child', title: 'Next chat', titleSource: 'manual', messageCount: 0, createdAt: 42, updatedAt: 42, expiresAt: 100,
    forkedFrom: { ...from, at: 42 },
    continuationContext: { sourceTitle: 'Original chat', note: 'This chat continued from "Original chat". Use read_past_chat with sessionId "origin" to read that conversation.' },
  });
  expect(await store.messages({ conversationId: 'child' })).toEqual([]);
  expect(await store.messages({ conversationId: 'origin' })).toEqual([{ id: 'anchor', role: 'user', content: 'Original question', createdAt: 42 }]);
});

it('rejects a missing source or anchor before creating a continuation', async () => {
  const store = createInMemoryContinuationChatStore({ clock });
  await expect(createContinuationChat({ store, from }, { clock, ids })).rejects.toMatchObject({
    name: 'ContinuationChatError', code: 'CHAT_NOT_FOUND', message: 'CHAT_NOT_FOUND: The chat was not found in the authenticated chat store.',
  });
  await store.create({ id: 'origin' });
  await expect(createContinuationChat({ store, from }, { clock, ids })).rejects.toMatchObject({
    name: 'ContinuationChatError', code: 'CHAT_MESSAGE_NOT_FOUND', message: 'CHAT_MESSAGE_NOT_FOUND: The specified message was not found in the requested chat.',
  });
  expect(await store.get({ id: 'child' })).toBe(null);
});
