import { describe, expect, it, vi } from 'vitest';
import { createAiTraceRecorder, createRecordingAiTraceSink, createLazyAiTraceSink, noopAiTraceSink, captureText, classifyToolError, normalizeAiUsage, type AiTraceEvent, type AiTraceSink } from '../index.js';
import { SCENARIO_EVENTS, steppingClock } from './scenario.js';

function runScenario(sink: AiTraceSink, capture: 'off' | 'metadata' | 'full' = 'metadata'): void {
  const recorder = createAiTraceRecorder({ sink, runId: 'run-1', agentId: 'claude' }, { provider: 'anthropic', sessionId: 'chat-9', capture, now: steppingClock() });
  recorder.start({ input: 'Write a post titled Hi' });
  for (const event of SCENARIO_EVENTS) recorder.observe(event);
  recorder.finish({ outcome: 'succeeded' });
}

it('retains a provider-reported total across partial usage snapshots without deriving it from input and output', () => {
  const sink = createRecordingAiTraceSink();
  const recorder = createAiTraceRecorder({ sink, runId: 'run', agentId: 'agent' });
  recorder.observe({ type: 'status', label: 'requesting' });
  recorder.observe({ type: 'usage', usage: { input_tokens: 10, totalTokenCount: 22 } });
  recorder.observe({ type: 'usage', usage: { output_tokens: 5 } });
  recorder.finish({ outcome: 'succeeded' });
  expect(sink.events.find(event => event.kind === 'model_turn')).toMatchObject({
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 22 },
    costUsd: null,
  });
});

it('records the awake process model without changing its host session identity', () => {
  const sink = createRecordingAiTraceSink();
  const recorder = createAiTraceRecorder({ sink, runId: 'run', agentId: 'agent' }, { sessionId: 'conversation' });
  recorder.start({});
  recorder.observe({ type: 'live_chat_status', state: 'awake', model: 'effective-model' });
  recorder.observe({ type: 'text_delta', delta: 'Hi' });
  recorder.finish({ outcome: 'succeeded' });
  expect(sink.events.find(event => event.kind === 'run_started')).toMatchObject({ sessionId: 'conversation' });
  expect(sink.events.find(event => event.kind === 'model_turn')).toMatchObject({ model: 'effective-model' });
});

describe('swap proof: noop and recording sinks see the same trace (the Langfuse mapping test lives with its provider plugin)', () => {
  it('records run → turn → 2 tool calls (one input_validation failure) → outcome', () => {
    const sink = createRecordingAiTraceSink();
    runScenario(sink);
    expect(sink.events.map((e) => e.kind)).toEqual(['run_started', 'tool_call', 'tool_call', 'model_turn', 'run_finished']);
    const [started, failedTool, okTool, turn, finished] = sink.events as [AiTraceEvent & { kind: 'run_started' }, AiTraceEvent & { kind: 'tool_call' }, AiTraceEvent & { kind: 'tool_call' }, AiTraceEvent & { kind: 'model_turn' }, AiTraceEvent & { kind: 'run_finished' }];
    expect(started).toMatchObject({ traceId: 'run-1', agentId: 'claude', provider: 'anthropic', sessionId: 'chat-9', input: { chars: 22 } });
    expect(failedTool).toMatchObject({ toolCallId: 'run-1:turn:0:tool:t1', name: 'content_post_create', isError: true, errorClass: 'input_validation', turnId: turn.turnId });
    expect(okTool).toMatchObject({ toolCallId: 'run-1:turn:0:tool:t2', isError: false, errorClass: null });
    expect(okTool.endedAt! - okTool.startedAt).toBeGreaterThan(0);
    expect(turn).toMatchObject({ model: 'claude-sonnet-4-5', costUsd: 0.0123, costSource: 'provider', stopReason: 'end_turn', usage: { inputTokens: 1800, outputTokens: 75, cacheReadTokens: 500, cacheWriteTokens: null, reasoningTokens: null }, output: { chars: 23 } });
    expect(finished).toMatchObject({ outcome: 'succeeded', error: null, totals: { turns: 1, toolCalls: 2, toolErrors: 1, inputTokens: 1800, outputTokens: 75, costUsd: 0.0123 } });
  });

  it('noop sink accepts the whole scenario', () => {
    expect(() => runScenario(noopAiTraceSink)).not.toThrow();
  });
});

