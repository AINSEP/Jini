import { describe, expect, it } from 'vitest';
import {
  parseRequestObject,
  requireObject,
} from '../request-fields.js';

class Refused extends Error {}
const invalid = () => new Refused('refused');

describe('parseRequestObject', () => {
  it('parses a JSON object', () => {
    expect(parseRequestObject({ text: '{"a":1}' }, { invalid })).toEqual({ a: 1 });
  });

  it('rejects text over maxBytes before parsing', () => {
    expect(() => parseRequestObject({ text: '{"a":"xxxxxxxx"}' }, { maxBytes: 4, invalid })).toThrow(Refused);
  });

  it('rejects null text and malformed JSON', () => {
    expect(() => parseRequestObject({ text: null }, { invalid })).toThrow(Refused);
    expect(() => parseRequestObject({ text: '{nope' }, { invalid })).toThrow(Refused);
  });

  it('rejects arrays, null and primitives', () => {
    for (const text of ['[]', 'null', '3', '"s"', 'true']) {
      expect(() => parseRequestObject({ text }, { invalid })).toThrow(Refused);
    }
  });
});

describe('requireObject', () => {
  it('returns objects and rejects the rest', () => {
    expect(requireObject({ value: { a: 1 } }, { invalid })).toEqual({ a: 1 });
    for (const value of [null, [], 'x', 1, undefined]) expect(() => requireObject({ value }, { invalid })).toThrow(Refused);
  });
});
