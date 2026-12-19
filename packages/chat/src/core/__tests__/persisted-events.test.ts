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

/** A JSONL line as the runtime's over-long fallback delivers it: exact-size chunks plus a tail. */
const chunked = (line: string): AgentEvent[] =>
  Array.from({ length: Math.ceil(line.length / RAW_CHUNK_CHARS) }, (_, index) => raw(line.slice(index * RAW_CHUNK_CHARS, (index + 1) * RAW_CHUNK_CHARS)));
const png = 'iVBORw0KGgo'.repeat(9_000);
const mcpFrame = (type: string, id: string, extra: Record<string, unknown> = {}) => JSON.stringify({ type, item: { id, type: 'mcp_tool_call',
  server: 'playwright', tool: 'browser_take_screenshot', arguments: { fullPage: true }, status: 'completed',
  result: { content: [{ type: 'text', text: 'shot taken' }, { type: 'image', mimeType: 'image/png', data: png }] }, ...extra } });
const use = (id: string): AgentEvent => ({ kind: 'tool_use', id, name: 'mcp__playwright__browser_take_screenshot', input: { fullPage: true } });
const useNamed = (id: string, name: string): AgentEvent => ({ kind: 'tool_use', id, name, input: {} });
const result = (toolUseId: string): AgentEvent => ({ kind: 'tool_result', toolUseId, content: 'shot taken', isError: false });
const markerOf = (events: readonly AgentEvent[]) => lines(events).find(line => typeof line === 'string' && line.startsWith(RAW_CHUNKS_DROPPED_MARKER));

