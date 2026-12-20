import { describe, expect, it } from 'vitest';
import { CaptionMarkupError, parseCaptions, writeCaptions, type CaptionCue } from '../src/captions/index.js';

const cue = Object.freeze({ startMs: 0, endMs: 1000, text: 'A cue' });
const srt = (text: string) => parseCaptions({ format: 'srt', text });
const vtt = (text: string) => parseCaptions({ format: 'vtt', text });
const srtBody = (cueText: string) => `00:00:00,000 --> 00:00:01,000\n${cueText}\n`;

describe('plain captions', () => {
  it('normalizes BOM and CRLF, accepts optional SRT indices and writes canonical indices', () => {
    const text = '\uFEFF7\r\n00:00:04,125 --> 00:00:05,875\r\n  second \r\n\r\n'
      + '00:00:00,500 --> 00:00:03,000\r\nfirst\r\nline two\r\n';
    const cues = srt(text);
    expect(cues).toEqual([
      { startMs: 500, endMs: 3000, text: 'first\nline two' },
      { startMs: 4125, endMs: 5875, text: 'second' },
    ]);
    expect(writeCaptions({ format: 'srt', cues })).toBe(
      '1\n00:00:00,500 --> 00:00:03,000\nfirst\nline two\n\n2\n00:00:04,125 --> 00:00:05,875\nsecond\n',
    );
  });

  it('reads the WEBVTT header, skips notes and accepts cue identifiers and minute-only times', () => {
    const cues = vtt('WEBVTT captions\n\nNOTE\ncomment\n\nNOTE second comment\nignored\n\n'
      + 'cue-id\n01:02.003 --> 00:01:03.004\nA &amp; B\n');
    expect(cues).toEqual([{ startMs: 62_003, endMs: 63_004, text: 'A & B' }]);
    expect(writeCaptions({ format: 'vtt', cues })).toBe('WEBVTT\n\n00:01:02.003 --> 00:01:03.004\nA &amp; B\n');
  });

  it('decodes only the supported entities once and escapes literal text on write', () => {
    const cues = vtt('WEBVTT\n\n00:00.000 --> 00:01.000\na&lt;b&gt; &amp;lt; &nbsp;x&lrm;&rlm; &#60;\n');
    expect(cues).toEqual([{ ...cue, text: 'a<b> &lt; \u00a0x\u200e\u200f &#60;' }]);
    const text = writeCaptions({ format: 'vtt', cues });
    expect(text).toBe('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\na&lt;b&gt; &amp;lt; \u00a0x\u200e\u200f &amp;#60;\n');
    expect(vtt(text)).toEqual(cues);
  });

  it('sorts by start time then end time, preserving overlapping cues and exact ties', () => {
    const cues = Object.freeze([
      { startMs: 1, endMs: 10, text: 'tied first' },
      { startMs: 0, endMs: 12, text: 'earliest' },
      { startMs: 1, endMs: 9, text: 'shorter' },
      { startMs: 1, endMs: 10, text: 'tied second' },
    ]);
    const expected = [cues[1], cues[2], cues[0], cues[3]];
    for (const format of ['srt', 'vtt'] as const) {
      expect(parseCaptions({ format, text: writeCaptions({ format, cues }) })).toEqual(expected);
    }
    expect(cues.map(({ text }) => text)).toEqual(['tied first', 'earliest', 'shorter', 'tied second']);
    expect(srt([
      '00:00:00,001 --> 00:00:00,010\ntied first',
      '00:00:00,000 --> 00:00:00,012\nearliest',
      '00:00:00,001 --> 00:00:00,009\nshorter',
      '00:00:00,001 --> 00:00:00,010\ntied second',
    ].join('\n\n'))).toEqual(expected);
  });

  it('reads and writes empty tracks with the appropriate header', () => {
    expect(srt('')).toEqual([]);
    expect(vtt('WEBVTT\n\n')).toEqual([]);
    expect(writeCaptions({ format: 'srt', cues: [] })).toBe('');
    expect(writeCaptions({ format: 'vtt', cues: [] })).toBe('WEBVTT\n\n');
  });

  it('accepts the final millisecond allowed by the timestamp range', () => {
    const text = '1\n998:59:59,999 --> 999:00:00,000\nA cue\n';
    const cues = srt(text);
    expect(cues).toEqual([{ ...cue, startMs: 3_596_399_999, endMs: 3_596_400_000 }]);
    expect(writeCaptions({ format: 'srt', cues })).toBe(text);
  });

  it('bounds Unicode input and escaped output by UTF-8 bytes', () => {
    const full = 'WEBVTT\n\nNOTE ' + 'é'.repeat((48 * 1024 - 14) / 2) + ' ';
    expect(vtt(full)).toEqual([]);
    expect(() => vtt(full + 'é')).toThrow(RangeError);
    const unicode = Array.from({ length: 25 }, () => ({ ...cue, text: 'é'.repeat(1000) }));
    const escaped = Array.from({ length: 10 }, () => ({ ...cue, text: '&'.repeat(1000) }));
    expect(() => writeCaptions({ format: 'vtt', cues: unicode })).toThrow(RangeError);
    expect(() => writeCaptions({ format: 'srt', cues: escaped })).toThrow(RangeError);
  });

  it('enforces cue count and trimmed code-unit budgets on read and write', () => {
    const maxCount = Array.from({ length: 500 }, () => cue);
    expect(srt(writeCaptions({ format: 'srt', cues: maxCount }))).toEqual(maxCount);
    expect(() => srt((srtBody('a') + '\n').repeat(501))).toThrow(RangeError);
    expect(() => writeCaptions({ format: 'srt', cues: [...maxCount, cue] })).toThrow(RangeError);
    const maxText = '😀'.repeat(500);
    expect(srt(srtBody(` ${maxText} `))).toEqual([{ ...cue, text: maxText }]);
    expect(() => srt(srtBody(maxText + 'x'))).toThrow(RangeError);
    expect(() => writeCaptions({ format: 'srt', cues: [{ ...cue, text: maxText + 'x' }] })).toThrow(RangeError);
  });

  it.each([
    { text: '00:00,000 --> 00:01,000\ninvalid' },
    { text: '00:00:00.000 --> 00:00:01.000\ninvalid' },
    { text: '00:60:00,000 --> 01:00:01,000\ninvalid' },
    { text: '00:00:60,000 --> 00:01:01,000\ninvalid' },
    { text: '00:00:00,00 --> 00:00:01,000\ninvalid' },
    { text: '00:00:00,000 --> 00:00:00,000\ninvalid' },
    { text: '999:00:00,000 --> 999:00:00,001\ninvalid' },
    { text: 'not an index\n' + srtBody('invalid') },
    { text: srtBody('before\n\nembedded empty line') },
  ])('rejects bad SRT timing or cue grammar (%#)', ({ text }) => {
    expect(() => srt(text)).toThrow(new TypeError('Invalid plain SRT or WebVTT captions.'));
  });

  it.each([
    '00:00.000 --> 00:01.000\nmissing header',
    'WEBVTT\n00:00.000 --> 00:01.000\nmissing header separator',
    'WEBVTT\n\nSTYLE\n::cue { color: red; }',
    'WEBVTT\n\nREGION\nid:region',
    'WEBVTT\n\n00:00.000 --> 00:01.000 align:start\nsettings',
    'WEBVTT\n\n00:00,000 --> 00:01,000\nwrong separator',
    'WEBVTT\n\nNOTE comment with \0',
  ])('rejects unsupported VTT grammar (%#)', text => {
    expect(() => vtt(text)).toThrow(new TypeError('Invalid plain SRT or WebVTT captions.'));
  });

  it.each(['<script>alert(1)</script>', '<v Speaker>text', '{\\an8}overridden', 'hello\0world'])(
    'rejects raw markup or control text (%#)',
    text => expect(() => srt(srtBody(text))).toThrow(new TypeError('Invalid plain SRT or WebVTT captions.')),
  );

  it.each(['<example', '<>', 'See <example and <>'])('accepts literal cue text %s', text => {
    expect(srt(srtBody(text))).toEqual([{ ...cue, text }]);
    expect(vtt('WEBVTT\n\n00:00.000 --> 00:01.000\n' + text)).toEqual([{ ...cue, text }]);
  });

  it('reports malformed cue tags without rejecting escaped tags or plain comparisons', () => {
    expect(() => srt(srtBody('<a<>'))).toThrow(CaptionMarkupError);
    expect(() => vtt('WEBVTT\n\n00:00.000 --> 00:01.000\n<a<>')).toThrow(
      expect.objectContaining({ code: 'INVALID_CUE_MARKUP', message: 'Malformed cue markup in plain SRT or WebVTT captions.' }),
    );
    expect(srt(srtBody('&lt;a&lt;&gt; and 1 < 2'))).toEqual([{ ...cue, text: '<a<> and 1 < 2' }]);
  });

  it.each([
    { startMs: -1 }, { endMs: 0 }, { endMs: 1.5 }, { endMs: 3_596_400_001 },
    { text: '  ' }, { text: 'a\n \t\nb' }, { text: 'a\rb' }, { text: 'a\0b' }, { text: '{\\an8}a' },
  ] satisfies Partial<CaptionCue>[])('rejects invalid cue data on output (%#)', override => {
    expect(() => writeCaptions({ format: 'srt', cues: [{ ...cue, ...override }] })).toThrow(TypeError);
  });
});