describe('capture modes and redaction', () => {
  const secretPrompt = 'email ana@example.com api_key=notarealkey123';
  function capturedInput(capture: 'off' | 'metadata' | 'full') {
    const sink = createRecordingAiTraceSink();
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' }, { capture });
    recorder.start({ input: secretPrompt });
    return (sink.events[0] as AiTraceEvent & { kind: 'run_started' }).input;
  }

  it('off sends nothing, metadata sends only the length, full sends redacted text', () => {
    expect(capturedInput('off')).toBeNull();
    expect(capturedInput('metadata')).toEqual({ chars: secretPrompt.length, bytes: secretPrompt.length });
    const full = capturedInput('full')!;
    expect(full.text).not.toContain('ana@example.com');
    expect(full.text).not.toContain('notarealkey123');
    expect(full.text).toContain('[REDACTED:');
    expect(Object.values(full.redactions!).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(2);
  });

  it('defaults to metadata so prompts never leave the process unless a host opts in', () => {
    expect(captureText({ text: 'hello' })).toEqual({ chars: 5, bytes: 5 });
  });

  it('masks host-known exact secrets and truncates long text', () => {
    const captured = captureText({ text: `token=${'z'.repeat(4)} plain hunter2xyz ${'a'.repeat(50)}` }, { mode: 'full', exactSecrets: ['hunter2xyz'], maxChars: 30 })!;
    expect(captured.text).not.toContain('hunter2xyz');
    expect(captured.truncated).toBe(true);
    expect(captured.text!.length).toBe(30);
  });

  it('applies the capture mode to tool inputs and outputs too', () => {
    const sink = createRecordingAiTraceSink();
    runScenario(sink, 'off');
    const tool = sink.events.find((e) => e.kind === 'tool_call') as AiTraceEvent & { kind: 'tool_call' };
    expect(tool.input).toBeNull();
    expect(tool.output).toBeNull();
  });
});

describe('failure handling', () => {
  it('distinguishes a bad delegated envelope containing valid command input from rejected command arguments', () => {
    const sink = createRecordingAiTraceSink();
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' }, { capture: 'full' });
    recorder.observe({ type: 'tool_use', id: 'outer', name: 'mcp__jini__execute_delegated_tool', input: { input: { page: 'memory' } } });
    recorder.observe({ type: 'tool_result', toolUseId: 'outer', isError: true,
      content: 'supply a toolId\n[jini:invalid_envelope]' });
    recorder.observe({ type: 'tool_use', id: 'inner', name: 'navigation.open', input: { page: 2 } });
    recorder.observe({ type: 'tool_result', toolUseId: 'inner', isError: true, failureStage: 'invalid_command_arguments', content: 'change page' });
    recorder.observe({ type: 'tool_use', id: 'ok', name: 'navigation.open', input: { page: 'memory' } });
    recorder.observe({ type: 'tool_result', toolUseId: 'ok', content: 'opened', isError: false });

    expect(sink.events.filter(event => event.kind === 'tool_call')).toMatchObject([
      { name: 'mcp__jini__execute_delegated_tool', input: { text: '{"input":{"page":"memory"}}' }, errorClass: 'input_validation', failureStage: 'invalid_envelope' },
      { name: 'navigation.open', errorClass: 'input_validation', failureStage: 'invalid_command_arguments' },
      { name: 'navigation.open', errorClass: null, isError: false },
    ]);
    expect(sink.events.filter(event => event.kind === 'tool_call')[2]).not.toHaveProperty('failureStage');
  });

  it('accepts the exact gateway echo marker without guessing a stage for ordinary errors or other tools', () => {
    const sink = createRecordingAiTraceSink();
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' });
    const calls = [
      ['execute_readonly_delegated_tool', '[jini:invalid_command_arguments] {"message":"change page"}'],
      ['execute_delegated_tool', '[tool error] [jini:invalid_command_arguments] {"message":"change page"}'],
      ['execute_delegated_tool', 'Invalid arguments, possible [jini:invalid_command_arguments]'],
      ['some_tool', '[jini:invalid_command_arguments] invalid arguments'],
    ] as const;
    for (const [i, [name, content]] of calls.entries()) {
      const id = String(i);
      recorder.observe({ type: 'tool_use', id, name, input: {} });
      recorder.observe({ type: 'tool_result', toolUseId: id, content, isError: true });
    }

    const tools = sink.events.filter(event => event.kind === 'tool_call');
    expect(tools.map(event => [event.errorClass, event.failureStage])).toEqual([
      ['input_validation', 'invalid_command_arguments'], ['input_validation', 'invalid_command_arguments'],
      ['input_validation', undefined], ['input_validation', undefined],
    ]);
  });

  it('a throwing backend never breaks the run and is reported to the host', () => {
    const onSinkError = vi.fn();
    const recorder = createAiTraceRecorder({ sink: { record: () => { throw new Error('backend down'); } }, runId: 'r', agentId: 'a' }, { onSinkError });
    expect(() => { recorder.start({}); recorder.observe({ type: 'text_delta', delta: 'x' }); recorder.finish({ outcome: 'succeeded' }); }).not.toThrow();
    expect(onSinkError).toHaveBeenCalledTimes(3);
  });

  it('a failed run carries the last stream error and unresolved tools are flagged, not dropped', () => {
    const sink = createRecordingAiTraceSink();
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' }, { now: steppingClock() });
    recorder.observe({ type: 'tool_use', id: 'slow', name: 'bash', input: { command: 'sleep 999' } });
    recorder.observe({ type: 'error', message: 'stream disconnected' });
    recorder.finish({ outcome: 'failed' });
    expect(sink.events.map((e) => e.kind)).toEqual(['run_started', 'model_turn', 'tool_call', 'run_finished']);
    expect(sink.events[1]).toMatchObject({ error: 'model_error', errorContent: { chars: 19 } });
    expect(sink.events[2]).toMatchObject({ toolCallId: 'r:turn:0:tool:slow', endedAt: null, isError: false, abandoned: true });
    expect(sink.events[3]).toMatchObject({ outcome: 'failed', error: { message: 'run_error', code: null, content: { chars: 19 } } });
  });

  it('ignores events after finish and duplicate tool_use ids', () => {
    const sink = createRecordingAiTraceSink();
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' });
    recorder.observe({ type: 'tool_use', id: 't', name: 'x', input: {} });
    recorder.observe({ type: 'tool_use', id: 't', name: 'x', input: {} });
    recorder.observe({ type: 'tool_result', toolUseId: 't', content: 'ok', isError: false });
    recorder.finish({ outcome: 'succeeded' });
    recorder.observe({ type: 'text_delta', delta: 'late' });
    expect(sink.events.filter((e) => e.kind === 'tool_call')).toHaveLength(1);
    expect(sink.events.at(-1)!.kind).toBe('run_finished');
  });

  it('estimated cost is labelled estimated and only used when the provider reported none', () => {
    const sink = createRecordingAiTraceSink();
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' }, { model: 'm', priceUsage: ({ usage }) => (usage.inputTokens ?? 0) * 1e-6 });
    recorder.observe({ type: 'usage', usage: { prompt_tokens: 1000, completion_tokens: 5 } });
    recorder.observe({ type: 'usage', usage: { input_tokens: 1 }, costUsd: 0.5 });
    recorder.finish({ outcome: 'succeeded' });
    const turns = sink.events.filter((e) => e.kind === 'model_turn');
    expect(turns.map((t) => [t.costUsd, t.costSource])).toEqual([[0.001, 'estimated'], [0.5, 'provider']]);
  });
});

describe('classifyToolError', () => {
  it.each([
    ["Unknown input 'body'", 'input_validation'],
    ['[tool error] Unknown input \'body\'', 'input_validation'],
    ['InputValidationError: title is required', 'input_validation'],
    ['permission denied', 'denied'],
    ['Tool call was rejected by user', 'denied'],
    ['command timed out after 120s', 'timeout'],
    ['ENOENT: no such file', 'execution'],
    ['', 'execution'],
  ])('%s → %s', (content, expected) => {
    expect(classifyToolError({ content })).toBe(expected);
  });
});

describe('normalizeAiUsage', () => {
  it.each([
    ['anthropic', { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 }, { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, reasoningTokens: null }],
    ['openai', { prompt_tokens: 1, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 3 }, completion_tokens_details: { reasoning_tokens: 5 } }, { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: null, reasoningTokens: 5 }],
    ['google', { promptTokenCount: 1, candidatesTokenCount: 2, cachedContentTokenCount: 3, thoughtsTokenCount: 5 }, { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: null, reasoningTokens: 5 }],
    ['acp / codex', { input_tokens: 1, output_tokens: 2, cached_read_tokens: 3, thought_tokens: 5 }, { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: null, reasoningTokens: 5 }],
    ['neutral usage', { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, reasoningTokens: 5 }, { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, reasoningTokens: 5 }],
  ])('%s', (_name, usage, expected) => {
    expect(normalizeAiUsage({ usage })).toEqual(expected);
  });

  it('returns null for absent or counter-less usage', () => {
    expect(normalizeAiUsage({ usage: null })).toBeNull();
    expect(normalizeAiUsage({ usage: { sessionDurationMs: 900 } })).toBeNull();
  });
});

