import { describe, expect, it } from 'vitest';
import { createModelBroker } from '../model-broker.js';
import type { NativeModelProtocol } from '../model-broker.js';
import { call, chatBody, chatDone, chatFinish, chatTool, chatUsage, deferred, event, fixture, nativeResponse, secret, splitBytes } from './model-broker-fixture.js';

const anthropicBody = { model: 'bound-model', stream: true, max_tokens: 30, messages: [{ role: 'user', content: 'hi' }] };
const googleBody = { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 30 } };
const anthropic = (type: string, fields = {}): string => event({ type, ...fields }, type);
const anthropicEvents = [
  anthropic('message_start', { message: { usage: { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 4,
    cache_creation_input_tokens: 5, cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 2 } } } }),
  anthropic('content_block_start', { index: 0, content_block: { type: 'tool_use', name: 'search', id: 't1', input: {} } }),
  anthropic('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"q":"雪"}' } }),
  anthropic('content_block_stop', { index: 0 }),
  anthropic('message_delta', { delta: {}, usage: { output_tokens: 2 } }),
  anthropic('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 3 } }),
  anthropic('message_stop'),
].join('');
const googleEvents = [
  event({ candidates: [{ index: 0, content: { parts: [{ functionCall: { name: 'search', args: { q: '雪' } } }] } }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 } }),
  event({ candidates: [{ index: 0, finishReason: 'STOP' }] }),
  event({ usageMetadata: { promptTokenCount: 10, cachedContentTokenCount: 2, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 17 } }),
].join('').replaceAll('\n', '\r\n');
const openaiEvents = chatTool + chatFinish + event({ choices: [], usage: {
  prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 2 }, completion_tokens: 3,
  completion_tokens_details: { reasoning_tokens: 2 }, total_tokens: 14,
} }) + chatDone;

const cases = [
  { protocol: 'anthropic', suffix: '/v1/messages', path: '/v1/messages', key: 'x-api-key', value: secret,
    body: anthropicBody, wire: anthropicEvents, totalTokens: null, cost: '32' },
  { protocol: 'openai', suffix: '/chat/completions', path: '/v1/chat/completions', key: 'authorization', value: 'Bearer ' + secret,
    body: chatBody, wire: openaiEvents, totalTokens: 14, cost: '26' },
  { protocol: 'google', suffix: '/v1beta/models/bound-model:streamGenerateContent', path: '/v1beta/models/bound-model:streamGenerateContent?alt=sse',
    key: 'x-goog-api-key', value: secret, body: googleBody, wire: googleEvents, totalTokens: 17, cost: '32' },
] satisfies Array<{ protocol: NativeModelProtocol; suffix: string; path: string; key: string; value: string; body: unknown; wire: string; totalTokens: number | null; cost: string }>;

