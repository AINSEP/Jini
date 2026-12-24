import { describe, expect, it } from 'vitest';
import { createJsonEventStreamHandler } from '../json-event-stream.js';

/**
 * Startup-trace coverage for the Codex parser wired through
 * `createJsonEventStreamHandler`: marks are deduplicated per handler, carry
 * only `{name, phase}` (never payload data), and leave the emitted event
 * stream unchanged.
 */
type TraceMark = { name: string; phase: string };
type StreamEvent = Record<string, unknown>;

function createTraceSink() {
  const marks: TraceMark[] = [];
  return {
    marks,
    startupTrace: (mark: TraceMark) => { marks.push(mark); },
  };
}

function replay({ kind, lines, startupTrace, terminateLast = true }: {
  kind: string;
  lines: string[];
  startupTrace?: ((mark: TraceMark) => void) | undefined;
  terminateLast?: boolean;
}): StreamEvent[] {
  const events: StreamEvent[] = [];
  const handler = createJsonEventStreamHandler(
    { kind: kind, onEvent: (event) => events.push(event) },
    startupTrace ? { startupTrace: startupTrace } : {},
  );
  lines.forEach((line, index) => {
    const terminated = terminateLast || index < lines.length - 1;
    handler.feed({ chunk: terminated ? `${line}\n` : line });
  });
  handler.flush();
  return events;
}

function replayInto({ kind, lines, startupTrace, onEvent }: {
  kind: string;
  lines: string[];
  startupTrace: (mark: TraceMark) => void;
  onEvent: (event: StreamEvent) => void;
}): void {
  const handler = createJsonEventStreamHandler({ kind: kind, onEvent: onEvent }, { startupTrace: startupTrace });
  for (const line of lines) handler.feed({ chunk: `${line}\n` });
  handler.flush();
}

describe('codex startup trace (createJsonEventStreamHandler)', () => {
  it('marks each startup milestone once, in order, with no payload data and no event changes', () => {
    const sentinels = {
      thread: 'SENTINEL_THREAD_ID',
      commandOne: 'echo SENTINEL_COMMAND_ONE',
      commandTwo: 'echo SENTINEL_COMMAND_TWO',
      textOne: 'SENTINEL_TEXT_ONE\n',
      textTwo: 'SENTINEL_TEXT_TWO',
      tokens: 424242,
    };
    const lines = [
      JSON.stringify({ type: 'thread.started', thread_id: sentinels.thread }),
      JSON.stringify({ type: 'turn.started' }),
      JSON.stringify({ type: 'item.started', item: { id: 'cmd_one', type: 'command_execution', command: sentinels.commandOne } }),
      JSON.stringify({ type: 'item.started', item: { id: 'cmd_two', type: 'command_execution', command: sentinels.commandTwo } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: sentinels.textOne } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: sentinels.textTwo } }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: sentinels.tokens, output_tokens: 7, cached_input_tokens: 3 } }),
      JSON.stringify({ type: 'thread.started', thread_id: sentinels.thread }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 1 } }),
    ];

    const { marks, startupTrace } = createTraceSink();
    const traced = replay({ kind: 'codex', lines: lines, startupTrace: startupTrace, terminateLast: false });
    const untraced = replay({ kind: 'codex', lines: lines, terminateLast: false });

    expect(marks).toStrictEqual([
      { name: 'stream.thread-started', phase: 'point' },
      { name: 'stream.first-tool', phase: 'point' },
      { name: 'stream.first-text', phase: 'point' },
      { name: 'stream.turn-completed', phase: 'point' },
    ]);

    expect(traced.filter((event) => event.type === 'tool_use')).toStrictEqual([
      { type: 'tool_use', id: 'cmd_one', name: 'Bash', input: { command: sentinels.commandOne } },
      { type: 'tool_use', id: 'cmd_two', name: 'Bash', input: { command: sentinels.commandTwo } },
    ]);
    expect(traced.filter((event) => event.type === 'text_delta').map((event) => event.delta))
      .toEqual([sentinels.textOne, sentinels.textTwo]);
    expect(traced.filter((event) => event.type === 'usage')).toStrictEqual([
      { type: 'usage', usage: { input_tokens: sentinels.tokens, output_tokens: 7, cached_read_tokens: 3 }, inputSumsModelCalls: true },
      { type: 'usage', usage: { input_tokens: 1, output_tokens: 1, cached_read_tokens: 1 }, inputSumsModelCalls: true },
    ]);
    expect(traced).toStrictEqual(untraced);

    const tracePayload = JSON.stringify(marks);
    for (const sentinel of Object.values(sentinels)) {
      expect(tracePayload).not.toContain(String(sentinel));
    }
  });

  it('keeps first-text/first-tool state per handler and marks before the matching event', () => {
    const timeline: unknown[] = [];
    const markNames: string[] = [];
    const startupTrace = (mark: TraceMark) => {
      markNames.push(mark.name);
      timeline.push({ mark: mark.name });
    };
    const onEvent = (event: StreamEvent) => { timeline.push(event); };
    const agentMessage = (text: string) => JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: text } });
    const commandStarted = (id: string) => JSON.stringify({ type: 'item.started', item: { id: id, type: 'command_execution', command: id } });

    replayInto({ kind: 'codex', lines: [agentMessage('A-text'), commandStarted('a-cmd')], startupTrace: startupTrace, onEvent: onEvent });
    replayInto({ kind: 'codex', lines: [commandStarted('b-cmd'), agentMessage('B-text')], startupTrace: startupTrace, onEvent: onEvent });
    replayInto({ kind: 'codex', lines: ['{not json', JSON.stringify({ type: 'unknown.frame', marker: 'x' })], startupTrace: startupTrace, onEvent: onEvent });

    expect(markNames).toEqual(['stream.first-text', 'stream.first-tool', 'stream.first-tool', 'stream.first-text']);
    expect(timeline).toStrictEqual([
      { mark: 'stream.first-text' },
      { type: 'text_delta', delta: 'A-text' },
      { mark: 'stream.first-tool' },
      { type: 'tool_use', id: 'a-cmd', name: 'Bash', input: { command: 'a-cmd' } },
      { mark: 'stream.first-tool' },
      { type: 'tool_use', id: 'b-cmd', name: 'Bash', input: { command: 'b-cmd' } },
      { mark: 'stream.first-text' },
      { type: 'text_delta', delta: 'B-text' },
      { type: 'raw', line: '{not json' },
      { type: 'raw', line: '{"type":"unknown.frame","marker":"x"}' },
    ]);
  });

  it('emits no Codex startup marks for a non-Codex kind even when a trace sink is provided', () => {
    const lines = [
      JSON.stringify({ type: 'thread.started', thread_id: 'thread_xyz' }),
      JSON.stringify({ type: 'item.started', item: { id: 'cmd_1', type: 'command_execution', command: 'ls' } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'hello' } }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 2, cached_input_tokens: 3 } }),
    ];
    const { marks, startupTrace } = createTraceSink();

    const events = replay({ kind: 'unknown-vendor', lines: lines, startupTrace: startupTrace });

    expect(marks).toStrictEqual([]);
    expect(events).toStrictEqual(lines.map((line) => ({ type: 'raw', line: line })));
  });
});
