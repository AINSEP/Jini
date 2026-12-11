import { describe, expect, it } from 'vitest';
import { contextContinueLevel, latestInputTokens, toolTurnCapMessageId } from '../continue-notices.js';
import type { ChatMessage } from '../messages.js';

const usage = (inputTokens: number) => ({ kind: 'usage' as const, inputTokens });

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

  it('counts separately reported cached reads and writes toward the next long-chat notice', () => {
    const messages: ChatMessage[] = [{ id: 'a', role: 'assistant', content: '', events: [
      { kind: 'usage', inputTokens: 150_000, cacheReadTokens: 75_000, cacheWriteTokens: 25_000, outputTokens: 9_000 },
      { kind: 'usage', costUsd: 0.1 },
    ] }];
    const inputTokens = latestInputTokens({ messages });
    expect(inputTokens).toBe(250_000);
    expect(contextContinueLevel({ inputTokens })).toBe(2);
  });

  it('counts an inclusive input total once when the runtime also reports its cached reads', () => {
    const messages: ChatMessage[] = [{ id: 'a', role: 'assistant', content: '', events: [
      { kind: 'usage', inputTokens: 190_000, cacheReadTokens: 160_000, inputIncludesCacheRead: true },
    ] }];
    const inputTokens = latestInputTokens({ messages });
    expect(inputTokens).toBe(190_000);
    expect(contextContinueLevel({ inputTokens })).toBe(0);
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
  it('ignores a run still in progress, an uncapped run and a non-assistant tail', () => {
    expect(toolTurnCapMessageId({ messages: [capped('running')] })).toBeNull();
    expect(toolTurnCapMessageId({ messages: [{ id: 'n', role: 'assistant', content: '', runStatus: 'succeeded' }] })).toBeNull();
    expect(toolTurnCapMessageId({ messages: [capped('succeeded'), { id: 'u', role: 'user', content: 'go' }] })).toBeNull();
  });
});
