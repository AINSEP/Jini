import { describe, expect, it } from 'vitest';
import { createToolResultDiagnosticProjection, DEFAULT_DIAGNOSTIC_LINE_MAX_CHARS, projectDiagnosticFrame, sliceWholeChars, sliceWholeTail } from '../tool-result-diagnostics.js';
import { MAX_STREAM_LINE_CHARS } from '@jini-ai/agent-runtime/stream-line-limit';

// F1 fix wave (Stryker L8 §3/§4 tool-result-diagnostics.ts 63 %: the image guards mirror
// delegated-result-correlation's). Recognized images are summarized; every malformed shape is
// left byte-identical (never partially redacted, never thrown).
const project = (value: unknown) => projectDiagnosticFrame({ line: JSON.stringify(value) });

describe('projectDiagnosticFrame — F1 image recognition', () => {
  it('summarizes a {mimeType,data} image', () => {
    expect(JSON.parse(project({ type: 'image', mimeType: 'image/png', data: 'AAAA' }))).toEqual({ type: 'image', mimeType: 'image/png', data: '[image image/png; 4 base64 characters]' });
  });
  it('summarizes a base64 source image, keeping the other source fields', () => {
    expect(JSON.parse(project({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBBBB' } }))).toEqual({
      type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '[image image/jpeg; 6 base64 characters]' },
    });
  });
  it.each([
    ['non-image type', { type: 'text', mimeType: 'image/png', data: 'AAAA' }],
    ['numeric data, no source', { type: 'image', mimeType: 'image/png', data: 7 }],
    ['numeric mimeType, no source', { type: 'image', mimeType: 7, data: 'AAAA' }],
    ['null source', { type: 'image', source: null }],
    ['string source', { type: 'image', source: 'AAAA' }],
    ['url source', { type: 'image', source: { type: 'url', media_type: 'image/png', data: 'AAAA' } }],
    ['numeric source data', { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 1 } }],
    ['numeric source media_type', { type: 'image', source: { type: 'base64', media_type: 1, data: 'AAAA' } }],
  ])('%s is left unchanged', (_l, value) => {
    expect(JSON.parse(project(value))).toEqual(value);
  });
  it('recurses into nested arrays and JSON-encoded `content` strings', () => {
    const inner = JSON.stringify([{ type: 'image', mimeType: 'image/png', data: 'AA' }]);
    expect(JSON.parse(project({ message: { content: inner }, list: [{ type: 'image', mimeType: 'image/gif', data: 'A' }] }))).toEqual({
      message: { content: JSON.stringify([{ type: 'image', mimeType: 'image/png', data: '[image image/png; 2 base64 characters]' }]) },
      list: [{ type: 'image', mimeType: 'image/gif', data: '[image image/gif; 1 base64 characters]' }],
    });
  });
  it('non-JSON lines pass through byte-identical; a line over the limit is replaced by the notice', () => {
    expect(projectDiagnosticFrame({ line: 'plain text {' })).toBe('plain text {');
    expect(projectDiagnosticFrame({ line: '12345' }, { maxFrameChars: 5 })).toBe('12345');
    expect(projectDiagnosticFrame({ line: '123456' }, { maxFrameChars: 5 })).toBe('[jini] agent output line of 6 characters exceeded the 5-character diagnostic line limit; its text is not kept in the run log');
  });
});

