import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createClaudeStreamHandler } from '@jini-ai/agent-runtime';
import { conversationUsage, turnUsage } from '@jini-ai/chat/core';
import { parseUsageEvent } from '@jini-ai/chat/core/run-events';
import { translateAgentRuntimeEvent } from '../event-translation.js';

function translate(rawEvent: unknown) {
  const event = translateAgentRuntimeEvent({ rawEvent });
  if (event.kind !== 'agent' || event.payload.type !== 'usage') throw new Error('Missing usage');
  return parseUsageEvent({ payload: event.payload });
}

// Recorded from a scripted child. Two different attempts reported identical token counts.
const trace = readFileSync(new URL('./fixtures/usage-retry.jsonl', import.meta.url), 'utf8');
function replay(costBasis: 'run' | 'session') {
  const events: ReturnType<typeof translate>[] = [];
  const parser = createClaudeStreamHandler({ onEvent: event => {
    if (event.type === 'usage') events.push(translate(event));
  } }, { costBasis });
  parser.feed({ chunk: trace });
  parser.flush();
  return events;
}

it('counts each attempt once when the final result is repeated', () => {
  expect(turnUsage({ events: replay('run') })).toMatchObject({
    inputTokens: 20, outputTokens: 6, totalTokens: 26, costUsd: 0.75, durationMs: 60,
  });
});

it('subtracts the previous session charge on resume', () => {
  const events = replay('session');
  const usage = conversationUsage({ messages: [
    { id: 'first', role: 'assistant', content: '', events: events.slice(0, 1) },
    { id: 'next', role: 'assistant', content: '', events: events.slice(1) },
  ] });
  expect(usage.get('next')).toMatchObject({ inputTokens: 10, outputTokens: 3, totalTokens: 13, costUsd: 0.25, totalCostUsd: 0.5 });
});

it('keeps session units separate from dollars and leaves absent costs unknown', () => {
  const credit = (amount: number) => translate({ type: 'usage', costSessionId: 's', sessionCost: { currency: 'credits', amount } });
  expect(turnUsage({ events: [credit(2), credit(3), credit(3)] })).toEqual({ kind: 'usage', costs: [{ currency: 'credits', amount: 3 }] });
  expect(turnUsage({ events: [translate({ type: 'usage', usage: { total_tokens: 5 } })] })).toEqual({ kind: 'usage', totalTokens: 5 });
});
