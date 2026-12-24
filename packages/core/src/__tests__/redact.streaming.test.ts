import { describe, expect, it } from 'vitest';

import { createStreamingRedactor, redactSecrets, type StreamingRedactionOptions } from '../redaction.js';
import { aggressiveVectors, conservativeVectors } from './fixtures/redaction-vectors.js';

function stream(deltas: Iterable<string>, options?: StreamingRedactionOptions): string {
  const redactor = createStreamingRedactor(options);
  return Array.from(deltas, delta => redactor.push(delta)).join('') + redactor.flush();
}

function assertEverySplit(input: string, options?: StreamingRedactionOptions): void {
  const expected = redactSecrets({ input }, options);
  for (let split = 0; split <= input.length; split++) {
    expect(stream([input.slice(0, split), input.slice(split)], options)).toBe(expected);
  }
  expect(stream(input.split(''), options)).toBe(expected);
}

function randomChunks(input: string, seed: number): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < input.length;) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const end = offset + 1 + ((seed >>> 16) % 17);
    chunks.push(input.slice(offset, end));
    offset = end;
  }
  return chunks;
}

describe('streaming redaction across text deltas', () => {
  it.each(conservativeVectors)('matches batch at every split for $input', ({ input, exactSecrets }) => {
    assertEverySplit(input, exactSecrets === undefined ? {} : { exactSecrets });
  });

  it.each([
    'password={"correct horse"} next', 'password={ "abc123def456" } next',
    'token=["abc123def456", "correct horse"]\nnext', 'password={\\"correct horse\\"}',
  ])('matches batch at every split for a wrapped value: %s', input => {
    assertEverySplit(input);
    assertEverySplit(input, { lines: true });
  });

  // Line mode reads one line at a time, so a value on a later line than its label is not in its reach.
  it.each([
    `password={\n${' '.repeat(20)}"abc123def456"} next`, 'token = [\n        "abc123def456",\n        "correct horse"\n]',
    '{"token": [\n          "abc123def456",\n          "correct horse"]}',
  ])('matches batch at every split for an indented wrapped value: %s', input => {
    assertEverySplit(input);
  });

  it.each(aggressiveVectors)('matches the aggressive policy at every split for %s', input => {
    assertEverySplit(input, { policy: 'aggressive' });
  });

  it('matches batch for randomized partitions of the redaction corpus', () => {
    const input = [...conservativeVectors.map(vector => vector.input), ...aggressiveVectors].join('\n');
    const exactSecrets = conservativeVectors.flatMap(vector => vector.exactSecrets ?? []);
    const options = { policy: 'aggressive', exactSecrets, maxHold: input.length + 1 } as const;
    const expected = redactSecrets({ input }, options);
    for (let seed = 0; seed < 40; seed++) {
      expect(stream(randomChunks(input, seed), options)).toBe(expected);
    }
  });

  it('releases a disproven exact prefix and masks a match over several pushes', () => {
    const redactor = createStreamingRedactor({ policy: 'exact-only', exactSecrets: ['hide'] });
    expect(redactor.push('before hi')).toBe('before ');
    expect(redactor.push('!')).toBe('hi!');
    expect(redactor.push('hi')).toBe('');
    expect(redactor.push('de')).toBe('');
    expect(redactor.push(' after')).toBe('[REDACTED:exact_secret] after');
    expect(redactor.flush()).toBe('');
  });

  it('preserves Unicode boundaries and merged spans across every exact-only split', () => {
    const options = { policy: 'exact-only', exactSecrets: ['ab-cd', 'cd-ef', 'hide', '🚀ok', '\uD83D'] } as const;
    assertEverySplit('𐐀hide hide𐐀 hide ab-cd-ef 🚀ok 😀 \uD83D', options);
  });

  it('matches exact-only batch output for randomized partitions with shared and overlapping prefixes', () => {
    const options = {
      policy: 'exact-only',
      exactSecrets: ['aaab', 'abcdef', 'abcd', 'a-b-a-b', '🚀ok', 'déjà', 'a', '🚀', '\uDE80'],
      marker: '#',
    } as const;
    const input = 'aaaab aaab abcabcdef abcdef abcd a-b-a-b-a-b 🚀ok 🚀 𐐀déjà déjà𐐀 déjà aaa a';
    const expected = redactSecrets({ input }, options);
    for (let seed = 0; seed < 40; seed++) {
      expect(stream(randomChunks(input, seed), options)).toBe(expected);
    }
  });

  it('handles empty pushes and flushes the final exact boundary once', () => {
    const redactor = createStreamingRedactor({ policy: 'exact-only', exactSecrets: ['hide'] });
    expect(redactor.push('')).toBe('');
    expect(redactor.push('hide')).toBe('');
    expect(redactor.push('')).toBe('');
    expect(redactor.flush()).toBe('[REDACTED:exact_secret]');
    expect(redactor.flush()).toBe('');
  });

  it('fails closed at the hold limit and resumes after the pending exact candidate', () => {
    const options = { policy: 'exact-only', exactSecrets: ['hidden-value'], marker: '#', maxHold: 4 } as const;
    const redactor = createStreamingRedactor(options);
    expect(redactor.push('before hid')).toBe('before ');
    expect(redactor.push('d')).toBe('#');
    expect(redactor.push('en-va')).toBe('');
    expect(redactor.push('lue after')).toBe(' after');
    expect(redactor.flush()).toBe('');
    expect(stream(['hidden-value'], options)).toBe('#');
    const input = 'hidden-value after';
    for (let split = 0; split <= input.length; split++) {
      expect(stream([input.slice(0, split), input.slice(split)], options)).toBe('# after');
    }
  });

  it('flushes without releasing a pending UTF-16 unit during suppression', () => {
    const redactor = createStreamingRedactor({ policy: 'exact-only', exactSecrets: ['hide'], maxHold: 2 });
    expect(redactor.push('hi')).toBe('[REDACTED:exact_secret]');
    expect(redactor.push('\uD83D')).toBe('');
    expect(redactor.flush()).toBe('');
  });

  it('fails closed for context-sensitive policies at the limit, including large pushes', () => {
    const redactor = createStreamingRedactor({ maxHold: 8 });
    expect(redactor.push('password')).toBe('[REDACTED:credential]');
    expect(redactor.push('=' + 'x'.repeat(10_000))).toBe('');
    expect(redactor.flush()).toBe('');
    expect(redactor.flush()).toBe('');
  });

  it.each([0, -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])('rejects maxHold %s', maxHold => {
    expect(() => createStreamingRedactor({ maxHold })).toThrow(expect.objectContaining({
      message: 'maxHold must be a positive safe integer',
      code: 'ERR_INVALID_REDACTION_OPTIONS',
    }));
  });
});