it('opts into arrows in WebVTT title text while still validating the cues', () => {
  const text = 'WEBVTT introduction --> conclusion\n\n00:00.000 --> 00:01.000\nA cue';
  const options = { allowWebVttHeaderArrow: true };
  expect(() => vtt(text)).toThrow(TypeError);
  expect(parseCaptions({ format: 'vtt', text }, options)).toEqual([cue]);
  expect(() => parseCaptions({ format: 'vtt', text: text.replace('A cue', '<v Name>A cue') }, options))
    .toThrow(TypeError);
});

it('exposes a distinct size error for byte and cue limits', () => {
  expect(() => vtt('WEBVTT\n\nNOTE ' + 'λ'.repeat(25_000))).toThrow(RangeError);
  expect(() => writeCaptions({ format: 'vtt', cues: [{ ...cue, text: 'x'.repeat(1001) }] }))
    .toThrow(RangeError);
});

it.each([{}, { allowWebVttHeaderArrow: true }])('keeps literal brackets with lenient cue markup (%#)', headerOptions => {
  const header = headerOptions.allowWebVttHeaderArrow ? 'WEBVTT title --> subtitle' : 'WEBVTT title';
  const track = (text: string) => ({ format: 'vtt' as const, text: `${header}\n\n00:00.000 --> 00:01.000\n${text}\n` });
  const options = { ...headerOptions, lenientCueMarkup: true };
  expect(() => parseCaptions(track('<a<'), headerOptions)).toThrow(CaptionMarkupError);
  expect(() => parseCaptions(track('<a<>'), headerOptions)).toThrow(CaptionMarkupError);
  expect(parseCaptions(track('<a<'), options)).toEqual([{ ...cue, text: '<a<' }]);
  expect(() => parseCaptions(track('<a<>'), options)).toThrow(CaptionMarkupError);
  expect(() => parseCaptions(track('<b>markup</b>'), options)).toThrow(TypeError);
});