describe('createLazyAiTraceSink', () => {
  it('queues while the backend loads, then replays in order', async () => {
    const recording = createRecordingAiTraceSink();
    let resolve!: (sink: AiTraceSink) => void;
    const lazy = createLazyAiTraceSink({ load: () => new Promise((r) => { resolve = r; }) });
    runScenario(lazy);
    expect(recording.events).toHaveLength(0);
    resolve(recording);
    await lazy.ready;
    expect(recording.events.map((e) => e.kind)).toEqual(['run_started', 'tool_call', 'tool_call', 'model_turn', 'run_finished']);
  });

  it('bounds the queue and degrades to noop when the SDK fails to load', async () => {
    const onLoadError = vi.fn();
    let reject!: (error: unknown) => void;
    const lazy = createLazyAiTraceSink({ load: () => new Promise((_r, j) => { reject = j; }) }, { maxQueued: 2, onLoadError });
    runScenario(lazy);
    expect(lazy.dropped()).toBe(3);
    reject(new Error("Cannot find package 'langfuse'"));
    await lazy.ready;
    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(() => runScenario(lazy)).not.toThrow();
  });
});

it('keeps missing cost null and labels reported provider cost', () => {
  const sink = createRecordingAiTraceSink();
  const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' }, { model: 'm' });
  recorder.observe({ type: 'usage', usage: { prompt_tokens: 1000, completion_tokens: 5 } });
  recorder.observe({ type: 'usage', usage: { input_tokens: 1 }, costUsd: 0.5 });
  recorder.finish({ outcome: 'succeeded' });
  const turns = sink.events.filter((e) => e.kind === 'model_turn');
  expect(turns.map((t) => [t.costUsd, t.costSource])).toEqual([[null, null], [0.5, 'provider']]);
});

