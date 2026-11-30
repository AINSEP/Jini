import { describe, expect, it } from 'vitest';
import { runOpenAiCompatibleRequest } from '../openai-chat-request.js';
import type { OpenAiCompatibleRequestInit, OpenAiTurnEvent, OpenAiTurnEndReason } from '../openai-chat-types.js';

async function collectFailure({ message, thrown }: { message: string; thrown: boolean }) {
  const events: OpenAiTurnEvent[] = [];
  const endings: OpenAiTurnEndReason[] = [];
  const fetchImpl: OpenAiCompatibleRequestInit['fetchImpl'] = async () => {
    if (thrown) throw new Error(message);
    return { ok: false, status: 401, body: null, text: async () => JSON.stringify({ error: { message } }) };
  };
  await runOpenAiCompatibleRequest({
    url: 'https://provider.example.test/chat', headers: {}, body: {}, redactSecretsList: [],
    guardMessageId: 'jb03', providerLabel: 'Fixture provider',
    onEvent: event => events.push(event), emitEnd: reason => endings.push(reason), hasEnded: () => endings.length > 0,
  }, { fetchImpl });
  expect(endings).toEqual(['error']);
  return events.filter(event => event.type === 'error').map(event => event.message);
}

describe('JB03 provider errors retain useful details without credentials', () => {
  it.each([false, true])('preserves non-credential details (transport exception: %s)', async thrown => {
    const message = 'TokenBearer authentication failed for /home/alex/CustomerPortal2026ProductionSourceFilesAndDocuments';
    expect(await collectFailure({ message, thrown })).toEqual([message]);
  });

  it.each([false, true])('masks custom auth headers in errors (transport exception: %s)', async thrown => {
    const secret = ['fixture', 'credential', '73'].join('-');
    const message = `X-Custom-Auth: ${secret}\nRequest refused by provider`;
    expect(await collectFailure({ message, thrown }))
      .toEqual(['X-Custom-Auth: [REDACTED:labeled_secret]\nRequest refused by provider']);
  });
});