describe('createToolResultDiagnosticProjection — F1 framing', () => {
  it.each([[0], [1.5], [Number.NaN], [-3]])('refuses maxFrameChars=%s', (maxFrameChars) => {
    expect(() => createToolResultDiagnosticProjection({}, { maxFrameChars })).toThrow(new Error('diagnostic frame limit must be a positive integer'));
  });
  it('joins a frame split across chunks, emits each completed line with its newline, flushes the tail', () => {
    const p = createToolResultDiagnosticProjection({});
    expect(p.feed({ chunk: '{"type":"image","mimeType":"image/png",' })).toBe('');
    expect(p.feed({ chunk: '"data":"AAAA"}\nnext' })).toBe('{"type":"image","mimeType":"image/png","data":"[image image/png; 4 base64 characters]"}\n');
    expect(p.flush({})).toBe('next');
    expect(p.flush({})).toBe('');
  });
  it('a frame of exactly the limit passes; limit+1 across chunks is dropped through its newline, then framing resumes', () => {
    const p = createToolResultDiagnosticProjection({}, { maxFrameChars: 4 });
    expect(p.feed({ chunk: 'abcd\n' })).toBe('abcd\n');
    expect(p.feed({ chunk: 'abc' })).toBe('');
    expect(p.feed({ chunk: 'de' })).toBe('');
    expect(p.feed({ chunk: 'fg\nok\n' })).toBe('[jini] agent output line of 7 characters exceeded the 4-character diagnostic line limit; its text is not kept in the run log\nok\n');
  });
  it('flush while dropping reports the notice once', () => {
    const p = createToolResultDiagnosticProjection({}, { maxFrameChars: 2 });
    p.feed({ chunk: 'abc' });
    expect(p.flush({})).toBe('[jini] agent output line of 3 characters exceeded the 2-character diagnostic line limit; its text is not kept in the run log');
    expect(p.flush({})).toBe('');
  });
  it('an empty line is still a completed (empty) frame', () => {
    expect(createToolResultDiagnosticProjection({}).feed({ chunk: '\n\n' })).toBe('\n\n');
  });
});

describe('projectDiagnosticFrame — F1 re-score kills', () => {
  it('a null-source image does not abort projection of a sibling valid image in the same frame', () => {
    const frame = { blocks: [{ type: 'image', source: null }, { type: 'image', mimeType: 'image/png', data: 'AAA' }] };
    expect(JSON.parse(project(frame))).toEqual({ blocks: [{ type: 'image', source: null }, { type: 'image', mimeType: 'image/png', data: '[image image/png; 3 base64 characters]' }] });
  });
  it('a JSON-looking string under a key other than `content` is left verbatim', () => {
    const inner = JSON.stringify({ type: 'image', mimeType: 'image/png', data: 'AA' });
    expect(JSON.parse(project({ text: inner }))).toEqual({ text: inner });
  });
  it('maxFrameChars=1 is a valid limit', () => {
    expect(createToolResultDiagnosticProjection({}, { maxFrameChars: 1 }).feed({ chunk: 'a\n' })).toBe('a\n');
  });
});

// The notice now names the dropped size (the three assertions above changed from a fixed string
// for that reason). Every structured run passes its stdout and raw lines through this projection,
// so these pin what it keeps and what it bounds.
describe('projectDiagnosticFrame — bounded strings', () => {
  const long = (char: string, length: number) => char.repeat(length);
  it('summarizes a pure-base64 string of 1024+ characters under any key, and leaves a shorter one', () => {
    expect(JSON.parse(project({ blob: long('A', 1024), short: long('A', 1023) }))).toEqual({ blob: '[base64 data; 1024 characters]', short: long('A', 1023) });
  });
  it('summarizes a data URL whatever its length', () => {
    expect(JSON.parse(project({ src: 'data:image/png;base64,AAAA' }))).toEqual({ src: '[data URL image/png; 26 characters]' });
  });
  it('keeps the first 16 KiB of long prose and says how much was cut', () => {
    const text = long('word ', 4000);
    expect(JSON.parse(project({ text }))).toEqual({ text: `${text.slice(0, 16384)}… [jini: truncated, kept 16384 of 20000 characters]` });
    expect(JSON.parse(project({ text: text.slice(0, 16384) }))).toEqual({ text: text.slice(0, 16384) });
  });
  it('bounds a long non-JSON line and a long non-JSON `content` string the same way', () => {
    const line = `x ${long('y', 20000)}`;
    expect(projectDiagnosticFrame({ line })).toBe(`${line.slice(0, 16384)}… [jini: truncated, kept 16384 of 20002 characters]`);
    expect(JSON.parse(project({ content: line })).content).toBe(`${line.slice(0, 16384)}… [jini: truncated, kept 16384 of 20002 characters]`);
  });
  it('a Codex MCP screenshot result keeps its structure, status and caption; only the pixels go', () => {
    const frame = { type: 'item.completed', item: { id: 'c1', type: 'mcp_tool_call', status: 'completed', error: null, result: { content: [{ type: 'image', data: long('Q', 400_000), mimeType: 'image/jpeg' }, { type: 'text', text: 'caption' }], structured_content: null } } };
    expect(JSON.parse(project(frame))).toEqual({ ...frame, item: { ...frame.item, result: { ...frame.item.result, content: [{ type: 'image', data: '[image image/jpeg; 400000 base64 characters]', mimeType: 'image/jpeg' }, { type: 'text', text: 'caption' }] } } });
  });
});