it('discards WebVTT NOTE blocks before validating NULs in lenient mode', () => {
  const options = { lenientCueMarkup: true };
  const track = (text: string) => ({ format: 'vtt' as const, text });
  const withNote = track('WEBVTT\n\nNOTE discarded\ncomment with \0\n\n00:00.000 --> 00:01.000\nA cue');
  expect(parseCaptions(withNote, options)).toEqual([cue]);
  expect(() => parseCaptions(withNote)).toThrow(new TypeError('Invalid plain SRT or WebVTT captions.'));
  expect(() => parseCaptions(track('WEBVTT title\0'), options))
    .toThrow(new TypeError('Invalid plain SRT or WebVTT captions.'));
  expect(() => parseCaptions(track('WEBVTT\n\nid\0\n00:00.000 --> 00:01.000\nA cue'), options))
    .toThrow(new TypeError('Invalid plain SRT or WebVTT captions.'));
  expect(() => parseCaptions(track('WEBVTT\n\n00:00.000 --> 00:01.000\nA\0cue'), options))
    .toThrow(new TypeError('Invalid plain SRT or WebVTT captions.'));
  expect(() => parseCaptions({ format: 'srt', text: srtBody('A\0cue') }, options))
    .toThrow(new TypeError('Invalid plain SRT or WebVTT captions.'));
});

it.each(['<a <>', '<a\t<>', '<a title <>'])('rejects a malformed tag with whitespace in lenient mode (%s)', text => {
  const track = (text: string) => ({ format: 'srt' as const, text: srtBody(text) });
  const options = { lenientCueMarkup: true };
  const malformed = { code: 'INVALID_CUE_MARKUP', message: 'Malformed cue markup in plain SRT or WebVTT captions.' };
  expect(() => parseCaptions(track('<a<>'), options)).toThrow(expect.objectContaining(malformed));
  expect(() => parseCaptions(track(text), options)).toThrow(expect.objectContaining(malformed));
  expect(parseCaptions(track('<'), options)).toEqual([{ ...cue, text: '<' }]);
  expect(parseCaptions(track(text))).toEqual([{ ...cue, text }]);
});
