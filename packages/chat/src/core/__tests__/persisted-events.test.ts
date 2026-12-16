import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import {
  PERSISTED_INPUT_STRING_CHARS, PERSISTED_RAW_LINE_CHARS, PERSISTED_TOOL_INPUT_CHARS, RAW_CHUNK_CHARS,
  RAW_CHUNKS_DROPPED_MARKER, TRUNCATED_MARKER, persistedEvent, persistedEvents, persistedToolInput, toolInputIdentity,
} from '../persisted-events.js';
import { hasUnknownToolCall } from '../durable-runs/continuation.js';

const raw = (line: string): AgentEvent => ({ kind: 'raw', line });
const chunk = (fill = 'a') => raw(fill.repeat(RAW_CHUNK_CHARS));
const text = (value: string): AgentEvent => ({ kind: 'text', text: value });
const lines = (events: readonly AgentEvent[]) => events.map(event => (event.kind === 'raw' ? event.line : event.kind));

describe('persistedEvents: chunk runs', () => {
  it('drops a run of exact-size chunks plus its tail, leaving one marker with the sizes', () => {
    const out = persistedEvents([text('a'), chunk(), chunk('b'), raw('tail"}}'), text('b')]);
    expect(out).toHaveLength(3);
    const marker = out[1] as Extract<AgentEvent, { kind: 'raw' }>;
    expect(marker.line.startsWith(RAW_CHUNKS_DROPPED_MARKER)).toBe(true);
    expect(marker.line).toContain(`3 events, ${2 * RAW_CHUNK_CHARS + 7} characters`);
    expect(out[2]).toEqual(text('b'));
  });

  it('never takes a short raw line for a tail unless it directly follows a chunk', () => {
    const before = raw('{"type":"turn.started"}');
    const after = raw('{"type":"item.updated"}');
    const out = persistedEvents([before, chunk(), raw('tail'), after]);
    expect(lines(out)).toEqual([before.kind === 'raw' && before.line, expect.stringContaining(RAW_CHUNKS_DROPPED_MARKER), after.kind === 'raw' && after.line]);
    // A non-raw event ends a run with no tail, and the raw line after it is kept.
    const result: AgentEvent = { kind: 'tool_result', toolUseId: 't', content: 'ok', isError: false };
    const kept = persistedEvents([chunk(), result, after]);
    expect(kept.slice(1)).toEqual([result, after]);
    expect((kept[0] as { line: string }).line).toContain(`1 events, ${RAW_CHUNK_CHARS} characters`);
  });

  it('keeps a raw line one character shorter or longer than a chunk as an ordinary (cut) line', () => {
    for (const length of [RAW_CHUNK_CHARS - 1, RAW_CHUNK_CHARS + 1]) {
      const [only] = persistedEvents([raw('x'.repeat(length)), raw('next')]) as [Extract<AgentEvent, { kind: 'raw' }>];
      expect(only.line).toContain(`kept ${PERSISTED_RAW_LINE_CHARS} of ${length} characters (${length} bytes)]`);
    }
  });
});

describe('persistedEvents: raw lines and tool inputs', () => {
  it('cuts a raw line over the limit with the original characters and UTF-8 bytes, once', () => {
    const line = 'é'.repeat(PERSISTED_RAW_LINE_CHARS + 10);
    const [cut] = persistedEvents([raw(line)]) as [Extract<AgentEvent, { kind: 'raw' }>];
    expect(cut.line).toBe(`${'é'.repeat(PERSISTED_RAW_LINE_CHARS)}${TRUNCATED_MARKER} kept ${PERSISTED_RAW_LINE_CHARS} of ${line.length} characters (${2 * line.length} bytes)]`);
    expect(persistedEvents([cut])[0]).toBe(cut);
    const atLimit = raw('r'.repeat(PERSISTED_RAW_LINE_CHARS));
    expect(persistedEvents([atLimit])[0]).toBe(atLimit);
  });

  it('cuts long strings of an over-limit input and keeps its shape (a delegated toolId)', () => {
    const code = 'x'.repeat(6_000_000);
    const use: AgentEvent = { kind: 'tool_use', id: 't1', name: 'mcp__jini__execute_delegated_tool',
      input: { toolId: 'page.patch', input: { code, flag: true } }, bridgeCall: { name: 'page.patch', input: { code, flag: true } } };
    const out = persistedEvent(use) as Extract<AgentEvent, { kind: 'tool_use' }>;
    const expected = { toolId: 'page.patch', input: { code: `${'x'.repeat(PERSISTED_INPUT_STRING_CHARS)}${TRUNCATED_MARKER} kept ${PERSISTED_INPUT_STRING_CHARS} of 6000000 characters (6000000 bytes)]`, flag: true } };
    expect(out.input).toEqual(expected);
    expect(out.bridgeCall).toEqual({ name: 'page.patch', input: expected.input });
    expect(JSON.stringify(out).length).toBeLessThan(2 * PERSISTED_TOOL_INPUT_CHARS);
    expect(persistedEvent(out)).toBe(out);
  });

  it('keeps an input within the limit untouched, long strings included', () => {
    const input = { code: 'y'.repeat(PERSISTED_TOOL_INPUT_CHARS - 20) };
    expect(persistedToolInput(input)).toBe(input);
  });

  it('replaces an input still over the limit after string cuts with a sized stand-in', () => {
    const input = { items: Array.from({ length: 20_000 }, (_, index) => `item-${index}`) };
    const standIn = persistedToolInput(input) as { jiniTruncated: Record<string, unknown>; preview: string };
    const canonical = JSON.stringify(input);
    expect(standIn.jiniTruncated).toEqual({ reason: 'tool input over the persisted limit', originalChars: canonical.length,
      originalBytes: canonical.length, keptChars: PERSISTED_TOOL_INPUT_CHARS });
    expect(standIn.preview).toBe(canonical.slice(0, PERSISTED_TOOL_INPUT_CHARS));
    expect(persistedToolInput(standIn)).toBe(standIn);
  });
});

describe('persistedEvents: stability for checkpoint deltas', () => {
  it('returns the same array when nothing changes, and the same objects on every call', () => {
    const plain = [text('a'), raw('short'), { kind: 'tool_use', id: 't', name: 'n', input: { a: 1 } } as AgentEvent];
    expect(persistedEvents(plain)).toBe(plain);
    const first = chunk(), big = raw('z'.repeat(9_000));
    const events = [text('a'), first, raw('tail'), big];
    const once = persistedEvents(events);
    const again = persistedEvents([...events, text('more')]);
    expect(again.slice(0, once.length).every((event, index) => event === once[index])).toBe(true);
    expect(persistedEvents(once)).toBe(once);
  });
});

describe('durable tool guard over persisted inputs', () => {
  it('still recognizes an unsettled call whose saved input was cut', () => {
    const input = { selector: '#main', html: '<p>'.repeat(40_000) };
    const saved = persistedEvent({ kind: 'tool_use', id: 't1', name: 'page.patch', input });
    expect(saved).not.toEqual({ kind: 'tool_use', id: 't1', name: 'page.patch', input });
    expect(toolInputIdentity((saved as { input: unknown }).input)).toBe(toolInputIdentity(input));
    expect(hasUnknownToolCall({ events: [saved], toolId: 'page.patch', input: { html: input.html, selector: '#main' } }, {})).toBe(true);
    expect(hasUnknownToolCall({ events: [saved], toolId: 'page.patch', input: { selector: '#other', html: input.html } }, {})).toBe(false);
  });
});
