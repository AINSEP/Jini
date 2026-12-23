import { describe, expect, it } from 'vitest';
import { createStreamingRedactor, type StreamingRedactionOptions } from '../redaction-stream.js';
import { redactVendorKeys } from '../redaction-vendor-keys.js';
import { aggressiveVectors, conservativeVectors } from './fixtures/redaction-vectors.js';

const keys = [
  'AIza' + 'a'.repeat(35), 'sk-ant-' + 'a'.repeat(100), 'sk-' + 'a'.repeat(40), 'ghp_' + 'a'.repeat(36),
  'ghs_' + 'a'.repeat(36), 'github_pat_' + 'a'.repeat(80), 'npm_' + 'a'.repeat(36), 'xoxb-' + 'a'.repeat(12),
  'AKIAABCDEFGHIJKLMNOP', 'ASIAABCDEFGHIJKLMNOP', 'fm2_' + 'a'.repeat(20), ['sk', 'live', 'a'.repeat(24)].join('_'),
  'whsec_' + 'a'.repeat(30), 'AQ.' + 'a'.repeat(24), 'ya29.' + 'a'.repeat(24), 'SG.' + 'a'.repeat(16) + '.' + 'b'.repeat(16),
  'eyJ' + 'a'.repeat(10) + '.eyJ' + 'b'.repeat(10) + '.' + 'c'.repeat(10),
];
const block = ['-----BEGIN RSA PRIVATE KEY-----', 'Ym9keQ==', '-----END RSA PRIVATE KEY-----'].join('\n');
const inputs = [
  ...keys.map(key => `before ${key} after`), ...keys, `task-list ghp_ AKIA ${keys[3]}-----`,
  `${block}\nafter`, `ghp_${'a'.repeat(36)}${block}`, '-----BEGIN PRIVATE KEY-----\nMIIE', '-----BEGIN CERTIFICATE-----\nabc',
  ...[...conservativeVectors, ...aggressiveVectors].map(vector => typeof vector === 'string' ? vector : vector.input),
];

function run(chunks: readonly string[], options: StreamingRedactionOptions = {}): string[] {
  const stream = createStreamingRedactor({ vendorKeys: true, ...options });
  return [...chunks.map(chunk => stream.push(chunk)), stream.flush()];
}

describe('vendor-key stream', () => {
  it.each(inputs)('matches the batch result at every split and one character at a time: %j', (input) => {
    const expected = redactVendorKeys({ text: input });
    for (let at = 0; at <= input.length; at += 1) {
      expect(run([input.slice(0, at), input.slice(at)]).join('')).toBe(expected);
    }
    expect(run([...input]).join('')).toBe(expected);
  });

  it.each(keys)('never releases part of a key: %s', (key) => {
    const pieces = run([...`before ${key} after`]);
    for (const piece of pieces) expect(piece).not.toContain(key.slice(-6));
    expect(pieces.join('')).toMatch(/^before \[REDACTED:\w+\] after$/);
  });

  it('masks a short final key line around escaped newlines, including at flush', () => {
    const escaped = block.replaceAll('\n', '\\n');
    for (const input of [escaped, escaped.slice(0, escaped.lastIndexOf('\\n')), escaped.slice(0, escaped.lastIndexOf('\\n') + 2)]) {
      const expected = redactVendorKeys({ text: input });
      expect(expected).not.toContain('Ym9keQ==');
      for (let at = 0; at <= input.length; at += 1) {
        const pieces = run([input.slice(0, at), input.slice(at)]);
        expect(pieces.join('')).toBe(expected);
        for (const piece of pieces) expect(piece).not.toContain('Ym9keQ==');
      }
    }
  });

  it('releases ordinary text during push', () => {
    const stream = createStreamingRedactor({ vendorKeys: true });
    expect(stream.push('hello there, ')).toBe('hello there, ');
    expect(stream.push('ask ')).toBe('ask ');
    expect(stream.push('the s')).toBe('the ');
  });

  it('releases a trailing letter at once when no key can start there', () => {
    const stream = createStreamingRedactor({ vendorKeys: true });
    expect(stream.push('Community garden guide')).toBe('Community garden guide');
    expect(stream.push(' ta')).toBe(' ta');
    expect(stream.push('sk')).toBe('sk');
  });

  it.each(['x', '-', '_', '.', '='])('matches the batch result at every split with every key stuck to %j', (before) => {
    const input = keys.map(key => `${before}${key}`).join(' ');
    const expected = redactVendorKeys({ text: input });
    for (let at = 0; at <= input.length; at += 1) {
      expect(run([input.slice(0, at), input.slice(at)]).join('')).toBe(expected);
    }
    expect(run([...input]).join('')).toBe(expected);
  });

  it('marks an oversized candidate once, drops the rest of it, then resumes', () => {
    const pieces = run([...`x sk-${'q'.repeat(40)} done`], { maxHold: 16 });
    expect(pieces.join('')).toBe('x [REDACTED:credential] done');
  });

  it('masks exact secrets together with vendor keys', () => {
    const input = `a hunter2-value b ${keys[8]} c`;
    expect(run([...input], { exactSecrets: ['hunter2-value'] }).join('')).toBe('a [REDACTED:exact_secret] b [REDACTED:credential] c');
  });

  it('refuses options it cannot honor', () => {
    const refused: StreamingRedactionOptions[] = [{ lines: true }, { policy: 'aggressive' }, { redactPii: true }, { extraPatterns: [] }];
    for (const options of refused) {
      expect(() => createStreamingRedactor({ vendorKeys: true, ...options })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_REDACTION_OPTIONS' }));
    }
  });
});