describe('createToolResultDiagnosticProjection — pipe-sized chunks', () => {
  it('a 400 KB frame arriving as seven 64 KiB reads yields one projected line, not seven slices', () => {
    const frame = JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'mcp_tool_call', status: 'completed', result: { content: [{ type: 'image', data: 'B'.repeat(400_000), mimeType: 'image/png' }] } } }) + '\n';
    const p = createToolResultDiagnosticProjection({});
    const out: string[] = [];
    for (let at = 0; at < frame.length; at += 65_536) out.push(p.feed({ chunk: frame.slice(at, at + 65_536) }));
    expect(out.length).toBe(7);
    expect(out.slice(0, 6)).toEqual(['', '', '', '', '', '']);
    expect(out[6]).toBe(JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'mcp_tool_call', status: 'completed', result: { content: [{ type: 'image', data: '[image image/png; 400000 base64 characters]', mimeType: 'image/png' }] } } }) + '\n');
  });
  it("defaults to the parser's 8 MiB line limit", () => {
    // A line the parser rejects (over MAX_STREAM_LINE_CHARS) is not worth buffering here either.
    expect(DEFAULT_DIAGNOSTIC_LINE_MAX_CHARS).toBe(MAX_STREAM_LINE_CHARS);
    expect(MAX_STREAM_LINE_CHARS).toBe(8 * 1024 * 1024);
    const p = createToolResultDiagnosticProjection({});
    // Spaces keep this prose, not base64, so the bounded-text path (not the base64 summary) shows.
    const piece = 'z '.repeat(1024 * 1024);
    for (let i = 0; i < 4; i += 1) expect(p.feed({ chunk: piece })).toBe('');
    expect(p.feed({ chunk: '\n' })).toBe(`${'z '.repeat(8192)}… [jini: truncated, kept 16384 of 8388608 characters]\n`);
    for (let i = 0; i < 4; i += 1) p.feed({ chunk: piece });
    expect(p.feed({ chunk: 'z\n' })).toBe('[jini] agent output line of 8388609 characters exceeded the 8388608-character diagnostic line limit; its text is not kept in the run log\n');
  });
});

describe('diagnostic text bounds keep surrogate pairs whole', () => {
  it('cuts one code unit short when the 16 KiB limit falls inside an emoji', () => {
    const text = `${'a'.repeat(16 * 1024 - 1)}\u{1F600}${'b'.repeat(100)}`;
    expect(projectDiagnosticFrame({ line: JSON.stringify({ type: 'error', message: text }) }))
      .toBe(JSON.stringify({ type: 'error', message: `${'a'.repeat(16 * 1024 - 1)}… [jini: truncated, kept ${16 * 1024 - 1} of ${text.length} characters]` }));
  });

  it('sliceWholeChars and sliceWholeTail step around a pair and leave other text exact', () => {
    expect(sliceWholeChars('ab\u{1F600}c', 3)).toBe('ab');
    expect(sliceWholeChars('ab\u{1F600}c', 4)).toBe('ab\u{1F600}');
    expect(sliceWholeChars('abc', 9)).toBe('abc');
    expect(sliceWholeTail('a\u{1F600}bc', 3)).toBe('bc');
    expect(sliceWholeTail('a\u{1F600}bc', 4)).toBe('\u{1F600}bc');
    expect(sliceWholeTail('abc', 9)).toBe('abc');
  });
});
