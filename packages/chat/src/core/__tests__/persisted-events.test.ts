import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import {
  PERSISTED_INPUT_STRING_CHARS, PERSISTED_RAW_LINE_CHARS, PERSISTED_TOOL_INPUT_CHARS, RAW_CHUNK_CHARS,
  RAW_CHUNKS_DROPPED_MARKER, TRUNCATED_INPUT_KEY, TRUNCATED_MARKER, canonicalJson, isCutToolInput, persistedEvent, persistedEvents, persistedToolInput, toolInputIdentity,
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
    const standIn = persistedToolInput(input) as Record<string, unknown>;
    const canonical = JSON.stringify(input);
    expect(standIn).toEqual({ [TRUNCATED_INPUT_KEY]: 1, reason: 'tool input over the persisted limit',
      inputSha256: createHash('sha256').update(canonical).digest('hex'), originalChars: canonical.length,
      originalBytes: canonical.length, keptChars: PERSISTED_TOOL_INPUT_CHARS, preview: canonical.slice(0, PERSISTED_TOOL_INPUT_CHARS) });
    expect(persistedToolInput(standIn)).toBe(standIn);
  });

  it('keeps a delegated call\'s toolId and a sha256 of the full non-ASCII input in the stand-in', () => {
    const input = { toolId: 'files.write', input: { files: Array.from({ length: 30 }, (_, index) => ({ path: `f${index}`, content: '\u00e9\u{1F600}'.repeat(1_300) })) } };
    const standIn = persistedToolInput(input) as Record<string, unknown>;
    const canonical = canonicalJson(input);
    expect(standIn).toMatchObject({ [TRUNCATED_INPUT_KEY]: 1, toolId: 'files.write', originalChars: canonical.length,
      originalBytes: Buffer.byteLength(canonical), inputSha256: createHash('sha256').update(canonical).digest('hex') });
  });

  it('does not take a real input with preview or truncation fields for a stand-in', () => {
    const input = { jiniTruncated: { reason: 'mine' }, preview: 'p', body: 'q'.repeat(PERSISTED_TOOL_INPUT_CHARS) };
    expect(isCutToolInput(input)).toBe(false);
    expect(persistedToolInput(input)).not.toBe(input);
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
  // A cut saved input no longer proves which input ran, so the guard fails closed: any call to the
  // same tool is an unknown repeat. Before this, a different short field let a call through even
  // though the cut tail could have differed (or matched) too.
  it('treats an unsettled call whose saved strings were cut as matching any call to that tool', () => {
    const input = { selector: '#main', html: '<p>'.repeat(40_000) };
    const saved = persistedEvent({ kind: 'tool_use', id: 't1', name: 'page.patch', input });
    expect(saved).not.toEqual({ kind: 'tool_use', id: 't1', name: 'page.patch', input });
    expect(toolInputIdentity((saved as { input: unknown }).input)).toBe(toolInputIdentity(input));
    expect(hasUnknownToolCall({ events: [saved], toolId: 'page.patch', input: { html: input.html, selector: '#main' } }, {})).toBe(true);
    expect(hasUnknownToolCall({ events: [saved], toolId: 'page.patch', input: { selector: '#other', html: input.html } }, {})).toBe(true);
    expect(hasUnknownToolCall({ events: [saved], toolId: 'page.delete', input }, {})).toBe(false);
  });

  // Each string is under the per-string cut, so only the stand-in can bring these under the limit.
  // A stand-in once compared by its preview let a different repeat run as if it were new.
  const files = (fill: string) => Array.from({ length: 30 }, (_, index) => ({ path: `src/f${index}.ts`, content: fill.repeat(4_000) }));
  const rows = (fill: string) => Array.from({ length: 30 }, (_, index) => ({ id: index, body: fill.repeat(4_000) }));

  it('blocks a repeat of a delegated files.write whose saved input became a stand-in', () => {
    const saved = persistedEvent({ kind: 'tool_use', id: 'w1', name: 'mcp__jini__execute_delegated_tool', input: { toolId: 'files.write', input: { files: files('a') } } });
    expect(isCutToolInput((saved as { input: unknown }).input)).toBe(true);
    for (const fill of ['a', 'b']) expect(hasUnknownToolCall({ events: [saved], toolId: 'files.write', input: { files: files(fill) } }, {})).toBe(true);
    expect(hasUnknownToolCall({ events: [saved], toolId: 'files.delete', input: { files: files('a') } }, {})).toBe(false);
    expect(hasUnknownToolCall({ events: [saved, { kind: 'tool_result', toolUseId: 'w1', content: 'ok', isError: false }], toolId: 'files.write', input: { files: files('a') } }, {})).toBe(false);
  });

  it('blocks a repeat of a direct db.insert whose saved input became a stand-in', () => {
    const saved = persistedEvent({ kind: 'tool_use', id: 'i1', name: 'db.insert', input: { table: 'posts', rows: rows('a') } });
    expect(isCutToolInput((saved as { input: unknown }).input)).toBe(true);
    for (const fill of ['a', 'b']) expect(hasUnknownToolCall({ events: [saved], toolId: 'db.insert', input: { table: 'posts', rows: rows(fill) } }, {})).toBe(true);
    expect(hasUnknownToolCall({ events: [saved], toolId: 'db.update', input: { table: 'posts', rows: rows('a') } }, {})).toBe(false);
  });
});
