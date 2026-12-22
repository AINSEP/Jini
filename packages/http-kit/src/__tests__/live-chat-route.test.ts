import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { allowAllOrigins, denyAllOrigins } from '@jini-ai/core/contracts/server/testing';
import { mountJsonRoute } from '../adapter.js';
import { defineCloseLiveChatRoute, type CloseLiveChatDeps } from '../live-chat-route.js';
import { listen } from './route-test-host.js';

async function host(deps: CloseLiveChatDeps, originPolicy = allowAllOrigins) {
  const app = express();
  app.use(express.json());
  mountJsonRoute({ app, spec: defineCloseLiveChatRoute({ path: '/api/chat-session/close' }), deps, adapter: { originPolicy } });
  const base = await listen({ app });
  return (body: unknown) => fetch(`${base}/api/chat-session/close`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body),
  });
}

describe('close live chat route', () => {
  it('closes only the signed-in principal\'s chat', async () => {
    const closeLiveChats = vi.fn(async () => undefined);
    const post = await host({ principalId: 'ana', closeLiveChats });
    const response = await post({ chatId: 'chat-1' });
    expect([response.status, await response.json()]).toEqual([200, { closed: true }]);
    expect(closeLiveChats).toHaveBeenCalledWith({ chatId: 'chat-1', principalId: 'ana' });
  });

  it('closes several of the caller\'s chats, and needs the host\'s say-so for anyone else\'s', async () => {
    const closeLiveChats = vi.fn(async () => undefined);
    const own = await host({ principalId: 'ana', closeLiveChats });
    await own({ chatIds: ['chat-1', 'chat-2'] });
    expect(closeLiveChats.mock.calls).toEqual([[{ chatId: 'chat-1', principalId: 'ana' }], [{ chatId: 'chat-2', principalId: 'ana' }]]);
    closeLiveChats.mockClear();
    for (const body of [{ principalId: 'bea' }, { everyone: true }, { chatId: 'chat-1', principalId: 'bea' }]) {
      expect((await own(body)).status).toBe(403);
    }
    expect(closeLiveChats).not.toHaveBeenCalled();
    const canCloseOthers = vi.fn(() => true);
    const admin = await host({ principalId: 'ana', closeLiveChats, canCloseOthers });
    await admin({ principalId: 'bea' });
    await admin({ everyone: true, idleOnly: true });
    expect(closeLiveChats.mock.calls).toEqual([[{ principalId: 'bea' }], [{ idleOnly: true }]]);
    expect(canCloseOthers.mock.calls).toEqual([[{ principalId: 'bea' }], [{}]]);
  });

  it('passes idleOnly through so a chat that is answering is left alone', async () => {
    const closeLiveChats = vi.fn(async () => undefined);
    const post = await host({ principalId: 'ana', closeLiveChats });
    await post({ chatId: 'chat-1', idleOnly: true });
    expect(closeLiveChats).toHaveBeenCalledWith({ chatId: 'chat-1', principalId: 'ana', idleOnly: true });
  });

  it('answers closed: false when the host runs no live chats', async () => {
    const post = await host({ principalId: 'ana' });
    const response = await post({ chatId: 'chat-1' });
    expect([response.status, await response.json()]).toEqual([200, { closed: false }]);
  });

  it('refuses a cross-origin request before closing anything', async () => {
    const closeLiveChats = vi.fn(async () => undefined);
    const post = await host({ principalId: 'ana', closeLiveChats }, denyAllOrigins);
    expect((await post({ chatId: 'chat-1' })).status).toBe(403);
    expect(closeLiveChats).not.toHaveBeenCalled();
  });

  it.each([
    [{}, 'Send the chat to close as "chatId", a non-empty string of at most 256 characters. (LIVE_CHAT_CLOSE_INVALID)'],
    [{ chatId: '' }, 'Send the chat to close as "chatId", a non-empty string of at most 256 characters. (LIVE_CHAT_CLOSE_INVALID)'],
    [{ chatId: 'x'.repeat(257) }, 'Send the chat to close as "chatId", a non-empty string of at most 256 characters. (LIVE_CHAT_CLOSE_INVALID)'],
    [{ chatId: 'chat-1', idleOnly: 'yes' }, '"idleOnly" must be true or false when it is sent. (LIVE_CHAT_CLOSE_INVALID)'],
  ])('refuses %j with a specific message and never closes anything', async (body, message) => {
    const closeLiveChats = vi.fn(async () => undefined);
    const post = await host({ principalId: 'ana', closeLiveChats });
    const response = await post(body);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: { code: 'VALIDATION_FAILED', message } });
    expect(closeLiveChats).not.toHaveBeenCalled();
  });
});
