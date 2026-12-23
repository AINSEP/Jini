import { describe, expect, it } from 'vitest';

import { redactSecrets } from '../redact.js';

const mask = (input: string): string => redactSecrets({ input });

describe('@jini-ai/core — redact — JSON-escaped and encoded text', () => {
  it.each([
    { name: 'a password in escaped JSON', input: String.raw`sent {\"password\":\"hunter2\"} on`, expected: String.raw`sent {\"password\":\"[REDACTED:labeled_secret]\"} on` },
    { name: 'a password escaped twice', input: String.raw`{\\\"password\\\":\\\"hunter2\\\"}`, expected: String.raw`{\\\"password\\\":\\\"[REDACTED:labeled_secret]\\\"}` },
    { name: 'a quoted bearer token', input: String.raw`sent Bearer \"made_up_1\" on`, expected: String.raw`sent Bearer \"[REDACTED:bearer_token]\" on` },
    { name: 'a URL with escaped slashes', input: String.raw`GET https:\/\/user:hunter2@example.com failed`, expected: String.raw`GET https:\/\/[REDACTED:url_credentials]@example.com failed` },
    { name: 'a percent-encoded URL', input: 'next=https%3A%2F%2Fuser%3Ahunter2%40example.com%2Fa failed', expected: 'next=https%3A%2F%2F[REDACTED:url_credentials]%40example.com%2Fa failed' },
  ])('masks $name and keeps the rest', ({ input, expected }) => {
    expect(mask(input)).toBe(expected);
  });
});

describe('@jini-ai/core — redact — where a URL ends', () => {
  it.each([
    { name: 'a URL followed by an address in JSON', input: '{"url":"https://example.com","email":"alice@corp.io"}', expected: '{"url":"https://example.com","email":"[REDACTED:email]"}' },
    { name: 'the same in escaped JSON', input: String.raw`{\"url\":\"https://example.com\",\"email\":\"alice@corp.io\"}`, expected: String.raw`{\"url\":\"https://example.com\",\"email\":\"[REDACTED:email]\"}` },
    { name: 'a URL followed by a comma and an address', input: 'see https://example.com,alice@corp.io now', expected: 'see https://example.com,[REDACTED:email] now' },
    { name: 'a password that holds a comma and a quote', input: `at https://user:pa,s's@db.example.com/x now`, expected: 'at https://[REDACTED:url_credentials]@db.example.com/x now' },
  ])('reads $name', ({ input, expected }) => {
    expect(mask(input)).toBe(expected);
  });
});

describe('@jini-ai/core — redact — long numbers', () => {
  it('keeps sizes, limits and times readable', () => {
    const input = 'max 2147483647 size 4294967296 quota 10737418240 total 10000000000 at 1700000000000000 ns 1700000000000000000';
    expect(mask(input)).toBe(input);
  });

  it('still masks formatted numbers, plus-prefixed numbers, bare numbers and cards', () => {
    expect(mask('a 214-748-3647 b +12147483647 c 2148675309 d 4111111111111111 e'))
      .toBe('a [REDACTED:phone] b [REDACTED:phone] c [REDACTED:phone] d [REDACTED:credit_card] e');
  });
});
