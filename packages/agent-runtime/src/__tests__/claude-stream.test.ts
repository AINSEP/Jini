import { createClaudeStreamHandler } from '../claude-stream-handler.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { delegatedResultMarker } from '@jini-ai/protocol';
import {
  applyInputJsonDelta,
  applyTaskCreate,
  applyTaskUpdate,
  artifactOpenCandidateLength,
  assistantText,
  emitAssistantErrorIfPresent,
  emitCanonicalTaskSnapshot,
  fileWriteContent,
  handleSystemMessage,
  handleUserMessage,
  isFileWriteToolUse,
  isRedundantWrittenArtifact,
  isUnstreamedTextBlock,
  isUnstreamedThinkingBlock,
  normalizeTaskStatus,
  runtimeTaskIdFromCreate,
  stringifyToolResult,
  toolInputPath,
  type RuntimeTask,
  type RuntimeTaskIdCounter,
  type TaskRegistry,
} from '../claude-stream-frames.js';
import {
  type ClaudeStreamEvent,
} from '../claude-stream.js';

function freshTaskRegistry(): TaskRegistry {
  return { tasks: new Map<string, RuntimeTask>(), counter: { next: 1 } };
}

/**
 * Behavioral replay test: feeds a hand-built JSONL trace shaped like a real
 * `claude --output-format stream-json --include-partial-messages` session
 * (message_start → text delta → tool_use block → tool_result → result)
 * through the ported parser and asserts the emitted event sequence. OD's
 * `mocks/recordings/` corpus (the real captured-CLI-output fixtures) is
 * fetched from Cloudflare R2 via `mocks/scripts/fetch-recordings.sh` and was
 * not reachable from this sandbox (no network access to that storage), so
 * this is a synthetic trace built to match the documented wire shapes in
 * `claude-stream.ts`'s own header comment and `mocks/golden/*.events.json`
 * (which WAS available in the source checkout and was used as a shape
 * reference), not a byte-for-byte replay of a captured recording. See the
 * task report for the explicit limitation.
 */
function feedLines(handler: ReturnType<typeof createClaudeStreamHandler>, lines: unknown[]) {
  for (const line of lines) {
    handler.feed({ chunk: `${JSON.stringify(line)}\n` });
  }
  handler.flush();
}

function run(lines: unknown[], options?: Parameters<typeof createClaudeStreamHandler>[1]) {
  const events: Record<string, unknown>[] = [];
  const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) }, options);
  feedLines(handler, lines);
  return events;
}

function taskToolUse(id: string, name: string, input: Record<string, unknown>) {
  return {
    type: 'assistant',
    message: { id: `m_${id}`, content: [{ type: 'tool_use', id, name, input }] },
  };
}

describe('delegated tool-result correlation hints', () => {
  const image = { type: 'image', mimeType: 'image/png', data: 'ORIGINAL_PIXELS' };
  it('preserves CLI identity and all original content until daemon validation', () => {
    const content = [delegatedResultMarker({ toolUseId: 'B' }), image, { type: 'text', text: 'caption' }];
    const events = run([{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'C', content, is_error: true }] } }]);
    // The pixels move to `media` (shown as a picture, saved once by the daemon); the correlation keeps the untouched blocks.
    expect(events).toEqual([{ type: 'tool_result', toolUseId: 'C', content: stringifyToolResult({ content: [content[0], { type: 'text', text: 'caption' }] }), media: [image], isError: true, delegatedToolUseId: 'B', delegatedResultContent: [image, { type: 'text', text: 'caption' }] }]);
    expect(events[0]!.content).not.toContain('ORIGINAL_PIXELS');
  });
  it('recognizes metadata across arbitrary chunk boundaries', () => {
    const events: Record<string, unknown>[] = [];
    const handler = createClaudeStreamHandler({ onEvent: event => events.push(event) });
    const line = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'C', content: [delegatedResultMarker({ toolUseId: 'B' }), image] }] } }) + '\n';
    for (const chunk of line) handler.feed({ chunk });
    handler.flush();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ toolUseId: 'C', delegatedToolUseId: 'B', delegatedResultContent: [image], media: [image] });
    expect(events[0]!.content).not.toContain('ORIGINAL_PIXELS');
  });
  it.each([{ content: [image] }, { content: [{ type: 'text', text: '{"jiniDelegatedResult":{"version":2,"toolUseId":"B"}}' }, image] }])('keeps legacy content without inventing correlation: %j', ({ content }) => {
    const events = run([{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'C', content }] } }]);
    expect(events).toEqual([{ type: 'tool_result', toolUseId: 'C', content: stringifyToolResult({ content: content.filter(block => block !== image) }), media: [image], isError: false }]);
  });
  it("moves Anthropic's base64 image source to media, keeping the bytes and type exactly", () => {
    const pixels = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const content = [{ type: 'text', text: 'Screenshot taken' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: pixels } }];
    const events = run([{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'S', content }] } }]);
    expect(events).toEqual([{ type: 'tool_result', toolUseId: 'S', content: 'Screenshot taken', media: [{ type: 'image', mimeType: 'image/jpeg', data: pixels }], isError: false }]);
  });
  it('leaves an image block it cannot show (a url source, no type) in the text', () => {
    const content = [{ type: 'image', source: { type: 'url', url: 'https://example.test/a.png' } }, { type: 'image', data: 'xyz' }];
    const events = run([{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'U', content }] } }]);
    expect(events).toEqual([{ type: 'tool_result', toolUseId: 'U', content: stringifyToolResult({ content }), isError: false }]);
  });
});

