import { runOllamaToolTurn } from '../ollama-chat.js';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { anthropicTurnSse, googleTurnSse } from '../../eval/fake-model.js';
import { runProviderToolTurn, providerTurnAdapters } from '../tool-turn.js';

type Event = { type: string };
type Protocol = 'openai' | 'openai-responses' | 'anthropic' | 'google' | 'ollama';

const frame = (data: unknown) => 'data: ' + JSON.stringify(data) + '\n\n';
const done = 'data: [DONE]\n\n';
const partial = frame({ choices: [{ delta: { content: 'Checking the document' } }] });

async function stream(protocol: Protocol, body: string, status = 200,
  extras: { signal?: AbortSignal; executeTool?: () => Promise<never> } = {}) {
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(status, { 'content-type': status === 200 ? 'text/event-stream' : 'application/json' });
    res.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const events: Event[] = [];
  try {
    const options = { baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, ...extras };
    const common = { apiKey: 'fixture-key', model: 'example', onEvent: (event: Event) => events.push(event) };
    const messages = [{ role: 'user', content: 'Summarize the document' }] as const;
    if (protocol === 'ollama') await runOllamaToolTurn({ ...common, messages }, options);
    else if (status === 200 && !extras.executeTool) {
      await runProviderToolTurn({ ...common, messages, protocol, system: '', adapters: providerTurnAdapters,
        tools: [], executeTool: async () => { throw new Error('Unexpected tool'); } }, options);
    } else if (protocol === 'anthropic') await providerTurnAdapters.anthropic({ ...common, messages, maxTokens: 512 }, options);
    else if (protocol === 'google') await providerTurnAdapters.google({ ...common, contents: [] }, options);
    else await providerTurnAdapters[protocol]!({ ...common, messages }, options);
    return events;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

function expectFailure(events: Event[], detail: string) {
  expect(events.filter(e => e.type === 'end')).toEqual([{ type: 'end', reason: 'error' }]);
  expect(events.filter(e => e.type === 'error')).toEqual([expect.objectContaining({ message: expect.stringContaining(detail) })]);
  expect(JSON.stringify(events)).not.toContain('fixture-key');
}

it.each([401, 429, 500, 503])('reports HTTP %i once', async status => {
  const events = await stream('openai', JSON.stringify({ error: { message: 'Try again' } }), status);
  expectFailure(events, 'Try again');
  expect(events).toContainEqual({ type: 'error', code: String(status), message: 'Try again' });
});

it.each(['', partial, partial + 'data: {"choices": ['])('reports an unterminated stream %s', async body => {
  expectFailure(await stream('openai', body), 'finish reason');
});

const message = 'Quota exhausted for fixture-key';
it.each([
  ['openai', partial + frame({ error: { message } }) + done],
  ['openai-responses', frame({ type: 'response.failed', response: { error: { message } } })],
  ['openai-responses', frame({ type: 'error', message })],
] as const)('preserves the provider explanation in %s %s', async (protocol, body) => {
  expectFailure(await stream(protocol, body), 'Quota exhausted');
});

it.each([
  ['anthropic', anthropicTurnSse({ turn: {}, messageId: 'one' })],
  ['openai', frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + done],
  ['openai-responses', frame({ type: 'response.completed', response: { output: [] } })],
] as const)('rejects an empty first answer from %s', async (protocol, body) => {
  expectFailure(await stream(protocol, body), 'no text');
});

it('reports a clean EOF before Ollama closes a partial reply', async () => {
  const body = JSON.stringify({ message: { role: 'assistant', content: 'Checking' }, done: false });
  expectFailure(await stream('ollama', body), 'stream ended');
});

const cli = anthropicTurnSse({ turn: { text: 'Partial' }, messageId: 'one' });
it('reports a clean EOF before the Messages stop reason', async () => {
  expectFailure(await stream('anthropic', cli.split('event: message_delta')[0]!), 'stop reason');
});
it('reports a clean EOF before the Google finish reason', async () => {
  const body = frame({ candidates: [{ content: { parts: [{ text: 'Partial' }] } }] });
  expectFailure(await stream('google', body), 'finish reason');
});

const turn = { toolCalls: [{ id: 'lookup', name: 'lookup', input: {} }] };
it.each([
  ['anthropic', anthropicTurnSse({ turn, messageId: 'one' })],
  ['ollama', JSON.stringify({ message: { tool_calls: [{ function: { name: 'lookup', arguments: {} } }] }, done: true })],
  ['google', googleTurnSse({ turn })],
  ['openai', frame({ choices: [{ finish_reason: 'tool_calls', delta: { tool_calls: [
    { index: 0, id: 'lookup', function: { name: 'lookup', arguments: '{}' } },
  ] } }] }) + done],
] as const)('stopping %s while waiting for a tool settles the turn', async (protocol, body) => {
  const controller = new AbortController();
  let calls = 0;
  const events = await stream(protocol, body, 200, {
    signal: controller.signal,
    executeTool: () => {
      calls++;
      controller.abort();
      return new Promise<never>(() => {});
    },
  });
  expect(calls).toBe(1);
  expect(events.filter(e => e.type === 'end')).toEqual([{ type: 'end', reason: 'error' }]);
  expect(events.filter(e => e.type === 'tool_result')).toEqual([]);
}, 3000);

it.each([
  ['google', frame({ error: { message } })],
  ['ollama', JSON.stringify({ error: message })],
] as const)('explains %s provider failures before the first token', async (protocol, body) => {
  expectFailure(await stream(protocol, body), 'Quota exhausted');
});

it('keeps the Responses output limit after partial text', async () => {
  const body = frame({ type: 'response.output_text.delta', delta: 'Draft' })
    + frame({ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } });
  const events = await stream('openai-responses', body);
  expect(events.filter(e => e.type === 'text_delta')).toEqual([{ type: 'text_delta', delta: 'Draft' }]);
  expect(events.filter(e => e.type === 'error')).toEqual([]);
  expect(events.filter(e => e.type === 'end')).toEqual([{ type: 'end', reason: 'output_limit', status: 'succeeded' }]);
});
