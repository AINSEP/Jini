import { describe, expect, it } from 'vitest';
import { runAnthropicToolTurn } from '../anthropic-messages.js';
import { runAzureToolTurn } from '../azure-chat.js';
import { runGoogleToolTurn } from '../google-messages.js';
import { runOllamaToolTurn } from '../ollama-chat.js';
import { runOpenAiToolTurn } from '../openai-chat.js';
import type { PinnedFetch } from '../connection-guard.js';

type Event = { readonly type: string };
type Provider = 'anthropic' | 'azure' | 'google' | 'ollama' | 'openai';
const providers: Provider[] = ['anthropic', 'azure', 'google', 'ollama', 'openai'];
const hostileTypes = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'];

function sse({ frames }: { frames: readonly Record<string, unknown>[] }): string {
  return frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('');
}

function toolResponse({ provider }: { provider: Provider }): string {
  if (provider === 'anthropic') return sse({ frames: [
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call-1', name: 'lookup', input: {} } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
    { type: 'message_stop' },
  ] });
  if (provider === 'google') return sse({ frames: [{ candidates: [{
    content: { role: 'model', parts: [{ functionCall: { id: 'call-1', name: 'lookup', args: {} } }] }, finishReason: 'STOP',
  }] }] });
  if (provider === 'ollama') return JSON.stringify({ message: {
    role: 'assistant', content: '', tool_calls: [{ id: 'call-1', function: { name: 'lookup', arguments: {} } }],
  }, done: true, done_reason: 'stop' }) + '\n';
  return sse({ frames: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-1',
    type: 'function', function: { name: 'lookup', arguments: '{}' },
  }] }, finish_reason: 'tool_calls' }] }] });
}

function transport({ wire }: { wire: string }) {
  const requests: string[] = [];
  const fetchImpl: PinnedFetch = async ({ init }) => {
    requests.push(init.body);
    return { ok: true, status: 200, text: async () => '', body: {
      async *[Symbol.asyncIterator]() {
        // Byte-at-a-time delivery also exercises the real SSE/NDJSON decoder boundary.
        for (const byte of new TextEncoder().encode(wire)) yield Uint8Array.of(byte);
      },
    } };
  };
  return { fetchImpl, requests };
}

async function runProvider({ provider, fetchImpl, onEvent, executeTool }: {
  provider: Provider; fetchImpl: PinnedFetch; onEvent: (event: Event) => void;
  executeTool?: () => Promise<{ content: string }>;
}) {
  const common = { apiKey: 'fixture-key', model: 'fixture-model', onEvent };
  const optional = { fetchImpl, dnsLookup: async () => [{ address: '8.8.8.8', family: 4 as const }],
    maxToolTurns: 0, ...(executeTool ? { executeTool } : {}) };
  if (provider === 'anthropic') return runAnthropicToolTurn({ ...common, maxTokens: 256, messages: [] }, optional);
  if (provider === 'azure') return runAzureToolTurn({ ...common, baseUrl: 'https://fixture.openai.azure.com', messages: [] }, optional);
  if (provider === 'google') return runGoogleToolTurn({ ...common, contents: [] }, optional);
  if (provider === 'ollama') return runOllamaToolTurn({ ...common, messages: [] }, optional);
  return runOpenAiToolTurn({ ...common, messages: [] }, optional);
}

describe('JB04 provider loop precedence', () => {
  it.each(providers)('%s: missing executor stops normally even with a zero tool-turn budget', async provider => {
    const events: Event[] = [];
    const { fetchImpl, requests } = transport({ wire: toolResponse({ provider }) });
    const result = await runProvider({ provider, fetchImpl, onEvent: event => events.push(event) });
    expect(events.filter(event => event.type === 'tool_use')).toHaveLength(1);
    expect(events.filter(event => event.type === 'end')).toEqual([{ type: 'end', reason: 'stop' }]);
    expect(events.filter(event => event.type === 'error')).toEqual([]);
    expect(result.toolTurns).toBe(0);
    expect(requests).toHaveLength(1);
  });

  it.each(providers)('%s: a zero budget still blocks an available executor', async provider => {
    let executed = 0;
    const events: Event[] = [];
    const { fetchImpl, requests } = transport({ wire: toolResponse({ provider }) });
    const result = await runProvider({ provider, fetchImpl, onEvent: event => events.push(event),
      executeTool: async () => { executed += 1; return { content: 'ok' }; } });
    expect(events.filter(event => event.type === 'tool_use')).toHaveLength(1);
    expect(events.filter(event => event.type === 'end')).toEqual([{ type: 'end', reason: 'max_tool_turns' }]);
    expect(result.toolTurns).toBe(0);
    expect(executed).toBe(0);
    expect(requests).toHaveLength(1);
  });
});

describe('JB04 provider errors and frame dispatch', () => {
  it('keeps Google empty-response errors when no executor is configured', async () => {
    const events: Event[] = [];
    const { fetchImpl, requests } = transport({ wire: sse({ frames: [{ candidates: [{
      content: { role: 'model', parts: [] }, finishReason: 'MAX_TOKENS',
    }] }] }) });
    await runProvider({ provider: 'google', fetchImpl, onEvent: event => events.push(event) });
    expect(events.filter(event => event.type === 'error')).toEqual([{
      type: 'error', message: 'Google returned no text or tool calls (MAX_TOKENS)',
    }]);
    expect(events.filter(event => event.type === 'end')).toEqual([{ type: 'end', reason: 'error' }]);
    expect(requests).toHaveLength(1);
  });

  it.each(hostileTypes)('Anthropic ignores inherited frame type %s and reads the next frame', async type => {
    const events: Event[] = [];
    const wire = sse({ frames: [{ type },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'kept' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' },
    ] });
    const { fetchImpl } = transport({ wire });
    await runProvider({ provider: 'anthropic', fetchImpl, onEvent: event => events.push(event) });
    expect(events.filter(event => event.type === 'text_delta')).toEqual([{ type: 'text_delta', delta: 'kept' }]);
    expect(events.filter(event => event.type === 'error')).toEqual([]);
    expect(events.filter(event => event.type === 'end')).toEqual([{ type: 'end', reason: 'stop' }]);
  });
});
