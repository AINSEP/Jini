import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { runOllamaToolTurn } from '../ollama-chat.js';
import { providerTurnAdapters, runProviderToolTurn } from '../tool-turn.js';

type Event = { type: string; message?: string };
type Protocol = 'openai' | 'openai-responses' | 'anthropic' | 'ollama';

const sse = (...frames: unknown[]) => frames.map(data => `data: ${JSON.stringify(data)}\n\n`).join('');
const ndjson = (...lines: unknown[]) => lines.map(line => `${JSON.stringify(line)}\n`).join('');
const openAi = (delta: object) => sse({ choices: [{ delta }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n';
const anthropic = (...blocks: unknown[]) => sse(...blocks, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' });
const responses = (...output: object[]) => sse({ type: 'response.completed', response: { output } });
const ollama = (message: object) => ndjson({ message: { role: 'assistant', ...message }, done: false }, { message: { content: '' }, done: true, done_reason: 'stop' });

/** Serves one body per request, in order, and returns what the turn reported. */
async function turn(protocol: Protocol, bodies: readonly string[], direct = false) {
  let request = 0;
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(bodies[request++]);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const events: Event[] = [];
  const common = { apiKey: 'fixture-key', model: 'example', onEvent: (event: Event) => { events.push(event); } };
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const messages = [{ role: 'user', content: 'Summarize the document' }] as const;
  const executeTool = async () => ({ content: 'found' });
  try {
    if (protocol === 'ollama') await runOllamaToolTurn({ ...common, messages }, { baseUrl, executeTool });
    else if (!direct) {
      await runProviderToolTurn({ ...common, messages, protocol, system: '', adapters: providerTurnAdapters,
        tools: [{ id: 'lookup' }], executeTool }, { baseUrl });
    } else if (protocol === 'anthropic') await providerTurnAdapters.anthropic({ ...common, messages, maxTokens: 512 }, { baseUrl, executeTool });
    else await providerTurnAdapters[protocol]!({ ...common, messages }, { baseUrl, executeTool });
  } finally {
    server.close();
    server.closeAllConnections();
  }
  return { errors: events.filter(event => event.type === 'error'), ends: events.filter(event => event.type === 'end') };
}

const empty = [['openai', openAi({ content: '' })], ['openai', openAi({ content: ' \n' })], ['openai-responses', responses()],
  ['anthropic', anthropic()], ['ollama', ollama({ content: '' })]] as const;
const reasoned = [
  ['openai', openAi({ reasoning_content: 'Considering' })], ['openai', openAi({ reasoning: 'Considering' })],
  ['openai-responses', responses({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'Considering' }] })],
  ['anthropic', anthropic({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Considering' } })],
  ['anthropic', anthropic({ type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking', data: 'x' } })],
  ['ollama', ollama({ content: '', thinking: 'Considering' })],
] as const;
const toolCall = {
  openai: sse({ choices: [{ finish_reason: 'tool_calls', delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'lookup', arguments: '{}' } }] } }] }),
  ollama: ndjson({ message: { tool_calls: [{ function: { name: 'lookup', arguments: {} } }] }, done: true }),
};

describe.each([['through the shared turn', false], ['straight from the adapter', true]])('an empty reply that stops normally, %s', (_name, direct) => {
  it.each(empty)('is an error from %s %#', async (protocol, body) => {
    const { errors, ends } = await turn(protocol, [body], direct);
    expect(errors).toEqual([{ type: 'error', message: expect.stringContaining('The model returned nothing') }]);
    expect(ends).toEqual([{ type: 'end', reason: 'error' }]);
  });

  it.each(reasoned)('is not empty when %s returned reasoning %#', async (protocol, body) => {
    expect(await turn(protocol, [body], direct)).toEqual({ errors: [], ends: [{ type: 'end', reason: 'stop' }] });
  });

  it.each(['openai', 'ollama'] as const)('is not empty after %s called a tool', async protocol => {
    const last = protocol === 'openai' ? openAi({ content: '' }) : ollama({ content: '' });
    expect(await turn(protocol, [toolCall[protocol], last], direct)).toEqual({ errors: [], ends: [{ type: 'end', reason: 'stop' }] });
  });
});

it('reads a reasoning item without any text as nothing returned', async () => {
  const { ends } = await turn('openai-responses', [responses({ type: 'reasoning', summary: [] })]);
  expect(ends).toEqual([{ type: 'end', reason: 'error' }]);
});