describe('native model broker', () => {
  it.each(cases)('passes $protocol wire events unchanged and prices native evidence', async ({ protocol, suffix, path, key, value, body, wire, totalTokens, cost }) => {
    const f = fixture({ binding: { protocol }, upstream: async () => nativeResponse(splitBytes(wire)) });
    const response = await createModelBroker(f.ports, f.limits).handle(call(body, { suffix }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(wire);
    expect(f.order).toEqual(['intent', 'send', 'completion']);
    expect(f.sent[0]).toMatchObject({ url: 'https://models.example.test' + path, pinnedAddress: { address: '8.8.8.8', family: 4 },
      init: { method: 'POST', redirect: 'error', headers: { [key]: value } } });
    expect(f.sent[0]?.init.headers['x-extra']).toBeUndefined();
    expect(JSON.parse(f.sent[0]!.init.body)).toEqual(body);
    expect(f.rows[1]).toMatchObject({ scope: 'host/tenant/1', requestId: 'server-id', kind: 'completion', costUsdMicros: cost, usage: { totalTokens } });
  });

  it('holds the finish frame and usage trailer until the completion is durable', async () => {
    const f = fixture({ upstream: async () => nativeResponse(splitBytes(chatTool + chatFinish + chatUsage + chatDone)) });
    const entered = deferred<void>();
    const durable = deferred<void>();
    const append = f.ports.ledger.append;
    f.ports.ledger.append = async input => {
      if (input.row.kind === 'completion') { entered.resolve(); await durable.promise; }
      return append(input);
    };
    const reader = (await createModelBroker(f.ports, f.limits).handle(call())).body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(chatTool);
    const tail = reader.read().then(result => { f.order.push('terminal'); return result; });
    await entered.promise;
    expect(f.order).toEqual(['intent', 'send']);
    durable.resolve();
    expect(new TextDecoder().decode((await tail).value)).toBe(chatFinish + chatUsage + chatDone);
    expect(f.order).toEqual(['intent', 'send', 'completion', 'terminal']);
    expect((await reader.read()).done).toBe(true);
  });

  it.each([['denied', 403], ['revoked after intent', 403], ['intent write refused', 503]] as const)(
    'sends nothing when %s', async (scenario, status) => {
      const f = fixture();
      f.ports.authorize = async () => scenario === 'denied' || (scenario === 'revoked after intent' && f.rows.length > 0)
        ? null : f.binding;
      if (scenario === 'intent write refused') f.ports.ledger.append = async () => { throw new Error(secret); };
      const response = await createModelBroker(f.ports, f.limits).handle(call());
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain(secret);
      expect(f.sent).toEqual([]);
    },
  );

  it.each([
    call({ ...chatBody, max_completion_tokens: 65 }),
    call({ ...chatBody, max_tokens: 2 }),
    call({ ...chatBody, model: 'other' }),
    call({ ...chatBody, baseUrl: 'https://evil.invalid' }),
    call({ ...chatBody, extraHeaders: { authorization: 'Bearer evil' } }),
    call({ ...chatBody, n: 2 }),
    call({ ...chatBody, messages: [{ role: 'user', content: [{ type: 'file', file: { file_id: 'server-file' } }] }] }),
    call({ ...chatBody, stream: false }),
    call(chatBody, { providerId: 'other' }),
    call(chatBody, { suffix: '/v1/messages' }),
    call(chatBody, { query: '?api_key=override' }),
  ])('rejects invalid requests before intent and egress (%#)', async (input) => {
    const f = fixture();
    const response = await createModelBroker(f.ports, f.limits).handle(input);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(f.order).toEqual([]);
  });

  it('rejects a Gemini route whose path model differs from the grant', async () => {
    const f = fixture({ binding: { protocol: 'google' } });
    const response = await createModelBroker(f.ports, f.limits).handle(call(googleBody, {
      suffix: '/v1beta/models/other:streamGenerateContent', query: '?alt=sse',
    }));
    expect(response.status).toBe(403);
    expect(f.sent).toEqual([]);
  });

  it('denies provider-hosted file references but preserves inline Gemini images', async () => {
    const f = fixture({ binding: { protocol: 'google' }, upstream: async () => nativeResponse(splitBytes(googleEvents)) });
    const broker = createModelBroker(f.ports, f.limits);
    const suffix = '/v1beta/models/bound-model:streamGenerateContent';
    const file = { ...googleBody, contents: [{ parts: [{ fileData: { fileUri: 'https://provider.example/files/other-tenant' } }] }] };
    expect((await broker.handle(call(file, { suffix }))).status).toBe(400);
    expect(f.order).toEqual([]);
    const inline = { ...googleBody, contents: [{ parts: [{ inlineData: { mimeType: 'image/png', data: 'YQ==' } }] }] };
    expect(await (await broker.handle(call(inline, { suffix }))).text()).toBe(googleEvents);
    expect(JSON.parse(f.sent[0]!.init.body)).toEqual(inline);
  });
});
