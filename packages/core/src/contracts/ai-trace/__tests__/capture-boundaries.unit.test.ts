import { expect, it } from 'vitest';
import { captureText, stringifyForCapture } from '../capture.js';

it('preserves ordinary full text and distinguishes absent content from an empty string', () => {
  expect(captureText({ text: null }, { mode: 'full' })).toBeNull();
  expect(captureText({ text: undefined }, { mode: 'full' })).toBeNull();
  expect(captureText({ text: '' }, { mode: 'full' })).toEqual({ chars: 0, bytes: 0, text: '' });
  expect(captureText({ text: 'hello' }, { mode: 'full', maxChars: 5 })).toEqual({ chars: 5, bytes: 5, text: 'hello' });
});

it('reports UTF-8 bytes, not UTF-16 code units, without keeping the text in metadata mode', () => {
  const text = 'a\u00e9\u4e16\ud83d\ude00';
  expect(captureText({ text }, { mode: 'metadata' })).toEqual({ chars: 5, bytes: 10 });
  expect(captureText({ text }, { mode: 'full' })).toMatchObject({ chars: 5, bytes: 10 });
});

it('serializes values for capture and falls back to their string representation when JSON fails', () => {
  expect(stringifyForCapture({ value: undefined })).toBeNull();
  expect(stringifyForCapture({ value: null })).toBeNull();
  expect(stringifyForCapture({ value: 'plain' })).toBe('plain');
  expect(stringifyForCapture({ value: { name: 'file', count: 2 } })).toBe('{"name":"file","count":2}');
  expect(stringifyForCapture({ value: 12n })).toBe('12');
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  expect(stringifyForCapture({ value: { cyclic, toString: () => 'unserializable tool result' } }))
    .toBe('unserializable tool result');
});