describe('createClaudeStreamHandler', () => {
  it('replays a representative claude-code stream-json trace', () => {
    const events: Record<string, unknown>[] = [];
    const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) });

    feedLines(handler, [
      { type: 'system', subtype: 'init', model: 'claude-sonnet-4-5', session_id: 'sess_abc' },
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_1' } },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Reading the file now.' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'tool_1', name: 'Read' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'input_json_delta', partial_json: '{"file_path":"index.html"}' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 1 } },
      {
        type: 'assistant',
        message: {
          id: 'msg_1',
          content: [{ type: 'tool_use', id: 'tool_1', name: 'Read', input: { file_path: 'index.html' } }],
          stop_reason: 'tool_use',
        },
      },
      {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'tool_1', content: '<html></html>', is_error: false }],
        },
      },
      {
        type: 'result',
        usage: { input_tokens: 120, output_tokens: 40 },
        total_cost_usd: 0.002,
        duration_ms: 850,
        stop_reason: 'end_turn',
      },
    ]);

    const types = events.map((e) => e.type);
    expect(types).toEqual([
      'status',
      'text_delta',
      'tool_input_delta',
      'tool_use',
      'turn_end',
      'tool_result',
      'turn_end',
      'usage',
    ]);

    const status = events[0]!;
    expect(status.label).toBe('initializing');
    expect(status.model).toBe('claude-sonnet-4-5');
    expect(status.sessionId).toBe('sess_abc');

    expect(events[1]).toEqual({ type: 'text_delta', delta: 'Reading the file now.' });

    const toolUse = events[3]!;
    expect(toolUse.name).toBe('Read');
    expect(toolUse.input).toEqual({ file_path: 'index.html' });

    expect(events[4]).toEqual({ type: 'turn_end', stopReason: 'tool_use' });

    expect(events[5]).toEqual({
      type: 'tool_result',
      toolUseId: 'tool_1',
      content: '<html></html>',
      isError: false,
    });

    expect(events[6]).toEqual({ type: 'turn_end', stopReason: 'end_turn' });

    const usage = events[7]!;
    expect(usage.usage).toEqual({ input_tokens: 120, output_tokens: 40 });
    expect(usage.costUsd).toBeNull();
    expect(usage.cumulativeCostUsd).toBe(0.002);
    expect(usage.costSessionId).toBe('sess_abc');
    expect(usage.stopReason).toBe('end_turn');
  });

  it('does not duplicate a tool_use already streamed via input_json_delta when the final assistant wrapper repeats it', () => {
    const events: Record<string, unknown>[] = [];
    const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) });

    feedLines(handler, [
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_2' } },
      },
      {
        type: 'stream_event',
        event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool_2', name: 'Write' } },
      },
      {
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"a.html"}' } },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      // The final assistant wrapper repeats the same tool_use id — must be suppressed.
      {
        type: 'assistant',
        message: {
          id: 'msg_2',
          content: [{ type: 'tool_use', id: 'tool_2', name: 'Write', input: {} }],
          stop_reason: 'tool_use',
        },
      },
    ]);

    const toolUseEvents = events.filter((e) => e.type === 'tool_use');
    expect(toolUseEvents).toHaveLength(1);
    expect(toolUseEvents[0]?.input).toEqual({ path: 'a.html' });
  });

  it('emits turn_end from a partial-stream message_delta when the assistant wrapper has a null stop reason', () => {
    const events = run([
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_partial' } },
      },
      {
        type: 'assistant',
        message: {
          id: 'msg_partial',
          content: [{ type: 'text', text: 'done' }],
          stop_reason: null,
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: 4 },
        },
      },
    ]);

    expect(events.filter((event) => event.type === 'turn_end')).toEqual([
      { type: 'turn_end', stopReason: 'end_turn' },
    ]);
  });

  it('does not end the turn on a message_delta that carries no stop reason', () => {
    // Anthropic sends `message_delta` for running usage totals too, with `stop_reason: null` until
    // the turn actually finishes. Treating any `message_delta` as terminal would truncate the turn
    // mid-stream, and the dedupe guard would then swallow the real end.
    const events = run([
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_no_stop' } } },
      { type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: null }, usage: { output_tokens: 2 } } },
      { type: 'stream_event', event: { type: 'message_delta', delta: { usage: { output_tokens: 4 } } } },
    ]);

    expect(events.filter((event) => event.type === 'turn_end')).toEqual([]);
  });

  it('deduplicates turn_end across an id-less assistant wrapper and a same-reason result frame', () => {
    // The dedup key is `${currentMessageId}\0${stopReason}`, so a frame that never
    // supplied a message id leaves the key null and the guard cannot fire.
    const events = run([
      {
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: 'done' }],
          stop_reason: 'end_turn',
        },
      },
      { type: 'result', stop_reason: 'end_turn' },
    ]);

    expect(events.filter((event) => event.type === 'turn_end')).toEqual([
      { type: 'turn_end', stopReason: 'end_turn' },
    ]);
  });

  it('still emits a turn_end per id-less assistant wrapper when two consecutive turns share a stop reason', () => {
    // The counterpart guard to the test above: widening dedup must not swallow a
    // real second turn boundary. A suppressed `tool_use` turn_end would leave the
    // daemon's stdin-close handler waiting on a turn that never arrives.
    const events = run([
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'toolu_a', name: 'Read', input: { path: 'a' } }],
          stop_reason: 'tool_use',
        },
      },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'toolu_b', name: 'Read', input: { path: 'b' } }],
          stop_reason: 'tool_use',
        },
      },
    ]);

    expect(events.filter((event) => event.type === 'turn_end')).toEqual([
      { type: 'turn_end', stopReason: 'tool_use' },
      { type: 'turn_end', stopReason: 'tool_use' },
    ]);
  });

  it('deduplicates turn_end when both assistant and message_delta carry the same stop reason', () => {
    const events = run([
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_duplicate_end' } },
      },
      {
        type: 'assistant',
        message: {
          id: 'msg_duplicate_end',
          content: [{ type: 'text', text: 'done' }],
          stop_reason: 'end_turn',
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
        },
      },
    ]);

    expect(events.filter((event) => event.type === 'turn_end')).toEqual([
      { type: 'turn_end', stopReason: 'end_turn' },
    ]);
  });

  it('emits a raw event for a malformed JSON line instead of throwing', () => {
    const events: Record<string, unknown>[] = [];
    const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) });
    handler.feed({ chunk: '{not valid json\n' });
    handler.flush();
    expect(events).toEqual([{ type: 'raw', line: '{not valid json' }]);
  });

  describe('flush() / feed() line handling', () => {
    it('flush() emits a raw event for a malformed trailing line with no newline', () => {
      const events: Record<string, unknown>[] = [];
      const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) });
      handler.feed({ chunk: '{still bad' });
      handler.flush();
      expect(events).toEqual([{ type: 'raw', line: '{still bad' }]);
    });

    it('flush() is a no-op when the buffer is empty', () => {
      const events: Record<string, unknown>[] = [];
      const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) });
      handler.flush();
      expect(events).toEqual([]);
    });

    it('flush() parses a well-formed trailing line with no newline', () => {
      const events: Record<string, unknown>[] = [];
      const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) });
      handler.feed({ chunk: JSON.stringify({ type: 'system', subtype: 'status', status: 'working' }) });
      handler.flush();
      expect(events).toEqual([{ type: 'status', label: 'working' }]);
    });

    it('ignores a top-level JSON value that parses but is not a record', () => {
      const events: Record<string, unknown>[] = [];
      const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) });
      handler.feed({ chunk: '42\n' });
      handler.flush();
      expect(events).toEqual([]);
    });

    it('ignores literal blank lines fed directly', () => {
      const events: Record<string, unknown>[] = [];
      const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) });
      handler.feed({ chunk: '\n\n' });
      handler.feed({ chunk: `${JSON.stringify({ type: 'system', subtype: 'status', status: 'busy' })}\n` });
      handler.flush();
      expect(events).toEqual([{ type: 'status', label: 'busy' }]);
    });
  });

  describe('system status/init events', () => {
    it('emits a status event for system/status with the given status label', () => {
      expect(run([{ type: 'system', subtype: 'status', status: 'compacting' }])).toEqual([
        { type: 'status', label: 'compacting' },
      ]);
    });

    it('defaults the status label to "working" when system/status omits it', () => {
      expect(run([{ type: 'system', subtype: 'status' }])).toEqual([{ type: 'status', label: 'working' }]);
    });

    it('defaults model/sessionId to null on system/init when absent', () => {
      expect(run([{ type: 'system', subtype: 'init' }])).toEqual([
        { type: 'status', label: 'initializing', model: null, sessionId: null },
      ]);
    });
  });

  describe('result stop-reason preference', () => {
    it('prefers stop_reason over terminal_reason', () => {
      const events = run([{ type: 'result', stop_reason: 'end_turn', terminal_reason: 'ignored' }]);
      expect(events).toEqual([
        { type: 'turn_end', stopReason: 'end_turn' },
        {
          type: 'usage', inputSumsModelCalls: true,
          usage: null,
          costUsd: null,
          durationMs: null,
          stopReason: 'end_turn',
        },
      ]);
    });

    it('falls back to terminal_reason when stop_reason is absent', () => {
      const events = run([{ type: 'result', terminal_reason: 'timeout' }]);
      expect(events[0]).toEqual({ type: 'turn_end', stopReason: 'timeout' });
      expect(events[1]).toMatchObject({ type: 'usage', stopReason: 'timeout' });
    });

    it('maps an error_max_turns result to the max_tool_turns verdict and end event', () => {
      const events = run([{ type: 'result', subtype: 'error_max_turns' }]);
      expect(events).toEqual([
        { type: 'turn_end', stopReason: 'max_tool_turns' },
        { type: 'usage', inputSumsModelCalls: true, usage: null, costUsd: null, durationMs: null, stopReason: 'max_tool_turns' },
        { type: 'end', reason: 'max_tool_turns' },
      ]);
    });

    it('maps a max_turns stop_reason to the max_tool_turns verdict', () => {
      const events = run([{ type: 'result', stop_reason: 'max_turns' }]);
      expect(events.filter((event) => event.type === 'end')).toEqual([{ type: 'end', reason: 'max_tool_turns' }]);
      expect(events[0]).toEqual({ type: 'turn_end', stopReason: 'max_tool_turns' });
    });

    it('leaves a normal result ending without a turn-limit verdict', () => {
      const events = run([{ type: 'result', stop_reason: 'end_turn' }]);
      expect(events.some((event) => event.type === 'end')).toBe(false);
      expect(events.some((event) => event.stopReason === 'max_tool_turns')).toBe(false);
    });

    it('uses result as the terminal fallback when assistant and partial frames carry no stop reason', () => {
      const events = run([
        {
          type: 'stream_event',
          event: { type: 'message_start', message: { id: 'msg_result_fallback' } },
        },
        {
          type: 'assistant',
          message: {
            id: 'msg_result_fallback',
            content: [{ type: 'text', text: 'JINI_WIRING_OK' }],
            stop_reason: null,
          },
        },
        {
          type: 'result',
          stop_reason: 'end_turn',
          terminal_reason: 'completed',
        },
      ]);

      expect(events.filter((event) => event.type === 'turn_end')).toEqual([
        { type: 'turn_end', stopReason: 'end_turn' },
      ]);
    });

    it('deduplicates result fallback after a terminal partial message_delta', () => {
      const events = run([
        {
          type: 'stream_event',
          event: { type: 'message_start', message: { id: 'msg_result_duplicate' } },
        },
        {
          type: 'stream_event',
          event: {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
          },
        },
        {
          type: 'result',
          stop_reason: 'end_turn',
        },
      ]);

      expect(events.filter((event) => event.type === 'turn_end')).toEqual([
        { type: 'turn_end', stopReason: 'end_turn' },
      ]);
    });

    it('defaults stopReason/usage/cost/duration to null when the result carries none', () => {
      const events = run([{ type: 'result' }]);
      expect(events[0]).toEqual({
        type: 'usage', inputSumsModelCalls: true,
        usage: null,
        costUsd: null,
        durationMs: null,
        stopReason: null,
      });
    });
  });

  describe('assistant message handling', () => {
    it('emits an error event using assistantText when the assistant message reports an error', () => {
      const events = run([
        {
          type: 'assistant',
          message: {
            id: 'm_err',
            content: [{ type: 'text', text: 'Partial answer before failure.' }],
            stop_reason: 'error',
          },
          error: 'boom',
        },
      ]);
      const errorEvent = events.find((e) => e.type === 'error');
      expect(errorEvent).toEqual({ type: 'error', message: 'Partial answer before failure.', messageIsOutput: true, code: 'boom' });
    });

    it('falls back to the raw error code when assistantText produces no text', () => {
      const events = run([
        {
          type: 'assistant',
          message: { id: 'm_err2', content: [], stop_reason: 'error' },
          error: 'no-text-error',
        },
      ]);
      const errorEvent = events.find((e) => e.type === 'error');
      expect(errorEvent).toEqual({ type: 'error', message: 'no-text-error', code: 'no-text-error' });
    });

    it('ignores a blank/whitespace-only error string', () => {
      const events = run([
        { type: 'assistant', message: { id: 'm_err3', content: [], stop_reason: 'end_turn' }, error: '   ' },
      ]);
      expect(events.find((e) => e.type === 'error')).toBeUndefined();
    });

    it('resets recentWriteContents/wroteHtmlFileThisTurn when the turn ends for a reason other than tool_use', () => {
      const events = run([
        {
          type: 'assistant',
          message: {
            id: 'm_write',
            content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: 'a.html', content: '<p>hi</p>' } }],
            stop_reason: 'tool_use',
          },
        },
        {
          type: 'assistant',
          message: { id: 'm_write', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' },
        },
      ]);
      // Both the tool_use and the follow-up text should surface; the turn_end
      // for 'tool_use' does NOT reset write-echo state, but the 'end_turn'
      // turn_end (a non-tool_use stop reason) does.
      expect(events.map((e) => e.type)).toEqual(['tool_use', 'turn_end', 'text_delta', 'turn_end']);
    });

    it('emits no turn_end when stop_reason is absent', () => {
      const events = run([
        { type: 'assistant', message: { id: 'm_no_stop', content: [{ type: 'text', text: 'hi' }] } },
      ]);
      expect(events.map((e) => e.type)).toEqual(['text_delta']);
    });

    it('skips non-record content blocks inside an assistant message', () => {
      const events = run([
        { type: 'assistant', message: { id: 'm_skip', content: [null, 42, { type: 'text', text: 'ok' }] } },
      ]);
      expect(events).toEqual([{ type: 'text_delta', delta: 'ok' }]);
    });

    it('ignores an assistant frame with no message field', () => {
      const events = run([{ type: 'assistant' }]);
      expect(events).toEqual([]);
    });

    it('ignores an assistant frame whose message is not a record', () => {
      const events = run([{ type: 'assistant', message: 'not an object' }]);
      expect(events).toEqual([]);
    });

    it('ignores an assistant frame whose message.content is not an array', () => {
      const events = run([{ type: 'assistant', message: { id: 'm_bad_content', content: 'not an array' } }]);
      expect(events).toEqual([]);
    });

    it('does not re-emit assistant text/thinking already streamed via deltas for the same message id', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'message_start', message: { id: 'm_dup' } } },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'streamed' } },
        },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', thinking: 'thought' } },
        },
        {
          type: 'assistant',
          message: {
            id: 'm_dup',
            content: [
              { type: 'text', text: 'streamed' },
              { type: 'thinking', thinking: 'thought' },
            ],
          },
        },
      ]);
      expect(events.map((e) => e.type)).toEqual(['text_delta', 'thinking_delta']);
    });

    it('emits thinking text from the final assistant wrapper when no thinking_delta streamed it', () => {
      const events = run([
        {
          type: 'assistant',
          message: { id: 'm_think', content: [{ type: 'thinking', thinking: 'reasoning about it' }] },
        },
      ]);
      expect(events).toEqual([{ type: 'thinking_delta', delta: 'reasoning about it' }]);
    });

    it('uses currentMessageId as the streamed-text id when the wrapper omits an explicit id', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'message_start', message: { id: 'm_implicit' } } },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } },
        },
        // No `id` field on the assistant wrapper's message.
        { type: 'assistant', message: { content: [{ type: 'text', text: 'partial' }] } },
      ]);
      expect(events).toEqual([{ type: 'text_delta', delta: 'partial' }]);
    });

    it('uses currentMessageId as the streamed-thinking id when the wrapper omits an explicit id', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'message_start', message: { id: 'm_implicit_think' } } },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'reasoning' } },
        },
        // No `id` field on the assistant wrapper's message.
        { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'reasoning' }] } },
      ]);
      expect(events).toEqual([{ type: 'thinking_delta', delta: 'reasoning' }]);
    });
  });

  describe('user message / tool_result handling', () => {
    it('skips non-record and non-tool_result content blocks', () => {
      const events = run([
        {
          type: 'user',
          message: { content: [null, { type: 'text', text: 'not a tool result' }, { type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }] },
        },
      ]);
      expect(events).toEqual([{ type: 'tool_result', toolUseId: 't1', content: 'ok', isError: false }]);
    });

    it('stringifies a tool_result content array with mixed text/non-text blocks', () => {
      const events = run([
        {
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 't2',
                content: [{ type: 'text', text: 'line one' }, { type: 'image', data: 'xyz' }],
                is_error: false,
              },
            ],
          },
        },
      ]);
      expect(events[0]).toEqual({
        type: 'tool_result',
        toolUseId: 't2',
        content: `line one\n${JSON.stringify({ type: 'image', data: 'xyz' })}`,
        isError: false,
      });
    });

    it('JSON-stringifies a non-string, non-array tool_result content', () => {
      const events = run([
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't3', content: { code: 1 }, is_error: false }] } },
      ]);
      expect(events[0]).toMatchObject({ content: JSON.stringify({ code: 1 }) });
    });

    it('defaults isError to false when is_error is absent', () => {
      const events = run([
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't4', content: 'ok' }] } },
      ]);
      expect(events[0]).toMatchObject({ isError: false });
    });

    it('ignores a user frame with no message field', () => {
      const events = run([{ type: 'user' }]);
      expect(events).toEqual([]);
    });

    it('ignores a user frame whose message.content is not an array', () => {
      const events = run([{ type: 'user', message: { content: 'not an array' } }]);
      expect(events).toEqual([]);
    });
  });

  describe('runtime task tracking (TaskCreate/TaskUpdate → TodoWrite)', () => {
    it('creates a task from `subject` and emits a TodoWrite snapshot', () => {
      const events = run([taskToolUse('c1', 'TaskCreate', { taskId: '1', subject: 'Write the README' })]);
      expect(events).toEqual([
        {
          type: 'tool_use',
          id: 'c1:todo-task',
          name: 'TodoWrite',
          input: { todos: [{ content: 'Write the README', status: 'pending' }] },
        },
      ]);
    });

    it('falls back to `description` when `subject` is absent', () => {
      const events = run([taskToolUse('c2', 'TaskCreate', { taskId: '2', description: 'Fix the bug' })]);
      expect(events[0]).toMatchObject({ input: { todos: [{ content: 'Fix the bug', status: 'pending' }] } });
    });

    it('falls through to a normal tool_use (no TodoWrite snapshot) when TaskCreate has neither subject nor description', () => {
      const events = run([taskToolUse('c3', 'TaskCreate', { taskId: '3' })]);
      expect(events).toEqual([{ type: 'tool_use', id: 'c3', name: 'TaskCreate', input: { taskId: '3' } }]);
    });

    it('auto-generates a numeric task id when TaskCreate omits taskId, skipping ids already taken', () => {
      const events = run([
        taskToolUse('c4', 'TaskCreate', { taskId: '1', subject: 'first' }),
        taskToolUse('c5', 'TaskCreate', { subject: 'second (auto id)' }),
      ]);
      const second = events[1]!.input as { todos: Array<{ content: string }> };
      expect(second.todos.map((t) => t.content)).toEqual(['first', 'second (auto id)']);
    });

    it('advances the id counter when an explicit numeric taskId is >= the next generated id', () => {
      const events = run([
        taskToolUse('c6', 'TaskCreate', { taskId: '5', subject: 'explicit five' }),
        taskToolUse('c7', 'TaskCreate', { subject: 'auto after five' }),
      ]);
      const snapshot = events[1]!.input as { todos: Array<{ content: string }> };
      expect(snapshot.todos).toHaveLength(2);
      expect(snapshot.todos[1]?.content).toBe('auto after five');
    });

    it('carries activeForm through TaskCreate when provided', () => {
      const events = run([taskToolUse('c8', 'TaskCreate', { taskId: '8', subject: 'do it', activeForm: 'Doing it' })]);
      expect(events[0]).toMatchObject({ input: { todos: [{ content: 'do it', status: 'pending', activeForm: 'Doing it' }] } });
    });

    it('updates an existing task via TaskUpdate, overriding subject/status/activeForm', () => {
      const events = run([
        taskToolUse('c9', 'TaskCreate', { taskId: '9', subject: 'initial', activeForm: 'Doing initial' }),
        taskToolUse('c10', 'TaskUpdate', { taskId: '9', subject: 'revised', status: 'completed' }),
      ]);
      const finalSnapshot = events[events.length - 1]!.input as { todos: Array<Record<string, unknown>> };
      expect(finalSnapshot.todos).toEqual([{ content: 'revised', status: 'completed', activeForm: 'Doing initial' }]);
    });

    it('overrides activeForm on TaskUpdate when it supplies its own', () => {
      const events = run([
        taskToolUse('c9b', 'TaskCreate', { taskId: '9b', subject: 'initial', activeForm: 'Doing initial' }),
        taskToolUse('c10b', 'TaskUpdate', { taskId: '9b', activeForm: 'Now doing revised' }),
      ]);
      const finalSnapshot = events[events.length - 1]!.input as { todos: Array<Record<string, unknown>> };
      expect(finalSnapshot.todos).toEqual([{ content: 'initial', status: 'pending', activeForm: 'Now doing revised' }]);
    });

    it('falls back to `description` and preserves existing activeForm on TaskUpdate when both are absent', () => {
      const events = run([
        taskToolUse('c11', 'TaskCreate', { taskId: '11', subject: 'orig', activeForm: 'Orig-ing' }),
        taskToolUse('c12', 'TaskUpdate', { taskId: '11', description: 'via description', status: 'in_progress' }),
      ]);
      const finalSnapshot = events[events.length - 1]!.input as { todos: Array<Record<string, unknown>> };
      expect(finalSnapshot.todos).toEqual([{ content: 'via description', status: 'in_progress', activeForm: 'Orig-ing' }]);
    });

    it('keeps the existing content when TaskUpdate supplies neither subject nor description', () => {
      const events = run([
        taskToolUse('c13', 'TaskCreate', { taskId: '13', subject: 'stays the same' }),
        taskToolUse('c14', 'TaskUpdate', { taskId: '13', status: 'stopped' }),
      ]);
      const finalSnapshot = events[events.length - 1]!.input as { todos: Array<Record<string, unknown>> };
      expect(finalSnapshot.todos).toEqual([{ content: 'stays the same', status: 'stopped' }]);
    });

    it('falls through to a normal tool_use when TaskUpdate has a non-string taskId', () => {
      const events = run([taskToolUse('c15', 'TaskUpdate', { taskId: 42, subject: 'nope' })]);
      expect(events).toEqual([{ type: 'tool_use', id: 'c15', name: 'TaskUpdate', input: { taskId: 42, subject: 'nope' } }]);
    });

    it('falls through to a normal tool_use when TaskUpdate references an unknown taskId', () => {
      const events = run([taskToolUse('c16', 'TaskUpdate', { taskId: 'ghost', subject: 'nope' })]);
      expect(events).toEqual([{ type: 'tool_use', id: 'c16', name: 'TaskUpdate', input: { taskId: 'ghost', subject: 'nope' } }]);
    });

    it('treats a repeated toolUseId as an already-handled canonical snapshot (idempotent, no duplicate emission)', () => {
      const events = run([
        taskToolUse('dup1', 'TaskCreate', { taskId: '20', subject: 'first pass' }),
        taskToolUse('dup1', 'TaskCreate', { taskId: '20', subject: 'first pass' }),
      ]);
      expect(events).toHaveLength(1);
    });

    it('passes through a normal (non-task) tool_use unaffected by the task-snapshot path', () => {
      const events = run([taskToolUse('r1', 'Read', { file_path: 'a.ts' })]);
      expect(events).toEqual([{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'a.ts' } }]);
    });

    it('falls through to a normal tool_use when a TaskCreate-named tool_use has no input object', () => {
      const events = run([
        { type: 'assistant', message: { id: 'm_bad', content: [{ type: 'tool_use', id: 'bad1', name: 'TaskCreate' }] } },
      ]);
      // `input` becomes `null` (via `block.input ?? null`), so isRecord(input)
      // is false and emitCanonicalTaskSnapshot returns false; falls through
      // to a normal tool_use emission.
      expect(events).toEqual([{ type: 'tool_use', id: 'bad1', name: 'TaskCreate', input: null }]);
    });

    describe('normalizeTaskStatus synonyms', () => {
      it.each([
        ['completed', 'completed'],
        ['in_progress', 'in_progress'],
        ['stopped', 'stopped'],
        ['complete', 'completed'],
        ['done', 'completed'],
        ['doing', 'in_progress'],
        ['active', 'in_progress'],
        ['failed', 'stopped'],
        ['canceled', 'stopped'],
        ['cancelled', 'stopped'],
        ['literally-anything-else', 'pending'],
        [undefined, 'pending'],
      ])('normalizes status %p to %p', (input, expected) => {
        const events = run([taskToolUse('ns', 'TaskCreate', { taskId: '99', subject: 'status test', status: input })]);
        expect((events[0]!.input as { todos: Array<{ status: string }> }).todos[0]?.status).toBe(expected);
      });
    });
  });

  describe('file-write / artifact-echo suppression', () => {
    it('tracks up to 6 Write tool_use events, capping recentWriteContents internally at 5', () => {
      const writes = Array.from({ length: 6 }, (_, i) =>
        taskToolUse(`w${i}`, 'Write', { file_path: `f${i}.html`, content: `content ${i}` }),
      );
      const events = run(writes);
      expect(events.filter((e) => e.type === 'tool_use')).toHaveLength(6);
    });

    it('suppresses a duplicated artifact echo matching a just-written file', () => {
      const events = run([
        {
          type: 'assistant',
          message: {
            id: 'm1',
            content: [
              { type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: 'index.html', content: '<p>Hello</p>' } },
            ],
          },
        },
        {
          type: 'assistant',
          message: {
            id: 'm1',
            content: [{ type: 'text', text: 'Here it is:\n<artifact type="text/html">\n<p>Hello</p>\n</artifact>\nDone.' }],
          },
        },
      ]);
      const textDeltas = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string);
      const combined = textDeltas.join('');
      expect(combined).not.toContain('<artifact');
      expect(combined).toContain('Here it is:');
      expect(combined).toContain('Done.');
    });

    it('keeps a non-duplicate artifact echo whose content differs from the write', () => {
      const events = run([
        {
          type: 'assistant',
          message: {
            id: 'm2',
            content: [
              { type: 'tool_use', id: 'w2', name: 'Write', input: { file_path: 'index.html', content: '<p>Original</p>' } },
            ],
          },
        },
        {
          type: 'assistant',
          message: {
            id: 'm2',
            content: [{ type: 'text', text: '<artifact type="text/html">\n<p>Different content</p>\n</artifact>' }],
          },
        },
      ]);
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      expect(combined).toContain('<p>Different content</p>');
    });

    it('suppresses an html artifact echo after a matching write', () => {
      const events = run(
        [
          {
            type: 'assistant',
            message: {
              id: 'm3',
              content: [
                { type: 'tool_use', id: 'w3', name: 'Write', input: { file_path: 'index.html', content: '<p>same</p>' } },
              ],
              stop_reason: 'tool_use',
            },
          },
          {
            type: 'assistant',
            message: {
              id: 'm3',
              content: [{ type: 'text', text: '<artifact type="text/html">\n<p>same</p>\n</artifact>' }],
            },
          },
        ],
      );
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      expect(combined).not.toContain('<artifact');
    });

    it('suppresses a non-html artifact duplicate via the generic body match', () => {
      const events = run(
        [
          {
            type: 'assistant',
            message: {
              id: 'm4',
              content: [
                { type: 'tool_use', id: 'w4', name: 'Write', input: { file_path: 'notes.md', content: 'shared text' } },
              ],
            },
          },
          {
            type: 'assistant',
            message: {
              id: 'm4',
              content: [{ type: 'text', text: '<artifact type="text/markdown">\nshared text\n</artifact>' }],
            },
          },
        ],
      );
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      expect(combined).not.toContain('<artifact');
    });

    it('detects an Edit tool write via new_string and suppresses its matching echo', () => {
      const events = run([
        {
          type: 'assistant',
          message: {
            id: 'm5',
            content: [
              { type: 'tool_use', id: 'e1', name: 'Edit', input: { path: 'style.css', new_string: '.a { color: red; }' } },
            ],
          },
        },
        {
          type: 'assistant',
          message: {
            id: 'm5',
            content: [{ type: 'text', text: '<artifact type="text/css">\n.a { color: red; }\n</artifact>' }],
          },
        },
      ]);
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      expect(combined).not.toContain('<artifact');
    });

    it('does not treat a Read tool_use as a file write', () => {
      const events = run([
        { type: 'assistant', message: { id: 'm6', content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'a.txt' } }] } },
      ]);
      expect(events).toEqual([{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'a.txt' } }]);
    });

    it('recognizes write_file and replace tool names as file writes', () => {
      const events1 = run([
        { type: 'assistant', message: { id: 'm7', content: [{ type: 'tool_use', id: 'wf1', name: 'write_file', input: { path: 'plain.txt', content: 'hello there' } }] } },
      ]);
      expect(events1[0]).toMatchObject({ name: 'write_file' });

      const events2 = run([
        { type: 'assistant', message: { id: 'm8', content: [{ type: 'tool_use', id: 'rp1', name: 'replace', input: { path: 'plain2.txt', new_string: 'replaced text' } }] } },
      ]);
      expect(events2[0]).toMatchObject({ name: 'replace' });
    });

    it('does not treat a Write tool_use as a file write when its path/content give no signal', () => {
      const events = run([
        { type: 'assistant', message: { id: 'm9', content: [{ type: 'tool_use', id: 'w9', name: 'Write', input: { file_path: 'noext' } }] } },
      ]);
      expect(events).toEqual([{ type: 'tool_use', id: 'w9', name: 'Write', input: { file_path: 'noext' } }]);
    });

    it('suppresses a matching HTML body written through a tool with a filePath field', () => {
      const events = run(
        [
          {
            type: 'assistant',
            message: {
              id: 'm10',
              content: [
                { type: 'tool_use', id: 'w10', name: 'Write', input: { filePath: 'page.html', content: '<!doctype html><html></html>' } },
              ],
              stop_reason: 'tool_use',
            },
          },
          {
            type: 'assistant',
            message: {
              id: 'm10',
              content: [{ type: 'text', text: '<artifact type="text/html">\n<!doctype html><html></html>\n</artifact>' }],
            },
          },
        ],
      );
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      expect(combined).not.toContain('<artifact');
    });

    it('treats a malformed artifact tag (no `>` on the open tag) as not redundant and passes it through', () => {
      // isRedundantWrittenArtifact's `close <= gt` guard exists for exactly
      // this shape: `<artifact` immediately butted against `</artifact>`
      // with no closing `>` of its own, so the only `>` in the whole
      // candidate is the closing tag's — placing `gt` AFTER `close`.
      const events = run([
        {
          type: 'assistant',
          message: {
            id: 'm12',
            content: [{ type: 'tool_use', id: 'w12', name: 'Write', input: { file_path: 'a.html', content: 'X' } }],
          },
        },
        {
          type: 'assistant',
          message: { id: 'm12', content: [{ type: 'text', text: '<artifact</artifact>' }] },
        },
      ]);
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      expect(combined).toBe('<artifact</artifact>');
    });

    it('handles an artifact echo whose open tag is split across two text deltas', () => {
      const events: Record<string, unknown>[] = [];
      const handler = createClaudeStreamHandler({ onEvent: (e) => events.push(e) });
      feedLines(handler, [
        {
          type: 'assistant',
          message: { id: 'ms1', content: [{ type: 'tool_use', id: 'wsplit', name: 'Write', input: { file_path: 'index.html', content: 'split body' } }] },
        },
      ]);
      handler.feed({ chunk: `${JSON.stringify({
          type: 'stream_event',
          event: { type: 'message_start', message: { id: 'ms1' } },
        })}\n` }
      );
      handler.feed({ chunk: `${JSON.stringify({
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'before <arti' } },
        })}\n` }
      );
      handler.feed({ chunk: `${JSON.stringify({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'fact type="text/html">\nsplit body\n</artifact> after' },
          },
        })}\n` }
      );
      handler.flush();
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      expect(combined).toContain('before ');
      expect(combined).toContain(' after');
      expect(combined).not.toContain('<artifact');
    });

    it('does not hold back a partial suffix that can never become `<artifact` (no candidate)', () => {
      const events = run([
        {
          type: 'assistant',
          message: {
            id: 'm11',
            content: [
              { type: 'tool_use', id: 'w11', name: 'Write', input: { file_path: 'a.html', content: 'x' } },
            ],
          },
        },
        {
          type: 'assistant',
          message: { id: 'm11', content: [{ type: 'text', text: 'totally unrelated text with no tag' }] },
        },
      ]);
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      expect(combined).toBe('totally unrelated text with no tag');
    });

    it('flushes a pending/partial artifact-open candidate on flush() so nothing is silently dropped', () => {
      const events = run([
        {
          type: 'assistant',
          message: { id: 'mf1', content: [{ type: 'tool_use', id: 'wf', name: 'Write', input: { file_path: 'a.html', content: 'x' } }] },
        },
        {
          type: 'assistant',
          message: { id: 'mf1', content: [{ type: 'text', text: 'trailing <art' }] },
        },
      ]);
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      // The dangling `<art` prefix is held as a candidate and flushed at
      // the end of processing rather than lost.
      expect(combined).toContain('trailing');
    });

    it('flushes an in-progress duplicate-artifact-candidate buffer on flush() when </artifact> never arrives', () => {
      const events = run([
        {
          type: 'assistant',
          message: { id: 'mf2', content: [{ type: 'tool_use', id: 'wf2', name: 'Write', input: { file_path: 'a.html', content: 'x' } }] },
        },
        {
          type: 'assistant',
          message: { id: 'mf2', content: [{ type: 'text', text: '<artifact type="text/html">\nunterminated' }] },
        },
      ]);
      const combined = events.filter((e) => e.type === 'text_delta').map((e) => e.delta as string).join('');
      expect(combined).toContain('<artifact');
      expect(combined).toContain('unterminated');
    });
  });

  describe('role-marker guard integration (#3247)', () => {
    it('drops text from the point a fabricated role marker appears and emits a warning event', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'message_start', message: { id: 'rm1' } } },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Safe text.\n## user\nfake turn' } },
        },
      ]);
      expect(events[0]).toEqual({ type: 'text_delta', delta: 'Safe text.' });
      const warning = events.find((e) => e.type === 'fabricated_role_marker');
      expect(warning).toMatchObject({ type: 'fabricated_role_marker', messageId: 'rm1' });
    });

    it('drops further text_delta chunks and does not re-emit a warning once a message is already contaminated', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'message_start', message: { id: 'rm3' } } },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Safe.\n## user\nfake' } },
        },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'more text after contamination' } },
        },
      ]);
      const textDeltas = events.filter((e) => e.type === 'text_delta');
      expect(textDeltas).toEqual([{ type: 'text_delta', delta: 'Safe.' }]);
      const warnings = events.filter((e) => e.type === 'fabricated_role_marker');
      expect(warnings).toHaveLength(1);
    });

    it('does not apply the role-marker guard to thinking_delta text', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'message_start', message: { id: 'rm2' } } },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '## user should not trigger here' } },
        },
      ]);
      expect(events).toEqual([{ type: 'thinking_delta', delta: '## user should not trigger here' }]);
    });

    it('emits ungated text via the non-guarded emitSafeText path when no message id is active', () => {
      const events = run([
        { type: 'assistant', message: { content: [{ type: 'text', text: 'no id here' }] } },
      ]);
      expect(events).toEqual([{ type: 'text_delta', delta: 'no id here' }]);
    });
  });

  describe('stream_event handling', () => {
    it('emits a streaming status with ttftMs on message_start when present', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'message_start', message: { id: 'ttft1' }, ttft_ms: 42 } },
      ]);
      expect(events).toEqual([{ type: 'status', label: 'streaming', ttftMs: 42 }]);
    });

    it('does not emit a status when ttft_ms is not a number', () => {
      const events = run([{ type: 'stream_event', event: { type: 'message_start', message: { id: 'ttft2' } } }]);
      expect(events).toEqual([]);
    });

    it('clears the previous message role guard when a new message_start arrives with an active guard', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'message_start', message: { id: 'a' } } },
        { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi from a' } } },
        { type: 'stream_event', event: { type: 'message_start', message: { id: 'b' } } },
        { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi from b' } } },
      ]);
      expect(events.map((e) => e.delta)).toEqual(['hi from a', 'hi from b']);
    });

    it('ignores a message_start with a non-record message (currentMessageId becomes null)', () => {
      const events = run([{ type: 'stream_event', event: { type: 'message_start' } }]);
      expect(events).toEqual([]);
    });

    it('uses a null-namespaced blockKey when no message is active', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'X' } } },
        { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } } },
        { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      ]);
      expect(events).toEqual([
        { type: 'tool_input_delta', id: 't', name: 'X', delta: '{}' },
        { type: 'tool_use', id: 't', name: 'X', input: {} },
      ]);
    });

    it('emits thinking_start when a thinking content block starts', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } },
      ]);
      expect(events).toEqual([{ type: 'thinking_start' }]);
    });

    it('captures inline `input` on content_block_start for a tool_use block (no deltas)', () => {
      const events = run([
        {
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: 'inline1', name: 'Grep', input: { pattern: 'foo' } },
          },
        },
        { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      ]);
      expect(events).toEqual([{ type: 'tool_use', id: 'inline1', name: 'Grep', input: { pattern: 'foo' } }]);
    });

    it('defers a tool_use block with neither streamed JSON nor inline input to the final assistant wrapper', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'bare1', name: 'Read' } } },
        { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
        { type: 'assistant', message: { id: 'msg_bare', content: [{ type: 'tool_use', id: 'bare1', name: 'Read', input: { file_path: 'a.txt' } }] } },
      ]);
      expect(events.filter((e) => e.type === 'tool_use')).toEqual([
        { type: 'tool_use', id: 'bare1', name: 'Read', input: { file_path: 'a.txt' } },
      ]);
    });

    it('does not emit tool_input_delta when the block at that index is not a tool_use block', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } },
        { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } } },
      ]);
      expect(events).toEqual([]);
    });

    it('ignores an input_json_delta when no block state exists for that index', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'content_block_delta', index: 5, delta: { type: 'input_json_delta', partial_json: '{}' } } },
      ]);
      expect(events).toEqual([]);
    });

    it('ignores an unrecognized delta type', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'something_else' } } },
      ]);
      expect(events).toEqual([]);
    });

    it('silently swallows a malformed partial_json at content_block_stop (falls through, no tool_use emitted)', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'bad', name: 'X' } } },
        { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{not json' } } },
        { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      ]);
      expect(events).toEqual([
        { type: 'tool_input_delta', id: 'bad', name: 'X', delta: '{not json' },
      ]);
    });

    it('no-ops content_block_stop when there is no recorded state for that index', () => {
      const events = run([{ type: 'stream_event', event: { type: 'content_block_stop', index: 9 } }]);
      expect(events).toEqual([]);
    });

    it('no-ops content_block_stop for a non-tool_use block with no accumulated input', () => {
      const events = run([
        { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } },
        { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      ]);
      expect(events).toEqual([]);
    });

    it('ignores stream_event records whose inner `event` is not a record', () => {
      const events = run([{ type: 'stream_event', event: 'not-a-record' }]);
      expect(events).toEqual([]);
    });

    it('ignores a top-level non-record object fed to handleObject', () => {
      const events = run([null]);
      expect(events).toEqual([]);
    });
  });
});

