import { describe, expect, it } from 'vitest';
import { runAnthropicToolTurn } from '../anthropic-messages.js';
import { runGoogleToolTurn } from '../google-messages.js';
import { runOpenAiToolTurn } from '../openai-chat.js';

const dnsLookup = async () => [{ address: '8.8.8.8', family: 4 }];
const DROPPED = 'socket hang up';
const encoder = new TextEncoder();

/** A fetch whose body yields the frames and then, when `drop` is set, fails like a lost connection. */
function replying(frames: readonly unknown[], { drop = false }: { drop?: boolean } = {}) {
  return async () => ({ ok: true, status: 200, text: async () => '', body: {
    async *[Symbol.asyncIterator]() {
      for (const frame of frames) yield encoder.encode(`data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`);
      if (drop) throw new Error(DROPPED);
    },
  } });
}

type Seen = { type: string; reason?: string; message?: string };
type Run = (onEvent: (event: Seen) => void, fetchImpl: ReturnType<typeof replying>, signal?: AbortSignal) => Promise<unknown>;

const anthropic: Run = (onEvent, fetchImpl, signal) => runAnthropicToolTurn(
  { apiKey: 'test-key', model: 'chosen-model', maxTokens: 30, messages: [{ role: 'user', content: 'hi' }], onEvent },
  { dnsLookup, fetchImpl, ...(signal ? { signal } : {}) },
);
const google: Run = (onEvent, fetchImpl, signal) => runGoogleToolTurn(
  { apiKey: 'test-key', model: 'chosen-model', contents: [{ role: 'user', parts: [{ text: 'hi' }] }], onEvent },
  { dnsLookup, fetchImpl, ...(signal ? { signal } : {}) },
);
const openAi: Run = (onEvent, fetchImpl, signal) => runOpenAiToolTurn(
  { apiKey: 'test-key', model: 'chosen-model', messages: [{ role: 'user', content: 'hi' }], onEvent },
  { dnsLookup, fetchImpl, ...(signal ? { signal } : {}) },
);

const anthropicUsage = { type: 'message_start', message: { usage: { input_tokens: 7 } } };
const googleUsage = { usageMetadata: { promptTokenCount: 7 } };
const openAiUsage = { choices: [], usage: { prompt_tokens: 7 } };
const openAiText = { choices: [{ delta: { content: 'partial' }, finish_reason: null }] };

async function eventsOf(run: Run, fetchImpl: ReturnType<typeof replying>): Promise<Seen[]> {
  const events: Seen[] = [];
  await run((event) => events.push(event), fetchImpl);
  return events;
}

describe('a reply stream that is cut short', () => {
  it.each([
    ['Anthropic', anthropic, anthropicUsage],
    ['Google', google, googleUsage],
    ['OpenAI', openAi, openAiUsage],
  ])('ends a dropped %s reply with its usage, one error and one end', async (label, run, usage) => {
    const events = await eventsOf(run, replying([usage], { drop: true }));

    expect(events.filter((event) => event.type === 'usage')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'error')).toEqual([{ type: 'error', message: `${label} stream interrupted: ${DROPPED}` }]);
    expect(events.filter((event) => event.type === 'end')).toEqual([{ type: 'end', reason: 'error' }]);
  });

  it.each([
    ['Anthropic', anthropic, anthropicUsage],
    ['Google', google, googleUsage],
    ['OpenAI', openAi, openAiUsage],
  ])('leaves an aborted %s request as an abort', async (_label, run, usage) => {
    const controller = new AbortController();
    const fetchImpl = replying([usage], { drop: true });
    const events: Seen[] = [];

    await expect(run((event) => {
      events.push(event);
      if (event.type === 'status') controller.abort();
    }, fetchImpl, controller.signal)).rejects.toThrow(DROPPED);
    expect(events.filter((event) => event.type === 'end')).toEqual([]);
  });

  it('treats an OpenAI stream with no finish reason and no [DONE] as interrupted', async () => {
    const events = await eventsOf(openAi, replying([openAiText]));

    expect(events.filter((event) => event.type === 'end')).toEqual([{ type: 'end', reason: 'error' }]);
  });

  it('keeps an OpenAI stream that sends [DONE] without a finish reason complete', async () => {
    const events = await eventsOf(openAi, replying([openAiText, '[DONE]']));

    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(events.filter((event) => event.type === 'end')).toEqual([{ type: 'end', reason: 'stop' }]);
  });
});
