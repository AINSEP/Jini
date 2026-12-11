import type { ToolRegistration } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { sqliteFixture } from '../../__tests__/fixtures.js';
import { createContinuationChat } from '../../continuation.js';
import { createInMemoryContinuationChatStore } from '../continuation-memory.js';
import { buildReadPastChatRegistration } from '../continuation-tools.js';
import { buildAssistantHistoryRegistrations } from '../history-tools.js';

const principal = { id: 'owner' };
const run = { id: 'run' };
const clock = { nowMs: () => 100 };
const forkedFrom = (sessionId: string) => ({ sessionId, messageId: 'anchor', at: 100 });
const call = (registration: ToolRegistration, input: unknown) => registration.handler({
  principal, run, input, executionId: 'call', signal: new AbortController().signal,
});

it('registers read_past_chat in the history tool bundle when the run scope is bound', async () => {
  const fixture = await sqliteFixture();
  try {
    const store = fixture.make({ scopeId: 'workspace', ownerKind: 'user', ownerId: 'owner' }, clock);
    const getRunChat = vi.fn(async () => ({ sessionId: 'current', store }));
    const tools = buildAssistantHistoryRegistrations({ ports: { getStore: async () => store, pastChat: { getRunChat } } });
    expect(tools.map(tool => [tool.descriptor.id, tool.descriptor.readOnly])).toEqual([
      ['assistant_chats_list', true], ['assistant_chat_read', true], ['read_past_chat', true],
    ]);
    const registration = tools[2]!;
    expect(await registration.policy.authorize({ principal, run, tool: registration.descriptor, input: { sessionId: 'first' } })).toBe('allow');
    await store.create({ id: 'first' });
    for (const [id, role, content] of [['m1', 'user', 'First'], ['m2', 'assistant', 'Reply'], ['m3', 'user', 'Latest']] as const) {
      await store.appendMessage({ conversationId: 'first', message: { id, role, content, createdAt: 99 } });
    }
    await createContinuationChat({ store, from: { sessionId: 'first', messageId: 'm3' } }, { clock, ids: { newId: () => 'second' } });
    await store.appendMessage({ conversationId: 'second', message: { id: 'm4', role: 'user', content: 'Next chat' } });
    await createContinuationChat({ store, from: { sessionId: 'second', messageId: 'm4' } }, { clock, ids: { newId: () => 'current' } });
    expect(await call(registration, { sessionId: 'first', limit: 2 })).toEqual({ messages: [
      { id: 'm2', role: 'assistant', text: 'Reply', time: 99 }, { id: 'm3', role: 'user', text: 'Latest', time: 99 },
    ], nextBefore: 'm2' });
    expect(await call(registration, { sessionId: 'first', before: 'm2' })).toEqual({
      messages: [{ id: 'm1', role: 'user', text: 'First', time: 99 }], nextBefore: null,
    });
    expect(getRunChat.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ principalId: 'owner', runId: 'run' }]));
    await expect(call(registration, { sessionId: 'first', before: 'missing' })).rejects.toMatchObject({
      name: 'ContinuationChatError', code: 'CHAT_MESSAGE_NOT_FOUND',
      message: 'CHAT_MESSAGE_NOT_FOUND: The specified message was not found in the requested chat.',
    });
  } finally {
    await fixture.close();
  }
});

it('stops at fork cycles and distinguishes a missing linked chat from an unrelated chat', async () => {
  const store = createInMemoryContinuationChatStore({ clock });
  await store.create({ id: 'a', forkedFrom: forkedFrom('b') });
  await store.create({ id: 'b', forkedFrom: forkedFrom('a') });
  await store.create({ id: 'orphan', forkedFrom: forkedFrom('removed') });
  const registration = (sessionId: string) => buildReadPastChatRegistration({ ports: { getRunChat: () => ({ sessionId, store }) } });
  expect(await call(registration('a'), { sessionId: 'b' })).toEqual({ messages: [], nextBefore: null });
  for (const sessionId of ['unrelated', 'a']) {
    await expect(call(registration('a'), { sessionId })).rejects.toMatchObject({
      name: 'ContinuationChatError', code: 'CHAT_NOT_LINKED',
      message: 'CHAT_NOT_LINKED: The requested chat is not linked as an ancestor of the current chat.',
    });
  }
  await expect(call(registration('orphan'), { sessionId: 'removed' })).rejects.toMatchObject({
    name: 'ContinuationChatError', code: 'CHAT_NOT_FOUND',
    message: 'CHAT_NOT_FOUND: The chat was not found in the authenticated chat store.',
  });
});

it('allows an explicit wider policy within the authenticated store and enforces page bounds', async () => {
  const store = createInMemoryContinuationChatStore({ clock });
  const rows = Array.from({ length: 201 }, (_, index) => ({ id: `m${index}`, role: 'user' as const, text: `Message ${index}`, time: 100 }));
  await store.create({ id: 'current' });
  await store.create({ id: 'past' });
  for (const row of rows) await store.appendMessage({ conversationId: 'past', message: { id: row.id, role: row.role, content: row.text } });
  const allowRead = vi.fn(() => true);
  const registration = buildReadPastChatRegistration({ ports: { getRunChat: () => ({ sessionId: 'current', store }), readPolicy: { allowRead } } });
  expect(await call(registration, { sessionId: 'past' })).toEqual({ messages: rows.slice(-50), nextBefore: 'm151' });
  expect(allowRead).toHaveBeenCalledExactlyOnceWith({ principalId: 'owner', runId: 'run', currentSessionId: 'current', sessionId: 'past' });
  expect(await call(registration, { sessionId: 'past', limit: 200 })).toEqual({ messages: rows.slice(1), nextBefore: 'm1' });
  await expect(call(registration, { sessionId: 'past', limit: 201 })).rejects.toThrow('read_past_chat limit must be an integer from 1 through 200.');
  await expect(call(registration, { sessionId: 'absent' })).rejects.toMatchObject({
    name: 'ContinuationChatError', code: 'CHAT_NOT_FOUND',
    message: 'CHAT_NOT_FOUND: The chat was not found in the authenticated chat store.',
  });
});