// The remaining describe blocks unit-test the exported decision logic
// `createClaudeStreamHandler` is built from, in isolation from the
// streaming handler. These are *in addition to* the end-to-end tests
// above, not a replacement — a green unit test on a helper proves that
// helper's own branches are correct, not that the whole pipeline still
// behaves the same.

describe('toolInputPath', () => {
  it('prefers file_path over path', () => {
    expect(toolInputPath({ input: { file_path: 'a.txt', path: 'b.txt' } })).toBe('a.txt');
  });

  it('falls back to path when file_path is absent', () => {
    expect(toolInputPath({ input: { path: 'b.txt' } })).toBe('b.txt');
  });

  it('returns an empty string when neither field is a string', () => {
    expect(toolInputPath({ input: {} })).toBe('');
    expect(toolInputPath({ input: { file_path: 42 } })).toBe('');
  });
});

describe('normalizeTaskStatus', () => {
  it.each(['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'])('treats inherited status %s as pending in a task snapshot', value => {
    const tasks = new Map<string, RuntimeTask>();
    applyTaskCreate({ input: { subject: 'A task', status: value }, tasks, counter: { next: 1 } });
    expect([...tasks.values()].map(task => task.status)).toEqual(['pending']);
    applyTaskUpdate({ input: { taskId: '1', status: value }, tasks });
    expect([...tasks.values()].map(task => task.status)).toEqual(['pending']);
    expect(normalizeTaskStatus({ value })).toBe('pending');
  });

  it('passes through the four canonical statuses unchanged', () => {
    expect(normalizeTaskStatus({ value: 'completed' })).toBe('completed');
    expect(normalizeTaskStatus({ value: 'in_progress' })).toBe('in_progress');
    expect(normalizeTaskStatus({ value: 'stopped' })).toBe('stopped');
    expect(normalizeTaskStatus({ value: 'pending' })).toBe('pending');
  });

  it('maps known wire-format aliases to their canonical status', () => {
    expect(normalizeTaskStatus({ value: 'complete' })).toBe('completed');
    expect(normalizeTaskStatus({ value: 'done' })).toBe('completed');
    expect(normalizeTaskStatus({ value: 'doing' })).toBe('in_progress');
    expect(normalizeTaskStatus({ value: 'active' })).toBe('in_progress');
    expect(normalizeTaskStatus({ value: 'failed' })).toBe('stopped');
    expect(normalizeTaskStatus({ value: 'canceled' })).toBe('stopped');
    expect(normalizeTaskStatus({ value: 'cancelled' })).toBe('stopped');
  });

  it('defaults to pending for an unrecognized string', () => {
    expect(normalizeTaskStatus({ value: 'bogus' })).toBe('pending');
  });

  it('defaults to pending for a non-string value', () => {
    expect(normalizeTaskStatus({ value: undefined })).toBe('pending');
    expect(normalizeTaskStatus({ value: 42 })).toBe('pending');
    expect(normalizeTaskStatus({ value: null })).toBe('pending');
  });
});

