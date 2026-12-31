import { expect, it, vi } from 'vitest';
import { providerTurnAdapters, resolveProviderProtocol, runProviderToolTurn } from '../tool-turn.js';
import type { PinnedFetch } from '../connection-guard.js';

it('streams Responses text and continues with finalized tool output', async () => {
  expect(resolveProviderProtocol({ provider: 'openai-responses' }, { includeResponses: true })).toBe('openai-responses');
  const requests: Record<string, unknown>[] = [];
  const fetchImpl: PinnedFetch = async ({ url, init }) => {
    expect(url).toBe('http://127.0.0.1/v1/responses');
    requests.push(JSON.parse(String(init.body)));
    const output = requests.length === 1 ? [{ type: 'function_call', name: 'lookup', arguments: '{}', call_id: 'abc' }] : [];
    const frames = output.length ? [] : [{ type: 'response.output_text.delta', delta: 'Answer' }];
    const body = [...frames, { type: 'response.completed', response: { output } }].map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('');
    return { ok: true, status: 200, text: async () => body, body: { async *[Symbol.asyncIterator]() { yield Buffer.from(body); } } };
  };
  const onEvent = vi.fn();
  await runProviderToolTurn({
    protocol: 'openai-responses', apiKey: 'fixture', model: 'example', system: '', messages: [{ role: 'user', content: 'Hello' }],
    adapters: { ...providerTurnAdapters, 'openai-responses': (required, optional) =>
      providerTurnAdapters['openai-responses']!(required, { ...optional, fetchImpl }) },
    tools: [{ id: 'lookup', inputSchema: { type: 'object', properties: {} } }],
    executeTool: async () => ({ content: 'result' }), onEvent,
  }, { baseUrl: 'http://127.0.0.1' });
  expect(requests[1]?.input).toContainEqual({ type: 'function_call_output', call_id: 'abc', output: 'result' });
  expect(onEvent).toHaveBeenCalledWith({ type: 'text_delta', delta: 'Answer' });
});

it('never starts a tool from a provisional call when the stream ends early', async () => {
  const executeTool = vi.fn(async () => ({ content: 'ok' }));
  const onEvent = vi.fn();
  const fetchImpl: PinnedFetch = async () => ({
    ok: true, status: 200, text: async () => '',
    body: { async *[Symbol.asyncIterator]() {
      const item = { type: 'function_call', name: 'lookup', arguments: '{}', call_id: 'a' };
      yield Buffer.from('data: ' + JSON.stringify({ type: 'response.output_item.done', item }) + '\n\n');
    } },
  });
  await providerTurnAdapters['openai-responses']!({ apiKey: 'fixture', model: 'example', messages: [], onEvent },
    { fetchImpl, baseUrl: 'http://127.0.0.1', executeTool });
  expect(executeTool).not.toHaveBeenCalled();
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'end', reason: 'error' }));
});
