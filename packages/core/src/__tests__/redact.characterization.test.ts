import { describe, expect, it } from 'vitest';

import { redactSecrets, redactSecretsWithCounts } from '../redact.js';

// Characterization pins for the SEC refactor of redactSecretsWithCounts: each phase and the
// order between phases is pinned. Every credential-shaped value is built at runtime so no
// literal secret shape is committed.

const npmToken = (): string => ['np', 'm_'].join('') + 'n'.repeat(36);
const githubToken = (): string => ['gh', 'p_'].join('') + 'g'.repeat(36);

describe('@jini-ai/core — redact — characterization pins', () => {
  it('masks a provider api-key header the core header rule also matches, preserving its separator', () => {
    expect(redactSecretsWithCounts({ input: 'my-x-api-key=abc123 tail' })).toEqual({
      redacted: 'my-x-api-key=[REDACTED:api_key_header] tail',
      counts: { api_key_header: 1 },
    });
  });

  it('leaves an already-masked provider api-key header value alone and uncounted', () => {
    const once = redactSecrets({ input: 'my-x-api-key=abc123' });
    expect(redactSecretsWithCounts({ input: once })).toEqual({ redacted: once, counts: {} });
  });

  it('keeps explicit secrets hidden even in short schema field names', () => {
    expect(redactSecretsWithCounts({ input: 'Unknown key: "extra"' }, { exactSecrets: ['extra'] })).toEqual({
      redacted: 'Unknown key: "[REDACTED:exact_secret]"', counts: { exact_secret: 1 },
    });
  });

  it('keeps a quoted field just below the opaque token threshold readable', () => {
    const input = `Unknown key: "${'x'.repeat(19)}"`;
    expect(redactSecretsWithCounts({ input })).toEqual({ redacted: input, counts: {} });
  });

  it.each([
    ['Unknown', '"', 'sk-live-demo'],
    ['Missing', "'", 'ghp_demo'],
    ['Duplicate', '"', 'x'.repeat(20)],
    ['Unrecognized', "'", 'a'.repeat(65)],
  ])('masks a credential echoed in the %s key diagnostic', (kind, quote, value) => {
    const prefix = `${kind} key: ${quote}`;
    expect(redactSecretsWithCounts({ input: `${prefix}${value}${quote}` })).toEqual({
      redacted: `${prefix}[REDACTED:labeled_secret]${quote}`, counts: { labeled_secret: 1 },
    });
  });

  it.each([
    "Unrecognized key(s) in object: 'extra', 'other'",
    'Unrecognized key: "extra"',
    'Unrecognized keys: "extra", "other"',
    'Unknown key: "extra"',
    "Missing key: 'extra'",
    'Duplicate key: "extra"',
  ])('preserves the field name in %s', input => {
    expect(redactSecretsWithCounts({ input })).toEqual({ redacted: input, counts: {} });
  });

  it.each([
    ['key: "sk-live-demo"', 'key: "[REDACTED:labeled_secret]"'],
    ['api_key=demo', 'api_key=[REDACTED:labeled_secret]'],
    ['"key":"abc123secret"', '"key":"[REDACTED:labeled_secret]"'],
    ['Missing "key":"abc123secret"', 'Missing "key":"[REDACTED:labeled_secret]"'],
    ['Missing key=demo', 'Missing key=[REDACTED:labeled_secret]'],
    ['Missing config, using key: "demo"', 'Missing config, using key: "[REDACTED:labeled_secret]"'],
    ['Missing\nkey: "demo"', 'Missing\nkey: "[REDACTED:labeled_secret]"'],
  ])('still masks the credential in %s', (input, redacted) => {
    expect(redactSecretsWithCounts({ input })).toEqual({ redacted, counts: { labeled_secret: 1 } });
  });

  it('masks exact secrets longest first so a shorter secret cannot split a longer one', () => {
    expect(redactSecretsWithCounts({ input: 'abcdef abcd' }, { exactSecrets: ['abcd', 'abcdef'] })).toEqual({
      redacted: '[REDACTED:exact_secret] [REDACTED:exact_secret]',
      counts: { exact_secret: 2 },
    });
  });

  it('masks short exact secrets at standalone whole-token occurrences', () => {
    expect(redactSecrets({ input: 'a; password=hunter2 pa' }, { exactSecrets: ['a', 'pa'] }))
      .toBe('[REDACTED:exact_secret]; password=[REDACTED:labeled_secret] [REDACTED:exact_secret]');
  });

  it('leaves an exact secret that is itself a label name to the label rule', () => {
    expect(redactSecrets({ input: 'api_key=hunter2' }, { exactSecrets: ['api_key'] }))
      .toBe('api_key=[REDACTED:labeled_secret]');
  });

  it('masks exact secrets only as whole tokens and keeps seven-character secrets', () => {
    expect(redactSecrets({ input: 'I added it' }, { exactSecrets: ['add'] })).toBe('I added it');
    expect(redactSecrets({ input: 'I needed need; hunter2.' }, { exactSecrets: ['need', 'hunter2'] }))
      .toBe('I needed [REDACTED:exact_secret]; [REDACTED:exact_secret].');
    expect(redactSecrets({ input: 'Rejected prefixabcdSuffix abcd.' }, { exactSecrets: ['abcd'] }))
      .toBe('Rejected prefixabcdSuffix [REDACTED:exact_secret].');
  });

  it.each(['conservative', 'exact-only'] as const)('switches to substring matching at six characters under %s', policy => {
    expect(redactSecretsWithCounts({ input: 'planted (plant) replanter' }, {
      policy, exactSecrets: ['plant'],
    })).toEqual({ redacted: 'planted ([REDACTED:exact_secret]) replanter', counts: { exact_secret: 1 } });
    expect(redactSecretsWithCounts({ input: 'replanted' }, {
      policy, exactSecrets: ['plante'],
    })).toEqual({ redacted: 're[REDACTED:exact_secret]d', counts: { exact_secret: 1 } });
  });

  it('uses the supplied length even when JSON escaping adds a character', () => {
    const secret = 'ab"cd';
    const escaped = JSON.stringify(secret).slice(1, -1);
    expect(redactSecrets({ input: `x${escaped}y ${escaped}` }, { exactSecrets: [secret] }))
      .toBe(`x${escaped}y [REDACTED:exact_secret]`);
  });

  it('counts a supplementary letter once when applying the cutoff', () => {
    expect(redactSecrets({ input: 'x𐐀abcd 𐐀abcd' }, { exactSecrets: ['𐐀abcd'] }))
      .toBe('x𐐀abcd [REDACTED:exact_secret]');
  });

  it('masks long numeric substrings and requires whole tokens for short numbers', () => {
    expect(redactSecrets({ input: 'order 12345678 shipped in 2026; ref x12345678 x2026' }, {
      exactSecrets: ['12345678', '2026'], redactPii: false,
    })).toBe('order [REDACTED:exact_secret] shipped in [REDACTED:exact_secret]; ref x12345678 x2026');
  });

  it.each(['conservative', 'exact-only'] as const)('preserves short embedded hex but masks long credentials under %s', policy => {
    const input = 'xAbC12345y AbC12345 x123456789012y xAbC12345Ff09y';
    expect(redactSecrets({ input }, {
      policy, exactSecrets: ['AbC12345', '123456789012', 'AbC12345Ff09'], redactPii: false,
    })).toBe('xAbC12345y [REDACTED:exact_secret] x[REDACTED:exact_secret]y x[REDACTED:exact_secret]y');
  });

  it('never splits an existing marker', () => {
    expect(redactSecrets({ input: '[REDACTED:email] [redacted] email' }, { exactSecrets: ['email', 'redacted'] }))
      .toBe('[REDACTED:email] [redacted] [REDACTED:exact_secret]');
  });

  it('never breaks a Bearer prefix, so the short-bearer rule still masks its value', () => {
    expect(redactSecrets({ input: 'Bearer xyz9' }, { exactSecrets: ['e'] })).toBe('Bearer [REDACTED:bearer_token]');
  });

  it('never breaks a URL scheme or a secret-named query parameter', () => {
    expect(redactSecrets({ input: 'see https://u:p@x.io/?key=v' }, { exactSecrets: ['s', 'k', 'https://', 'key='] }))
      .toBe('see https://[REDACTED:url_credentials]@x.io/?key=[REDACTED:api_key_query]');
  });

  it('masks an exact secret containing a label word that is not in label position', () => {
    expect(redactSecrets({ input: 'got secret-value-xyz back' }, { exactSecrets: ['secret-value-xyz'] }))
      .toBe('got [REDACTED:exact_secret] back');
  });

  it('masks a known exact secret before a lexical rule can relabel it', () => {
    const token = githubToken();
    expect(redactSecretsWithCounts({ input: `t=${token}` }, { exactSecrets: [token] }).counts)
      .toEqual({ exact_secret: 1 });
  });

  it('applies a non-global extra pattern to every occurrence', () => {
    expect(redactSecretsWithCounts({ input: 'zz1 zz2' }, { extraPatterns: [{ name: 'zz', regex: /zz\d/ }] })).toEqual({
      redacted: '[REDACTED:zz] [REDACTED:zz]',
      counts: { zz: 2 },
    });
  });

  it('does not leak lastIndex state from a caller-owned global extra pattern across calls', () => {
    const extraPatterns = [{ name: 'zz', regex: /zz\d/g }];
    expect(redactSecrets({ input: 'zz1' }, { extraPatterns })).toBe('[REDACTED:zz]');
    expect(redactSecrets({ input: 'zz1' }, { extraPatterns })).toBe('[REDACTED:zz]');
  });

  it('labels a shape known only to the static-scan vocabulary as a credential', () => {
    expect(redactSecretsWithCounts({ input: `x ${npmToken()} y` })).toEqual({
      redacted: 'x [REDACTED:credential] y',
      counts: { credential: 1 },
    });
  });

  it('keeps addresses, numbers and cards readable when PII redaction is off, but still masks credentials', () => {
    const input = `mail a@b.co ip 10.1.2.3 call 415-555-1234 card 4111 1111 1111 1111 key ${githubToken()}`;
    expect(redactSecretsWithCounts({ input }, { redactPii: false })).toEqual({
      redacted: 'mail a@b.co ip 10.1.2.3 call 415-555-1234 card 4111 1111 1111 1111 key [REDACTED:github_token]',
      counts: { github_token: 1 },
    });
  });

  it('runs the aggressive opaque rule before PII rules so a long digit run is one opaque token', () => {
    expect(redactSecretsWithCounts({ input: '41555512344155551234' }, { policy: 'aggressive' })).toEqual({
      redacted: '[REDACTED:opaque_token]',
      counts: { opaque_token: 1 },
    });
  });

  it('leaves opaque runs readable under the default conservative policy', () => {
    expect(redactSecrets({ input: 'abcdefghijklmnopqrstuvwxyz' })).toBe('abcdefghijklmnopqrstuvwxyz');
  });

  it('masks short labeled values including unrecognized marker-like credentials', () => {
    expect(redactSecretsWithCounts({ input: 'password=hunter' })).toEqual({
      redacted: 'password=[REDACTED:labeled_secret]',
      counts: { labeled_secret: 1 },
    });
    expect(redactSecretsWithCounts({ input: 'password=[REDACTED:x]' })).toEqual({
      redacted: 'password=[REDACTED:labeled_secret]',
      counts: { labeled_secret: 1 },
    });
  });
});