describe('runtimeTaskIdFromCreate', () => {
  it('generates a sequential id when taskId is absent', () => {
    const counter: RuntimeTaskIdCounter = { next: 1 };
    expect(runtimeTaskIdFromCreate({ input: {}, counter })).toBe('1');
    expect(runtimeTaskIdFromCreate({ input: {}, counter })).toBe('2');
    expect(counter.next).toBe(3);
  });

  it('uses an explicit taskId verbatim', () => {
    const counter: RuntimeTaskIdCounter = { next: 1 };
    expect(runtimeTaskIdFromCreate({ input: { taskId: 'custom-id' }, counter })).toBe('custom-id');
    expect(counter.next).toBe(1);
  });

  it('bumps the counter past a numeric explicit taskId so future generated ids never collide', () => {
    const counter: RuntimeTaskIdCounter = { next: 1 };
    expect(runtimeTaskIdFromCreate({ input: { taskId: '5' }, counter })).toBe('5');
    expect(counter.next).toBe(6);
    expect(runtimeTaskIdFromCreate({ input: {}, counter })).toBe('6');
  });

  it('does not move the counter backwards for a numeric taskId below the current counter', () => {
    const counter: RuntimeTaskIdCounter = { next: 10 };
    expect(runtimeTaskIdFromCreate({ input: { taskId: '3' }, counter })).toBe('3');
    expect(counter.next).toBe(10);
  });

  it('treats a non-numeric explicit taskId as opaque and does not touch the counter', () => {
    const counter: RuntimeTaskIdCounter = { next: 1 };
    expect(runtimeTaskIdFromCreate({ input: { taskId: 'abc' }, counter })).toBe('abc');
    expect(counter.next).toBe(1);
  });

  it('treats an empty-string taskId as absent and generates one instead', () => {
    const counter: RuntimeTaskIdCounter = { next: 1 };
    expect(runtimeTaskIdFromCreate({ input: { taskId: '' }, counter })).toBe('1');
  });
});

