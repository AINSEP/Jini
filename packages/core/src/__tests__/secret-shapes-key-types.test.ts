import { describe, expect, it } from 'vitest';
import { redactVendorKeys } from '../redaction-vendor-keys.js';
import { SECRET_SHAPE_PATTERNS } from '../secret-shapes.js';

const shape = SECRET_SHAPE_PATTERNS.find(({ name }) => name === 'generic sk- secret key (OpenAI-shaped)')!.pattern;
// Built at run time so no key-shaped literal is committed.
const key = (marker: readonly string[], body: string): string => ['sk', ...marker, body].join('-');
const mixed = 'Ab3_x-9Z'.repeat(8);
const hex = '0a1b2c3d'.repeat(8);

describe('the sk- credential shape', () => {
  it.each([
    ['a plain key', key([], 'Ab3'.repeat(16))],
    ['a project key', key(['proj'], mixed)],
    ['a service-account key', key(['svcacct'], mixed)],
    ['an admin key', key(['admin'], mixed)],
    ['an OpenRouter v1 key', key(['or', 'v1'], hex)],
  ])('matches the whole of %s', (_kind, value) => {
    expect(shape.exec(`KEY=${value}\n`)?.[0]).toBe(value);
  });

  it.each([
    ['a short project placeholder', key(['proj'], 'abcdefghij')],
    ['a short router placeholder', key(['or', 'v1'], 'abcdefghij')],
    ['a hyphenated name that is not a key', key(['loading', 'spinner'], 'a'.repeat(45))],
    ['the tail of a longer word', `ta${key(['proj'], mixed)}`],
  ])('leaves %s alone', (_kind, value) => {
    expect(shape.test(value)).toBe(false);
  });
});

describe('vendor redaction of a long project key', () => {
  it('keeps its own kind although the wider sk- shape also matches it', () => {
    expect(redactVendorKeys({ text: `key ${key(['proj'], mixed)}` })).toBe('key [REDACTED:openai_key]');
  });
});