describe('line mode', () => {
  const key = `sk-${'a1B2'.repeat(8)}`;

  it('releases each finished line and catches a secret split over chunks', () => {
    const redactor = createStreamingRedactor({ lines: true });
    expect(redactor.push(`one ${key.slice(0, 9)}`)).toBe('');
    expect(redactor.push(`${key.slice(9)}\r\ntwo`)).toBe('one [REDACTED:sk_key]\r\n');
    expect(redactor.push('\n\nthree')).toBe('two\n\n');
    expect(redactor.flush()).toBe('three');
  });

  it('masks private key blocks and multi-line secrets at every split', () => {
    const input = 'a\n-----BEGIN PRIVATE KEY-----\nMIIBbody\n-----END PRIVATE KEY-----\nfirst-half\nsecond-half\nb\n';
    const options = { lines: true, exactSecrets: ['first-half\nsecond-half'] } as const;
    for (let split = 0; split <= input.length; split++) {
      expect(stream([input.slice(0, split), input.slice(split)], options))
        .toBe('a\n[REDACTED:credential]\n[REDACTED:exact_secret]\n[REDACTED:exact_secret]\nb\n');
    }
  });

  it('cuts an over-long line without leaving part of a secret, and carries on', () => {
    const options = { lines: true, maxHold: 20 } as const;
    expect(stream([`start ${key} tail\nnext\n`], options)).toBe('start [cut]\nnext\n');
    expect(stream(['say correct horse battery\n'], { ...options, exactSecrets: ['correct horse battery'] }))
      .toBe('say [cut]\n');
  });

  it('keeps track of a key block whose delimiters fall past the cut', () => {
    const options = { lines: true, maxHold: 10 } as const;
    const input = `${'x '.repeat(20)}-----BEGIN PRIVATE KEY-----\nMIIBbody\n-----END PRIVATE KEY-----\nafter\n`;
    const output = stream(input.split(''), options);
    expect(output).not.toContain('MIIB');
    expect(output).toContain('after\n');
  });
});