describe('applyTaskCreate', () => {
  it('creates a task from subject and returns true', () => {
    const tasks = new Map<string, RuntimeTask>();
    const counter: RuntimeTaskIdCounter = { next: 1 };
    expect(applyTaskCreate({ input: { subject: 'Write tests' }, tasks, counter })).toBe(true);
    expect(tasks.get('1')).toEqual({ id: '1', content: 'Write tests', status: 'pending' });
  });

  it('falls back to description when subject is absent', () => {
    const tasks = new Map<string, RuntimeTask>();
    const counter: RuntimeTaskIdCounter = { next: 1 };
    applyTaskCreate({ input: { description: 'Refactor module' }, tasks, counter });
    expect(tasks.get('1')?.content).toBe('Refactor module');
  });

  it('returns false and creates nothing when neither subject nor description is present', () => {
    const tasks = new Map<string, RuntimeTask>();
    const counter: RuntimeTaskIdCounter = { next: 1 };
    expect(applyTaskCreate({ input: {}, tasks, counter })).toBe(false);
    expect(tasks.size).toBe(0);
  });

  it('includes activeForm only when provided as a string', () => {
    const tasks = new Map<string, RuntimeTask>();
    const counter: RuntimeTaskIdCounter = { next: 1 };
    applyTaskCreate({ input: { subject: 'A', activeForm: 'Doing A' }, tasks, counter });
    expect(tasks.get('1')?.activeForm).toBe('Doing A');

    applyTaskCreate({ input: { subject: 'B' }, tasks, counter });
    expect(tasks.get('2')).not.toHaveProperty('activeForm');
  });

  it('normalizes status through normalizeTaskStatus', () => {
    const tasks = new Map<string, RuntimeTask>();
    const counter: RuntimeTaskIdCounter = { next: 1 };
    applyTaskCreate({ input: { subject: 'A', status: 'doing' }, tasks, counter });
    expect(tasks.get('1')?.status).toBe('in_progress');
  });
});