describe('persistedEvents: chunk runs', () => {
  it('drops a completed frame whose tool_result is stored, naming the item, tool and bytes', () => {
    const frame = mcpFrame('item.completed', 'call_1');
    const parts = chunked(frame);
    expect(parts.length).toBeGreaterThan(1);
    const out = persistedEvents([text('a'), use('call_1'), ...parts, result('call_1'), text('b')]);
    expect(lines(out)).toEqual(['text', 'tool_use', expect.any(String), 'tool_result', 'text']);
    expect(markerOf(out)).toBe(`${RAW_CHUNKS_DROPPED_MARKER} ${parts.length} raw events, ${frame.length} bytes of over-long provider output; `
      + 'item.completed mcp__playwright__browser_take_screenshot call_1: tool_result already stored]');
    expect(persistedEvents(out)).toBe(out);
  });

  it('drops a started frame whose tool_use is stored', () => {
    const out = persistedEvents([use('call_2'), ...chunked(mcpFrame('item.started', 'call_2'))]);
    expect(markerOf(out)).toContain('item.started mcp__playwright__browser_take_screenshot call_2: tool_use already stored]');
    expect(out).toHaveLength(2);
  });

  it('rebuilds the tool events from a run that is their only copy, images in media', () => {
    const out = persistedEvents([text('a'), ...chunked(mcpFrame('item.completed', 'call_3')), text('b')]);
    expect(markerOf(out)).toContain('item.completed mcp__playwright__browser_take_screenshot call_3: tool_result rebuilt from this frame]');
    expect(out.slice(2, 4)).toEqual([
      { kind: 'tool_use', id: 'call_3', name: 'mcp__playwright__browser_take_screenshot', input: { fullPage: true } },
      { kind: 'tool_result', toolUseId: 'call_3', content: 'shot taken', isError: false, media: [{ type: 'image', mimeType: 'image/png', data: png }] },
    ]);
    expect(persistedEvents(out)).toBe(out);
    const failed = persistedEvents(chunked(mcpFrame('item.completed', 'call_4', { status: 'failed', error: { message: 'denied' } })));
    expect(failed.find(event => event.kind === 'tool_result')).toMatchObject({ toolUseId: 'call_4', content: 'denied', isError: true });
  });

  it('keeps a run untouched when it does not parse, is still growing, or holds the only copy of other content', () => {
    const garbage = [chunk(), chunk('b'), raw('tail"}}'), text('b')];
    expect(persistedEvents(garbage)).toBe(garbage);
    const growing = chunked(mcpFrame('item.completed', 'call_5')).slice(0, -1);
    expect(persistedEvents(growing)).toBe(growing);
    const message = chunked(JSON.stringify({ type: 'item.completed', item: { id: 'msg_1', type: 'agent_message', text: 'm'.repeat(70_000) } }));
    expect(persistedEvents(message)).toBe(message);
  });

  it('counts chunk size in UTF-16 units, so a non-BMP character split across chunks still reassembles', () => {
    const small = { result: { content: [{ type: 'text', text: 'shot taken' }] } };
    const padded = (fill: number) => mcpFrame('item.completed', 'call_6', { ...small, note: `${'n'.repeat(fill)}\u{1F600}${'m'.repeat(100)}` });
    const base = padded(0).indexOf('\u{1F600}');
    // Put the surrogate pair across the first chunk boundary.
    const frame = padded(RAW_CHUNK_CHARS - 1 - base);
    expect(frame.indexOf('\u{1F600}')).toBe(RAW_CHUNK_CHARS - 1);
    const parts = chunked(frame);
    expect((parts[0] as { line: string }).line.length).toBe(RAW_CHUNK_CHARS);
    const out = persistedEvents([use('call_6'), ...parts, result('call_6')]);
    expect(markerOf(out)).toContain(`${Buffer.byteLength(frame)} bytes`);
    expect(markerOf(out)).toContain('call_6: tool_result already stored]');
  });

  it('continues a run past non-raw events between its chunks, keeping those events', () => {
    const [first, ...rest] = chunked(mcpFrame('item.completed', 'call_7'));
    const between = text('meanwhile');
    const out = persistedEvents([use('call_7'), first!, between, ...rest, result('call_7')]);
    expect(lines(out)).toEqual(['tool_use', expect.stringContaining('call_7: tool_result already stored'), 'text', 'tool_result']);
  });

  it('matches every JSONL line of a run that holds more than one', () => {
    const out = persistedEvents([use('call_8'), ...chunked(`${mcpFrame('item.started', 'call_8')}\n${mcpFrame('item.completed', 'call_8')}`), result('call_8')]);
    expect(markerOf(out)).toContain('item.started mcp__playwright__browser_take_screenshot call_8: tool_use already stored; '
      + 'item.completed mcp__playwright__browser_take_screenshot call_8: tool_result already stored]');
    expect(lines(out).filter(line => line === 'raw' || (typeof line === 'string' && line.startsWith(RAW_CHUNKS_DROPPED_MARKER)))).toHaveLength(1);
  });

  it('takes a line of an exact multiple of the chunk size as a run with no tail, keeping the next raw line', () => {
    const short = mcpFrame('item.completed', 'call_9');
    const frame = mcpFrame('item.completed', 'call_9', { pad: 'p'.repeat(2 * RAW_CHUNK_CHARS - short.length - 9) });
    expect(frame.length).toBe(2 * RAW_CHUNK_CHARS);
    const next = raw('{"type":"turn.completed"}');
    const out = persistedEvents([use('call_9'), ...chunked(frame), next, result('call_9')]);
    expect(lines(out)).toEqual(['tool_use', expect.stringContaining('2 raw events'), '{"type":"turn.completed"}', 'tool_result']);
  });

  it('never counts another attempt\'s call with the same item id as a stored copy', () => {
    // Codex item ids are per-process counters: attempt 2's item_5 is a new call, here a files.write
    // whose only copy is its chunked item.started frame.
    const started = JSON.stringify({ type: 'item.started', item: { id: 'item_5', type: 'mcp_tool_call', server: 'jini', tool: 'files.write',
      arguments: { path: 'a.html', content: 'w'.repeat(70_000) } } });
    const attempt1 = [use('item_5'), result('item_5'), { kind: 'status', code: 'run_recovering', label: 'Continuing…' } as AgentEvent];
    const out = persistedEvents([...attempt1, ...chunked(started)]);
    expect(markerOf(out)).toContain('item.started mcp__jini__files.write item_5: tool_use rebuilt from this frame]');
    const rebuilt = out.filter(event => event.kind === 'tool_use').at(-1) as Extract<AgentEvent, { kind: 'tool_use' }>;
    expect(rebuilt).toMatchObject({ id: 'item_5', name: 'mcp__jini__files.write' });
    expect(JSON.stringify(rebuilt.input)).toContain('a.html');
    // The same id with another tool's name in the same attempt is no copy either.
    const other = persistedEvents([useNamed('item_5', 'mcp__jini__files.read'), ...chunked(started)]);
    expect(markerOf(other)).toContain('tool_use rebuilt from this frame]');
    // A non-MCP frame with an id match in another attempt only cannot be rebuilt, so it is kept whole.
    const command = JSON.stringify({ type: 'item.started', item: { id: 'item_5', type: 'command_execution', command: 'c'.repeat(70_000) } });
    const kept = persistedEvents([useNamed('item_5', 'Bash'), attempt1[2]!, ...chunked(command)]);
    expect(markerOf(kept)).toBeUndefined();
    expect(lines(kept).filter(line => typeof line === 'string' && line.length === RAW_CHUNK_CHARS)).toHaveLength(1);
    // In its own attempt, the same Bash call's stored tool_use is a copy.
    expect(markerOf(persistedEvents([useNamed('item_5', 'Bash'), ...chunked(command)]))).toContain('item.started Bash item_5: tool_use already stored]');
  });

  it('sanitizes a rebuilt failure\'s text as the Codex parser does', () => {
    const failed = persistedEvents(chunked(mcpFrame('item.completed', 'call_10', { status: 'failed', error: { message: '\u001b[31mdenied\u001b[0m' } })));
    const result = failed.find(event => event.kind === 'tool_result') as Extract<AgentEvent, { kind: 'tool_result' }>;
    expect(result).toMatchObject({ isError: true, content: 'denied' });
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
    const big = raw('z'.repeat(9_000));
    const events = [text('a'), ...chunked(mcpFrame('item.completed', 'call_s')), result('call_s'), big];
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
