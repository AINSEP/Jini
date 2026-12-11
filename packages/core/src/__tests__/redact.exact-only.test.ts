import { describe, expect, it } from 'vitest';
import { redactSecrets, redactSecretsWithCounts } from '../redact.js';

describe('exact-only redaction', () => {
  it('preserves every character when secrets are absent or empty, ignoring every heuristic pass', () => {
    const input = 'Bearer abc123 password=hunter2 person@example.com 10.1.2.3 4111 1111 1111 1111 opaque_token_123456789012345';
    for (const exactSecrets of [undefined, [], ['', undefined, null]]) {
      expect(redactSecretsWithCounts({ input }, {
        policy: 'exact-only', ...(exactSecrets ? { exactSecrets } : {}),
        extraPatterns: [{ name: 'everything', regex: /.+/g }], redactPii: true,
      })).toEqual({ redacted: input, counts: {} });
    }
    expect(redactSecretsWithCounts({ input: '' }, { policy: 'exact-only', exactSecrets: ['x'] }))
      .toEqual({ redacted: '', counts: {} });
  });

  it('deduplicates secrets and redacts each matched range once', () => {
    expect(redactSecretsWithCounts({ input: 'abcdefghij abcdefgh ab-ab-ab-ab a.*+$[x](y)?|\\' }, {
      policy: 'exact-only', exactSecrets: ['abcdefgh', 'abcdefghij', 'abcdefgh', 'ab-ab-ab', 'a.*+$[x](y)?|\\'],
    })).toEqual({
      // 'ab-ab-ab-ab' is covered by two overlapping 'ab-ab-ab' matches: one marker, nothing left behind.
      // The 'abcdefgh' prefix of 'abcdefghij' is glued to a letter, so only the longer secret masks it.
      redacted: '[REDACTED:exact_secret] [REDACTED:exact_secret] [REDACTED:exact_secret] [REDACTED:exact_secret]',
      counts: { exact_secret: 4 },
    });
  });

  it('merges overlapping secrets into one marker so no part of either leaks', () => {
    expect(redactSecretsWithCounts({ input: 'xabcdefghx abcdefgh abcdefg.hijklmn' }, { policy: 'exact-only', exactSecrets: ['abcdefgh', 'abcdefg.', '.hijklmn'] }))
      .toEqual({ redacted: 'xabcdefghx [REDACTED:exact_secret] [REDACTED:exact_secret]', counts: { exact_secret: 2 } });
    expect(redactSecrets({ input: 'secret-x.secret-x.' }, { policy: 'exact-only', exactSecrets: ['secret-x.'], marker: '#' })).toBe('##');
  });

  it('inserts markers literally once even when they contain secrets or replacement syntax', () => {
    const marker = 'abc $& $$ $` $\'';
    expect(redactSecretsWithCounts({ input: 'abcdefghij abcdefgh' }, {
      policy: 'exact-only', exactSecrets: ['abcdefgh', 'abcdefghij', '$$$$$$$$'], marker,
    })).toEqual({ redacted: `${marker} ${marker}`, counts: { exact_secret: 2 } });
    expect(redactSecrets({ input: 'xxxxxxxx-xxxxxxxx' }, { policy: 'exact-only', exactSecrets: ['xxxxxxxx'], marker: '' })).toBe('-');
  });

  it('preserves provider JSON and SSE framing verbatim around exact matches', () => {
    const input = 'data: { "id":"model_identifier_1234567890", "delta": "secret-value", "mail":"a@b.co" }\r\n\r\n'
      + ': secret-value\r\ndata: [DONE]\r\n\r\n';
    const expected = 'data: { "id":"model_identifier_1234567890", "delta": "[redacted]", "mail":"a@b.co" }\r\n\r\n'
      + ': [redacted]\r\ndata: [DONE]\r\n\r\n';
    expect(redactSecretsWithCounts({ input }, {
      policy: 'exact-only', exactSecrets: ['secret-value'], marker: '[redacted]',
    })).toEqual({ redacted: expected, counts: { exact_secret: 2 } });
    expect(redactSecrets({ input }, { policy: 'exact-only', exactSecrets: ['secret-value'], marker: '[redacted]' })).toBe(expected);
  });

  it('leaves conservative and aggressive behavior unchanged and ignores marker outside exact-only', () => {
    const input = 'known-value person@example.com opaque_token_123456789012345';
    expect(redactSecrets({ input }, { exactSecrets: ['known-value'], marker: 'custom' }))
      .toBe('[REDACTED:exact_secret] [REDACTED:email] opaque_token_123456789012345');
    expect(redactSecrets({ input }, { policy: 'aggressive', exactSecrets: ['known-value'], marker: 'custom' }))
      .toBe('[REDACTED:exact_secret] [REDACTED:email] [REDACTED:opaque_token]');
  });
});

it('finds a whole-token secret after an overlapping partial match fails and skips the glued hit', () => {
  const result = redactSecretsWithCounts({ input: 'prefix aaaaaaaaab aaaaaaab suffix' }, {
    policy: 'exact-only', exactSecrets: ['aaaaaaab'], marker: '#',
  });
  expect(result).toEqual({ redacted: 'prefix aaaaaaaaab # suffix', counts: { exact_secret: 1 } });
});
