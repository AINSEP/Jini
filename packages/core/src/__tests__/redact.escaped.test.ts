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

describe('@jini-ai/core — redact — a URL password with other text after it', () => {
  const masked = '[REDACTED:url_credentials]';
  it.each([
    { input: '{"db":"https://alice:s3cr3tpw@localhost","email":"bob@corp.io"}', secrets: ['s3cr3tpw'], expected: `{"db":"https://${masked}@localhost","email":"[REDACTED:email]"}` },
    { input: String.raw`{\"db\":\"https://alice:s3cr3tpw@localhost\",\"email\":\"bob@corp.io\"}`, secrets: ['s3cr3tpw'], expected: String.raw`{\"db\":\"https://[REDACTED:url_credentials]@localhost\",\"email\":\"[REDACTED:email]\"}` },
    { input: '{"db":"postgres://alice:s3cr3tpw@db:5432","email":"bob@corp.io"}', secrets: ['s3cr3tpw'], expected: `{"db":"postgres://${masked}@db:5432","email":"[REDACTED:email]"}` },
    { input: '{"db":"https://alice:s3(ret$pw!@db.internal","email":"bob@corp.io"}', secrets: ['s3(ret$pw!'], expected: `{"db":"https://${masked}@db.internal","email":"[REDACTED:email]"}` },
    { input: 'https://first.last:12345,abc!SECRET!@db.internal', secrets: ['12345', 'SECRET'], expected: `https://${masked}@db.internal` },
    { input: "https://alice:pa',SECRET@host.example", secrets: ['SECRET'], expected: `https://${masked}@host.example` },
    { input: 'https://a:first-pw@one.example,https://b:second-pw@two.example', secrets: ['first-pw', 'second-pw'], expected: `https://${masked}@one.example,https://${masked}@two.example` },
    { input: '{"url":"https://example.com:8080","email":"alice@corp.io"}', secrets: ['alice@corp.io'], expected: '{"url":"https://example.com:8080","email":"[REDACTED:email]"}' },
  ])('hides the secret in $input', ({ input, secrets, expected }) => {
    const output = mask(input);
    for (const secret of secrets) expect(output).not.toContain(secret);
    expect(output).toBe(expected);
  });
});

describe('@jini-ai/core — redact — a URL password that holds a raw /, # or ?', () => {
  const masked = '[REDACTED:url_credentials]';
  it.each([
    { input: 'Invalid URL: https://alice:s3cr3t/pw@host.example', expected: `Invalid URL: https://${masked}@host.example` },
    { input: 'postgres://alice:s3cr3t#pw@db:5432/x', expected: `postgres://${masked}@db:5432/x` },
    { input: 'redis://:s3cr3t?pw@cache:6379', expected: `redis://${masked}@cache:6379` },
    { input: '{"db":"https://alice:s3cr3t/pw@host.example","n":1}', expected: `{"db":"https://${masked}@host.example","n":1}` },
    { input: String.raw`https:\/\/alice:s3cr3t\/pw@host.example`, expected: String.raw`https:\/\/[REDACTED:url_credentials]@host.example` },
    { input: 'https://alice:s3cr3t@x/pw@host.example', expected: `https://${masked}@host.example` },
    { input: 'https://alice:p@ss/word@host.example', expected: `https://${masked}@host.example` },
    { input: 'redis://u:pw1x@cache:6379/0/@x', expected: `redis://${masked}@cache:6379/0/@x` },
    { input: 'https://a:pw1x@one.example,https://b:s3cr3t/pw@two.example', expected: `https://${masked}@one.example,https://${masked}@two.example` },
  ])('hides all of the password in $input', ({ input, expected }) => {
    expect(mask(input)).toBe(expected);
  });

  it.each([
    'at http://localhost:3000/a/b.js:10:5',
    'GET https://example.com:8080/users/@me',
    String.raw`GET https:\/\/example.com:8080\/users\/@me`,
    'at file:///C:/app/node_modules/@scope/pkg/index.js:1:2',
    'at http://[::1]:5173/@vite/client:12:3',
    '{"url":"https://example.com:8080","handle":"@team"}',
  ])('keeps %s readable', input => {
    expect(mask(input)).toBe(input);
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
