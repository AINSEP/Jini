import { describe, expect, it } from 'vitest';
import { contextContinueLevel, latestInputTokens, toolTurnCapMessageId } from '../continue-notices.js';
import { parseUsageEvent } from '../run-events/entry.js';
import { turnUsage } from '../turn-usage.js';
import type { ChatMessage } from '../messages.js';

const usage = (inputTokens: number) => ({ kind: 'usage' as const, inputTokens, inputSumsModelCalls: false });

describe('contextContinueLevel', () => {
  it.each([
    [0, 0], [199_999, 0], [200_000, 1], [249_999, 1], [250_000, 2], [299_999, 2], [300_000, 3], [500_000, 7],
  ])('%d input tokens is level %d', (inputTokens, level) => {
    expect(contextContinueLevel({ inputTokens })).toBe(level);
  });
  it('treats a non-finite count as no notice', () => {
    expect(contextContinueLevel({ inputTokens: Number.NaN })).toBe(0);
  });
});

describe('latestInputTokens', () => {
  it('reads the newest usage event, and 0 when none was reported', () => {
    const messages: ChatMessage[] = [
      { id: 'a', role: 'assistant', content: '', events: [usage(100), usage(210_000)] },
      { id: 'b', role: 'assistant', content: '', events: [{ kind: 'text', text: 'x' }, usage(250_000)] },
    ];
    expect(latestInputTokens({ messages })).toBe(250_000);
    expect(latestInputTokens({ messages: [{ id: 'c', role: 'user', content: 'hi' }] })).toBe(0);
  });
});

describe('toolTurnCapMessageId', () => {
  const capped = (runStatus: NonNullable<ChatMessage['runStatus']>): ChatMessage => ({
    id: 'm', role: 'assistant', content: 'partial', runStatus,
    events: [{ kind: 'status', label: 'Step limit', code: 'max_tool_turns' }],
  });
  it('names the last assistant turn that ended at the tool-turn cap', () => {
    expect(toolTurnCapMessageId({ messages: [capped('succeeded')] })).toBe('m');
  });
  it('ignores a canceled turn even when it carries the tool-turn cap', () => {
    expect(toolTurnCapMessageId({ messages: [capped('canceled')] })).toBeNull();
  });
  it('ignores a run still in progress, an uncapped run and a non-assistant tail', () => {
    expect(toolTurnCapMessageId({ messages: [capped('running')] })).toBeNull();
    expect(toolTurnCapMessageId({ messages: [{ id: 'n', role: 'assistant', content: '', runStatus: 'succeeded' }] })).toBeNull();
    expect(toolTurnCapMessageId({ messages: [capped('succeeded'), { id: 'u', role: 'user', content: 'go' }] })).toBeNull();
  });
});

it('reads the context size from the last model call of a reply, not the sum of its calls', () => {
  const event = parseUsageEvent({ payload: { type: 'usage', usage: { input_tokens: 260_000 }, lastCallInputTokens: 140_000 } });
  expect(latestInputTokens({ messages: [{ id: 'a', role: 'assistant', content: '', events: [event] }] })).toBe(140_000);
});

it('takes no context size from a count that adds up several model calls', () => {
  const event = parseUsageEvent({ payload: { type: 'usage', usage: { input_tokens: 260_000 }, inputSumsModelCalls: true } });
  expect(latestInputTokens({ messages: [{ id: 'a', role: 'assistant', content: '', events: [event] }] })).toBe(0);
});

it('ignores older unmarked counts even when the newest usage also sums multiple calls', () => {
  const aggregate = parseUsageEvent({ payload: { type: 'usage', usage: { input_tokens: 270_000 }, inputSumsModelCalls: true } });
  const saved: ChatMessage = { id: 'a', role: 'assistant', content: '', events: [
    { kind: 'usage', inputTokens: 260_000 }, aggregate,
  ] };
  expect(latestInputTokens({ messages: [saved] })).toBe(0);
  const singleCall = parseUsageEvent({ payload: { type: 'usage', usage: { input_tokens: 210_000 }, inputSumsModelCalls: false } });
  expect(latestInputTokens({ messages: [{ ...saved, events: [singleCall] }] })).toBe(210_000);
});

it('uses a reported context measurement and keeps it out of billed counts', () => {
  const snapshot = parseUsageEvent({ payload: { type: 'usage', contextUsedTokens: 230_000 } });
  const billed = parseUsageEvent({ payload: { type: 'usage', usage: { input_tokens: 370_000 }, inputSumsModelCalls: true } });
  const malformed = parseUsageEvent({ payload: { type: 'usage', contextUsedTokens: -1 } });
  const events = [snapshot, billed, malformed];
  expect(latestInputTokens({ messages: [{ id: 'a', role: 'assistant', content: '', events }] })).toBe(230_000);
  expect(malformed).not.toHaveProperty('contextUsedTokens');
  expect(turnUsage({ events })).toEqual({ kind: 'usage', inputTokens: 370_000 });
});