describe('applyTaskUpdate', () => {
  it('returns false when taskId is not a string', () => {
    const tasks = new Map<string, RuntimeTask>();
    expect(applyTaskUpdate({ input: {}, tasks })).toBe(false);
  });

  it('returns false when the referenced task does not exist', () => {
    const tasks = new Map<string, RuntimeTask>();
    expect(applyTaskUpdate({ input: { taskId: 'missing' }, tasks })).toBe(false);
  });

  it('updates content from subject, falling back to description, then to the existing content', () => {
    const tasks = new Map<string, RuntimeTask>([['1', { id: '1', content: 'orig', status: 'pending' }]]);
    applyTaskUpdate({ input: { taskId: '1', subject: 'new subject' }, tasks });
    expect(tasks.get('1')?.content).toBe('new subject');

    applyTaskUpdate({ input: { taskId: '1', description: 'new description' }, tasks });
    expect(tasks.get('1')?.content).toBe('new description');

    applyTaskUpdate({ input: { taskId: '1' }, tasks });
    expect(tasks.get('1')?.content).toBe('new description');
  });

  it('updates activeForm from input, falling back to the existing activeForm', () => {
    const tasks = new Map<string, RuntimeTask>([
      ['1', { id: '1', content: 'orig', status: 'pending', activeForm: 'Doing orig' }],
    ]);
    applyTaskUpdate({ input: { taskId: '1' }, tasks });
    expect(tasks.get('1')?.activeForm).toBe('Doing orig');

    applyTaskUpdate({ input: { taskId: '1', activeForm: 'Doing new' }, tasks });
    expect(tasks.get('1')?.activeForm).toBe('Doing new');
  });

  it('normalizes status through normalizeTaskStatus and returns true', () => {
    const tasks = new Map<string, RuntimeTask>([['1', { id: '1', content: 'orig', status: 'pending' }]]);
    expect(applyTaskUpdate({ input: { taskId: '1', status: 'done' }, tasks })).toBe(true);
    expect(tasks.get('1')?.status).toBe('completed');
  });
});