it('keeps OpenCode model requests and linked tool executions distinct in the trace', () => {
  const sink = createRecordingAiTraceSink();
  const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'opencode' }, { now: steppingClock() });
  recorder.start({});
  recorder.observe({ type: 'status', label: 'starting_model', model: 'provider/requested' });
  recorder.observe({ type: 'tool_use', id: 'bridge-1', name: 'write', toolOrigin: 'bridge' });
  recorder.observe({ type: 'tool_result', toolUseId: 'bridge-1', content: 'saved' });
  recorder.observe({ type: 'tool_use', id: 'wrapper-1', name: 'write', delegatedToolUseId: 'bridge-1' });
  recorder.observe({ type: 'tool_result', toolUseId: 'wrapper-1', content: 'saved' });
  recorder.finish({ outcome: 'succeeded' });
  expect(sink.events.filter(event => event.kind === 'tool_call')).toMatchObject([
    { toolCallId: 'r:turn:0:tool:bridge-1', bridgeToolUseId: 'bridge-1' },
    { toolCallId: 'r:turn:0:tool:wrapper-1', delegatedToolUseId: 'bridge-1' },
  ]);
  expect(sink.events.filter(event => event.kind === 'model_turn')).toMatchObject([{ model: null }]);
});

describe('a tool call run through a CLI bridge', () => {
  it('attributes a delayed echo only to the generation that ran the bridge', () => {
    const sink = createRecordingAiTraceSink();
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' });
    recorder.observe({ type: 'tool_use', id: 'bridge', name: 'read', toolOrigin: 'bridge' });
    recorder.observe({ type: 'tool_result', toolUseId: 'bridge' });
    recorder.observe({ type: 'usage', usage: { input_tokens: 3 } });
    recorder.observe({ type: 'tool_use', id: 'wrapper', name: 'read' });
    recorder.observe({ type: 'tool_result', toolUseId: 'wrapper', delegatedToolUseId: 'bridge' });
    recorder.finish({ outcome: 'succeeded' });
    expect(sink.events.filter(event => event.kind === 'model_turn').map(turn => turn.toolCallCount)).toEqual([1, 0]);
    expect(sink.events.filter(event => event.kind === 'tool_call')).toHaveLength(2);
    expect(sink.events.at(-1)).toMatchObject({ totals: { toolCalls: 1 } });
  });

  it('counts a linked failure once when the wrapper finishes before the bridge', () => {
    const sink = createRecordingAiTraceSink();
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' });
    recorder.observe({ type: 'tool_use', id: 'wrapper', name: 'read' });
    recorder.observe({ type: 'tool_result', toolUseId: 'wrapper', delegatedToolUseId: 'bridge', isError: true });
    recorder.observe({ type: 'tool_use', id: 'bridge', name: 'read', toolOrigin: 'bridge' });
    recorder.observe({ type: 'tool_result', toolUseId: 'bridge', isError: true });
    recorder.finish({ outcome: 'succeeded' });

    expect(sink.events.filter(event => event.kind === 'tool_call')).toHaveLength(2);
    expect(sink.events.find(event => event.kind === 'model_turn')).toMatchObject({ toolCallCount: 1 });
    expect(sink.events.at(-1)).toMatchObject({ totals: { toolCalls: 1, toolErrors: 1 } });
  });

  it('keeps both rows but counts the call once when only the CLI result names the bridge call', () => {
    const sink = createRecordingAiTraceSink();
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'claude' });
    recorder.start({});
    recorder.observe({ type: 'tool_use', id: 'cli-1', name: 'execute_delegated_tool', input: {} });
    recorder.observe({ type: 'tool_use', id: 'bridge-1', name: 'content.read', input: {}, toolOrigin: 'bridge' });
    recorder.observe({ type: 'tool_result', toolUseId: 'bridge-1', content: 'refused', isError: true });
    recorder.observe({ type: 'tool_result', toolUseId: 'cli-1', content: 'refused', isError: true, delegatedToolUseId: 'bridge-1' });
    recorder.finish({ outcome: 'succeeded' });
    expect(sink.events.filter((e) => e.kind === 'tool_call')).toHaveLength(2);
    expect(sink.events.at(-1)).toMatchObject({ totals: { toolCalls: 1, toolErrors: 1 } });
  });
});