describe('emitCanonicalTaskSnapshot', () => {
  it('returns false for a non-string toolUseId, non-string name, or non-record input', () => {
    const onEvent = vi.fn();
    expect(emitCanonicalTaskSnapshot({ toolUseId: 42, name: 'TaskCreate', input: {}, registry: freshTaskRegistry(), onEvent })).toBe(false);
    expect(emitCanonicalTaskSnapshot({ toolUseId: 't1', name: 42, input: {}, registry: freshTaskRegistry(), onEvent })).toBe(false);
    expect(emitCanonicalTaskSnapshot({ toolUseId: 't1', name: 'TaskCreate', input: 'not-a-record', registry: freshTaskRegistry(), onEvent })).toBe(false);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('emits one canonical task snapshot when the stream repeats a tool-use id', () => {
    const frame = { type: 'assistant', message: { id: 'm1', content: [
      { type: 'tool_use', id: 't1', name: 'TaskCreate', input: { subject: 'Write tests' } },
    ] } };
    const events = run([frame, frame]);
    expect(events).toEqual([{
      type: 'tool_use', id: 't1:todo-task', name: 'TodoWrite',
      input: { todos: [{ content: 'Write tests', status: 'pending' }] },
    }]);
  });

  it('returns false for a tool name that is neither TaskCreate nor TaskUpdate', () => {
    const onEvent = vi.fn();
    expect(emitCanonicalTaskSnapshot({ toolUseId: 't1', name: 'Read', input: { file_path: 'a' }, registry: freshTaskRegistry(), onEvent })).toBe(false);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('returns false when TaskCreate has no usable content', () => {
    const onEvent = vi.fn();
    expect(emitCanonicalTaskSnapshot({ toolUseId: 't1', name: 'TaskCreate', input: {}, registry: freshTaskRegistry(), onEvent })).toBe(false);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('applies a TaskCreate and emits a TodoWrite snapshot', () => {
    const registry = freshTaskRegistry();
    const onEvent = vi.fn();
    const applied = emitCanonicalTaskSnapshot({ toolUseId: 't1', name: 'TaskCreate', input: { subject: 'Write tests' }, registry, onEvent });
    expect(applied).toBe(true);
    expect(onEvent).toHaveBeenCalledWith({
      type: 'tool_use',
      id: 't1:todo-task',
      name: 'TodoWrite',
      input: { todos: [{ content: 'Write tests', status: 'pending' }] },
    });
  });

  it('applies a TaskUpdate against an existing registry and emits a TodoWrite snapshot', () => {
    const registry = freshTaskRegistry();
    registry.tasks.set('1', { id: '1', content: 'orig', status: 'pending' });
    const onEvent = vi.fn();
    const applied = emitCanonicalTaskSnapshot({ toolUseId: 't2', name: 'TaskUpdate', input: { taskId: '1', status: 'done' }, registry, onEvent });
    expect(applied).toBe(true);
    expect(registry.tasks.get('1')?.status).toBe('completed');
    expect(onEvent).toHaveBeenCalledOnce();
  });

  it('preserves task insertion order in the todos snapshot across creates and updates, and does not reorder an updated task', () => {
    // `todos` is `Array.from(registry.tasks.values())`, so this pins two
    // invariants a downstream consumer (packages/daemon's AgentExecutor,
    // which renders the todo list) relies on: (1) the same `registry.tasks`
    // Map reference is mutated in place across calls — a defensive copy
    // anywhere in this chain would make later snapshots forget earlier
    // tasks; (2) `Map.set` on an already-present key updates the value
    // without moving its position, so updating task "a" must not shuffle
    // it past "b" and "c" in the rendered list.
    const registry = freshTaskRegistry();
    const onEvent = vi.fn();

    emitCanonicalTaskSnapshot({ toolUseId: 't-a', name: 'TaskCreate', input: { taskId: 'a', subject: 'first' }, registry, onEvent });
    emitCanonicalTaskSnapshot({ toolUseId: 't-b', name: 'TaskCreate', input: { taskId: 'b', subject: 'second' }, registry, onEvent });
    emitCanonicalTaskSnapshot({ toolUseId: 't-c', name: 'TaskCreate', input: { taskId: 'c', subject: 'third' }, registry, onEvent });
    // Update the *first* task last — if update reordered it, "first" would
    // land at the end of the array below.
    emitCanonicalTaskSnapshot({ toolUseId: 't-a2', name: 'TaskUpdate', input: { taskId: 'a', status: 'completed' }, registry, onEvent });

    expect(onEvent).toHaveBeenCalledTimes(4);
    const lastSnapshot = onEvent.mock.calls.at(-1)![0] as ClaudeStreamEvent & { input: { todos: unknown[] } };
    expect(lastSnapshot.input.todos).toEqual([
      { content: 'first', status: 'completed' },
      { content: 'second', status: 'pending' },
      { content: 'third', status: 'pending' },
    ]);
  });
});

describe('isFileWriteToolUse', () => {
  it('returns false for a non-string name or non-record input', () => {
    expect(isFileWriteToolUse({ name: 42, input: {} })).toBe(false);
    expect(isFileWriteToolUse({ name: 'Write', input: 'not-a-record' })).toBe(false);
  });

  it('returns false for a tool name that does not write files', () => {
    expect(isFileWriteToolUse({ name: 'Read', input: { file_path: 'a.txt', content: 'x' } })).toBe(false);
  });

  it('returns true when the path has a recognized text-file extension', () => {
    expect(isFileWriteToolUse({ name: 'Write', input: { file_path: 'index.html' } })).toBe(true);
    expect(isFileWriteToolUse({ name: 'Edit', input: { path: 'styles.css' } })).toBe(true);
  });

  it('returns true for a write tool with a content or new_string field even without a recognized extension', () => {
    expect(isFileWriteToolUse({ name: 'write_file', input: { path: 'noext', content: 'hi' } })).toBe(true);
    expect(isFileWriteToolUse({ name: 'replace', input: { path: 'noext', new_string: 'hi' } })).toBe(true);
  });

  it('returns false for a write tool with no recognized extension and no content/new_string field', () => {
    expect(isFileWriteToolUse({ name: 'Write', input: { file_path: 'noext' } })).toBe(false);
  });
});

describe('fileWriteContent', () => {
  it('returns the content field when present', () => {
    expect(fileWriteContent({ input: { content: 'hello' } })).toBe('hello');
  });

  it('falls back to new_string when content is absent', () => {
    expect(fileWriteContent({ input: { new_string: 'hello' } })).toBe('hello');
  });

  it('returns null when neither field is a string', () => {
    expect(fileWriteContent({ input: {} })).toBeNull();
  });
});

describe('artifactOpenCandidateLength', () => {
  it('returns the length of the longest suffix that is a prefix of the open tag', () => {
    expect(artifactOpenCandidateLength({ text: 'hello <art', openTag: '<artifact' })).toBe(4);
    expect(artifactOpenCandidateLength({ text: 'hello <', openTag: '<artifact' })).toBe(1);
  });

  it('returns 0 when no suffix matches the open tag prefix', () => {
    expect(artifactOpenCandidateLength({ text: 'hello world', openTag: '<artifact' })).toBe(0);
  });

  it('matches a suffix one character short of the full open tag', () => {
    expect(artifactOpenCandidateLength({ text: 'x<artifac', openTag: '<artifact' })).toBe(8);
  });
});

describe('isRedundantWrittenArtifact', () => {
  const baseCtx = { recentWriteContents: [] as string[] };

  it('returns false when the candidate has no `>` or no closing tag', () => {
    expect(isRedundantWrittenArtifact({ candidate: '<artifact', ...baseCtx })).toBe(false);
    expect(isRedundantWrittenArtifact({ candidate: '<artifact>no close', ...baseCtx })).toBe(false);
  });

  it('returns true when the artifact body matches a recent write, after normalization', () => {
    const ctx = { ...baseCtx, recentWriteContents: ['hello world'] };
    expect(isRedundantWrittenArtifact({ candidate: '<artifact>hello world</artifact>', ...ctx })).toBe(true);
    // Normalization strips a BOM, normalizes CRLF, and trims surrounding whitespace/escaped-whitespace.
    expect(isRedundantWrittenArtifact({ candidate: '<artifact>\r\n  hello world  \r\n</artifact>', ...ctx })).toBe(true);
  });

  it('trims literal \\r and \\n escapes at either end of the body but keeps those inside it', () => {
    const ctx = { ...baseCtx, recentWriteContents: ['hello\\nworld'] };
    expect(isRedundantWrittenArtifact({ candidate: '<artifact>\uFEFF\\r\\n \\nhello\\nworld\\n\\r </artifact>', ...ctx })).toBe(true);
    expect(isRedundantWrittenArtifact({ candidate: '<artifact>hello\\nworld\\</artifact>', ...ctx })).toBe(false);
    // A body made only of padding normalizes to the empty string.
    expect(isRedundantWrittenArtifact({ candidate: '<artifact>\\n \\r\\n</artifact>', recentWriteContents: [''] })).toBe(true);
  });

  it('returns false when the artifact body does not match any recent write', () => {
    const ctx = { ...baseCtx, recentWriteContents: ['something else'] };
    expect(isRedundantWrittenArtifact({ candidate: '<artifact>hello world</artifact>', ...ctx })).toBe(false);
  });
});

describe('assistantText', () => {
  it('joins text blocks with a newline', () => {
    expect(assistantText({ content: [{ type: 'text', text: 'line one' }, { type: 'text', text: 'line two' }] })).toBe(
      'line one\nline two',
    );
  });

  it('skips non-record and non-text blocks', () => {
    expect(assistantText({ content: [null, 42, { type: 'thinking', thinking: 'nope' }, { type: 'text', text: 'kept' }] })).toBe(
      'kept',
    );
  });

  it('trims surrounding whitespace from the joined result', () => {
    expect(assistantText({ content: [{ type: 'text', text: '  padded  ' }] })).toBe('padded');
  });

  it('returns an empty string for content with no text blocks', () => {
    expect(assistantText({ content: [] })).toBe('');
  });
});

describe('isUnstreamedTextBlock', () => {
  it('returns true for a non-empty text block that has not already streamed', () => {
    expect(isUnstreamedTextBlock({ type: 'text', text: 'hi' }, { alreadyStreamed: false })).toBe(true);
  });

  it('returns false when alreadyStreamed is true', () => {
    expect(isUnstreamedTextBlock({ type: 'text', text: 'hi' }, { alreadyStreamed: true })).toBe(false);
  });

  it('returns false for a non-text block type', () => {
    expect(isUnstreamedTextBlock({ type: 'thinking', text: 'hi' }, { alreadyStreamed: false })).toBe(false);
  });

  it('returns false when text is missing or not a string', () => {
    expect(isUnstreamedTextBlock({ type: 'text' }, { alreadyStreamed: false })).toBe(false);
    expect(isUnstreamedTextBlock({ type: 'text', text: 42 }, { alreadyStreamed: false })).toBe(false);
  });

  it('returns false for an empty text string', () => {
    expect(isUnstreamedTextBlock({ type: 'text', text: '' }, { alreadyStreamed: false })).toBe(false);
  });
});

describe('isUnstreamedThinkingBlock', () => {
  it('returns true for a non-empty thinking block that has not already streamed', () => {
    expect(isUnstreamedThinkingBlock({ type: 'thinking', thinking: 'hmm' }, { alreadyStreamed: false })).toBe(true);
  });

  it('returns false when alreadyStreamed is true', () => {
    expect(isUnstreamedThinkingBlock({ type: 'thinking', thinking: 'hmm' }, { alreadyStreamed: true })).toBe(false);
  });

  it('returns false for a non-thinking block type', () => {
    expect(isUnstreamedThinkingBlock({ type: 'text', thinking: 'hmm' }, { alreadyStreamed: false })).toBe(false);
  });

  it('returns false when thinking is missing, not a string, or empty', () => {
    expect(isUnstreamedThinkingBlock({ type: 'thinking' }, { alreadyStreamed: false })).toBe(false);
    expect(isUnstreamedThinkingBlock({ type: 'thinking', thinking: 42 }, { alreadyStreamed: false })).toBe(false);
    expect(isUnstreamedThinkingBlock({ type: 'thinking', thinking: '' }, { alreadyStreamed: false })).toBe(false);
  });
});

describe('handleSystemMessage', () => {
  it('emits an initializing status for subtype init, defaulting model/sessionId to null', () => {
    const onEvent = vi.fn();
    handleSystemMessage({ obj: { type: 'system', subtype: 'init' }, onEvent });
    expect(onEvent).toHaveBeenCalledWith({ type: 'status', label: 'initializing', model: null, sessionId: null });
  });

  it('passes through model and session_id for subtype init', () => {
    const onEvent = vi.fn();
    handleSystemMessage({ obj: { type: 'system', subtype: 'init', model: 'claude-x', session_id: 's1' }, onEvent });
    expect(onEvent).toHaveBeenCalledWith({ type: 'status', label: 'initializing', model: 'claude-x', sessionId: 's1' });
  });

  it('emits a status event for subtype status, defaulting the label to working', () => {
    const onEvent = vi.fn();
    handleSystemMessage({ obj: { type: 'system', subtype: 'status' }, onEvent });
    expect(onEvent).toHaveBeenCalledWith({ type: 'status', label: 'working' });

    onEvent.mockClear();
    handleSystemMessage({ obj: { type: 'system', subtype: 'status', status: 'thinking' }, onEvent });
    expect(onEvent).toHaveBeenCalledWith({ type: 'status', label: 'thinking' });
  });

  it('does nothing for an unrecognized subtype', () => {
    const onEvent = vi.fn();
    handleSystemMessage({ obj: { type: 'system', subtype: 'other' }, onEvent });
    expect(onEvent).not.toHaveBeenCalled();
  });

  // The init frame Claude Code 2.1.286 really sent from the packaged desktop app on 2026-10-01 (run
  // e52afb36; local paths redacted). The bridge had timed out, and nothing downstream could tell,
  // because this handler dropped `mcp_servers`.
  it('reports each MCP server status from a real init frame whose jini bridge failed', () => {
    const line = readFileSync(new URL('./fixtures/claude-init-jini-bridge-failed.jsonl', import.meta.url), 'utf8');
    const onEvent = vi.fn();
    handleSystemMessage({ obj: JSON.parse(line) as Record<string, unknown>, onEvent });
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith({
      type: 'status',
      label: 'initializing',
      model: 'claude-opus-5-5',
      sessionId: 'ad315341-7b38-42cd-813f-1d9afdf0b287',
      mcpServers: [{ name: 'jini', status: 'failed' }],
    });
  });

  it('reports an empty server list as empty, and skips entries without a string name and status', () => {
    const onEvent = vi.fn();
    handleSystemMessage(
      { obj: { type: 'system', subtype: 'init', mcp_servers: [{ name: 'jini' }, 'jini', { name: 'x', status: 'connected' }] },
      onEvent },
    );
    expect(onEvent).toHaveBeenCalledWith({
      type: 'status',
      label: 'initializing',
      model: null,
      sessionId: null,
      mcpServers: [{ name: 'x', status: 'connected' }],
    });

    onEvent.mockClear();
    handleSystemMessage({ obj: { type: 'system', subtype: 'init', mcp_servers: [] }, onEvent });
    expect(onEvent).toHaveBeenCalledWith({ type: 'status', label: 'initializing', model: null, sessionId: null, mcpServers: [] });
  });
});

describe('stringifyToolResult', () => {
  it('returns a string content as-is', () => {
    expect(stringifyToolResult({ content: 'hello' })).toBe('hello');
  });

  it('joins an array of blocks, extracting text from text blocks and JSON-stringifying the rest', () => {
    expect(stringifyToolResult({ content: [{ type: 'text', text: 'line one' }, { type: 'image', data: 'xyz' }] })).toBe(
      `line one\n${JSON.stringify({ type: 'image', data: 'xyz' })}`,
    );
  });

  it('JSON-stringifies a non-string, non-array content value', () => {
    expect(stringifyToolResult({ content: { code: 1 } })).toBe(JSON.stringify({ code: 1 }));
  });
});

describe('handleUserMessage', () => {
  it('does nothing when message is not a record or content is not an array', () => {
    const onEvent = vi.fn();
    handleUserMessage({ obj: {}, onEvent });
    handleUserMessage({ obj: { message: 'not-a-record' }, onEvent });
    handleUserMessage({ obj: { message: { content: 'not-an-array' } }, onEvent });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('skips non-record and non-tool_result content blocks', () => {
    const onEvent = vi.fn();
    handleUserMessage({ obj: { message: { content: [null, { type: 'text', text: 'ignored' }] } }, onEvent });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('emits a tool_result event, defaulting isError to false when is_error is absent', () => {
    const onEvent = vi.fn();
    handleUserMessage(
      { obj: { message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
      onEvent },
    );
    expect(onEvent).toHaveBeenCalledWith({ type: 'tool_result', toolUseId: 't1', content: 'ok', isError: false });
  });
});

describe('applyInputJsonDelta', () => {
  it('does nothing when state is undefined', () => {
    const onEvent = vi.fn();
    expect(() => applyInputJsonDelta({ state: undefined, partialJson: '{}', onEvent })).not.toThrow();
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('does nothing when state.type is not tool_use', () => {
    const onEvent = vi.fn();
    const state = { type: 'text', input: '' };
    applyInputJsonDelta({ state, partialJson: 'x', onEvent });
    expect(state.input).toBe('');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('appends partialJson to state.input and emits tool_input_delta when id and name are strings', () => {
    const onEvent = vi.fn();
    const state = { type: 'tool_use', id: 'id1', name: 'Write', input: '{"a":' };
    applyInputJsonDelta({ state, partialJson: '1}', onEvent });
    expect(state.input).toBe('{"a":1}');
    expect(onEvent).toHaveBeenCalledWith({ type: 'tool_input_delta', id: 'id1', name: 'Write', delta: '1}' });
  });

  it('still appends to state.input but does not emit when id or name is missing', () => {
    const onEvent = vi.fn();
    const state = { type: 'tool_use', input: '' };
    applyInputJsonDelta({ state, partialJson: 'x', onEvent });
    expect(state.input).toBe('x');
    expect(onEvent).not.toHaveBeenCalled();
  });
});

describe('emitAssistantErrorIfPresent', () => {
  it('does nothing when error is not a string', () => {
    const onEvent = vi.fn();
    emitAssistantErrorIfPresent({ obj: {}, content: [], onEvent });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('does nothing when error is an empty or whitespace-only string', () => {
    const onEvent = vi.fn();
    emitAssistantErrorIfPresent({ obj: { error: '   ' }, content: [], onEvent });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('emits an error event using assistantText(content) as the message when available', () => {
    const onEvent = vi.fn();
    emitAssistantErrorIfPresent({ obj: { error: 'boom' }, content: [{ type: 'text', text: 'context' }], onEvent });
    expect(onEvent).toHaveBeenCalledWith({ type: 'error', message: 'context', messageIsOutput: true, code: 'boom' });
  });

  it('falls back to the raw error string as the message when assistantText(content) is empty', () => {
    const onEvent = vi.fn();
    emitAssistantErrorIfPresent({ obj: { error: 'boom' }, content: [], onEvent });
    expect(onEvent).toHaveBeenCalledWith({ type: 'error', message: 'boom', code: 'boom' });
  });
});

describe('failed results and limit reset time', () => {
  const limitText = "You've hit your weekly limit";
  const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_900_000_000 } };
  const errorsOf = (events: Record<string, unknown>[]) => events.filter(event => event.type === 'error');

  it("reports a failed result's own text with the reset time", () => {
    const events = run([rejected, { type: 'result', subtype: 'success', is_error: true, result: limitText }]);
    expect(errorsOf(events)).toEqual([{ type: 'error', message: limitText, code: 'RATE_LIMITED', resetsAtMs: 1_900_000_000_000 }]);
  });

  it('reports the failure once when the assistant frame already did', () => {
    const events = run([
      { type: 'assistant', error: 'rate_limit', message: { id: 'm1', content: [{ type: 'text', text: 'Claude AI usage limit reached|1900000000' }] } },
      { type: 'result', subtype: 'success', is_error: true, result: limitText },
    ]);
    expect(errorsOf(events)).toEqual([{ type: 'error', message: 'Claude AI usage limit reached|1900000000', messageIsOutput: true, code: 'rate_limit', resetsAtMs: 1_900_000_000_000 }]);
  });

  it('adds no error to a successful or user-stopped result', () => {
    const events = run([
      { type: 'result', subtype: 'success', is_error: false, result: 'done' },
      { type: 'result', is_error: true, terminal_reason: 'aborted_streaming', result: 'stopped' },
      { type: 'result', is_error: true, stop_reason: 'tool_use', terminal_reason: 'aborted_tools', result: 'stopped' },
    ]);
    expect(errorsOf(events)).toEqual([]);
  });
});

it('leaves a subagent call out of the reply\'s context size', () => {
  const events: unknown[] = [];
  const handler = createClaudeStreamHandler({ onEvent: (event) => events.push(event) });
  const call = (id: string, input: number, parent: string | null) => handler.feed({ chunk: `${JSON.stringify({
    type: 'assistant', parent_tool_use_id: parent, message: { id, content: [], usage: { input_tokens: input } },
  })}\n` });
  call('main', 50, null);
  call('sub', 900, 'toolu_1');
  handler.feed({ chunk: `${JSON.stringify({ type: 'result', stop_reason: 'end_turn' })}\n` });
  expect(events).toContainEqual(expect.objectContaining({ type: 'usage', lastCallInputTokens: 50 }));
});

it('attributes interleaved usage deltas to the active message in each stream', () => {
  const start = (id: string, input_tokens: number, parent_tool_use_id: string | null) => ({
    type: 'stream_event', parent_tool_use_id, event: { type: 'message_start', message: { id, usage: { input_tokens } } },
  });
  const delta = (output_tokens: number, parent_tool_use_id: string | null) => ({
    type: 'stream_event', parent_tool_use_id, event: { type: 'message_delta', usage: { output_tokens } },
  });
  const events = run([
    start('main', 400, null), start('child', 240_000, 'tool-1'), start('child', 600, 'tool-2'),
    delta(5, null), delta(7, 'tool-1'), delta(11, 'tool-2'), { type: 'result', stop_reason: 'end_turn' },
  ]);
  expect(events).toContainEqual(expect.objectContaining({
    type: 'usage', lastCallInputTokens: 400, usage: { input_tokens: 241_000, output_tokens: 23 },
  }));
});
