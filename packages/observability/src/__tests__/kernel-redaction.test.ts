import { expect, it } from 'vitest';
import { SECRET_SHAPE_PATTERNS } from '@jini-ai/core';
import { SECRET_PATTERNS, redactSecretShapes } from '../redaction/secrets-only.js';
import { redactText } from '../redaction.js';

// PARITY: reviewed credential sources; PEM consumes complete or truncated bodies, not only headers,
// and leaves a bare mention alone. A key printed with line numbers counts as one body, whether the number
// is followed by a divider sign or by spaces alone, a single one included. A header line or placeholder
// that quotes a later key's BEGIN line takes that whole block with it.
it('pins all eleven credential regex sources byte for byte', () => {
  const expected = [
  "(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])",
  "(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{90,}",
  "(?<![A-Za-z0-9_-])sk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}|or-v1-[A-Za-z0-9]{40,}|[A-Za-z0-9]{40,})",
  "(?<!\\w)ghp_\\w{36}(?!\\w)",
  "(?<!\\w)gho_\\w{36}(?!\\w)",
  "(?<!\\w)github_pat_\\w{80,}",
  "(?<!\\w)npm_\\w{36}(?!\\w)",
  "(?<![A-Za-z0-9-])xox[baprs]-[A-Za-z0-9-]{12,}",
  "(?<![0-9A-Z])AKIA[0-9A-Z]{16}(?![0-9A-Z])",
  "(?<![A-Za-z0-9+/=])fm2_[A-Za-z0-9+/=]{20,}",
  "-----BEGIN ([A-Z ]*)PRIVATE KEY-----(?:(?:(?!-----BEGIN [A-Z ]*PRIVATE KEY-----)[\\s\\S])*?-----END \\1PRIVATE KEY-----|(?:(?<=<[^<>\\r\\n]{0,80}-----BEGIN [A-Z ]*PRIVATE KEY-----)[^<>\\r\\n]{0,80}>)?(?:(?:(?:\\n|\\\\+n)[ \\t]*\\d{1,20}(?:(?= (?!(?:[\\t→|│:]|-(?=-----END )|-(?!----))))| ?(?:[\\t→|│:]|-(?=-----END )|-(?!----)))|[\\s\"'\\x60,>|#*;.…]|\\\\+[nrt\"]|<(?![^<>\\r\\n]{0,80}?-----BEGIN [A-Z ]*PRIVATE KEY-----)[^<>\\r\\n]{0,80}>|\\+(?=[ \\t])|\\/\\/(?=[ \\t])|-(?!----))*(?:(?:(?:Proc-Type|DEK-Info|Version|Comment|Charset|Hash|MessageID|Subject)[ \\t]*:[^\\r\\n\\\\\"']*?|<[^<>\\r\\n]{0,80}?)-----BEGIN (?<quoted>[A-Z ]*)PRIVATE KEY-----(?:(?!-----BEGIN [A-Z ]*PRIVATE KEY-----)[\\s\\S])*?-----END \\k<quoted>PRIVATE KEY-----(?:\\\\\\/|[^\\r\\n\\\\\"'])*|<(?=[^<>\\r\\n]{0,80}>)[^<>\\r\\n]{0,80}?-----BEGIN [A-Z ]*PRIVATE KEY-----[^<>\\r\\n]{0,80}>(?:(?:\\n|\\\\+n)[ \\t]*\\d{1,20}(?:(?= (?!(?:[\\t→|│:]|-(?=-----END )|-(?!----))))| ?(?:[\\t→|│:]|-(?=-----END )|-(?!----)))|[\\s\"'\\x60,>|#*;.…]|\\\\+[nrt\"]|<(?![^<>\\r\\n]{0,80}?-----BEGIN [A-Z ]*PRIVATE KEY-----)[^<>\\r\\n]{0,80}>|\\+(?=[ \\t])|\\/\\/(?=[ \\t])|-(?!----))*(?:(?:Proc-Type|DEK-Info|Version|Comment|Charset|Hash|MessageID|Subject)[ \\t]*:[^\\r\\n\\\\\"']*(?=[\\r\\n\\\\\"']|$)|-----END [A-Z ]*-----|(?:(?:MI|MH|MC|b3Bl)(?:[A-Za-z0-9+\\/=]|\\\\\\/)*(?!(?:[A-Za-z0-9+\\/=]|\\\\\\/))|(?:[A-Za-z0-9+\\/=]|\\\\\\/){16,}(?!(?:[A-Za-z0-9+\\/=]|\\\\\\/))|(?:[A-Za-z0-9+\\/=]|\\\\\\/)+(?=[ \\t]*(?:[\\r\\n\"'\\x60…]|\\\\(?=[^\\/])|\\.\\.|-----|$)))(?:\\.\\.\\.|…)?)|(?:(?:Proc-Type|DEK-Info|Version|Comment|Charset|Hash|MessageID|Subject)[ \\t]*:[^\\r\\n\\\\\"']*(?=[\\r\\n\\\\\"']|$)|-----END [A-Z ]*-----|(?:(?:MI|MH|MC|b3Bl)(?:[A-Za-z0-9+\\/=]|\\\\\\/)*(?!(?:[A-Za-z0-9+\\/=]|\\\\\\/))|(?:[A-Za-z0-9+\\/=]|\\\\\\/){16,}(?!(?:[A-Za-z0-9+\\/=]|\\\\\\/))|(?:[A-Za-z0-9+\\/=]|\\\\\\/)+(?=[ \\t]*(?:[\\r\\n\"'\\x60…]|\\\\(?=[^\\/])|\\.\\.|-----|$)))(?:\\.\\.\\.|…)?)))+)"
];
  expect(SECRET_SHAPE_PATTERNS.map(({ pattern }) => pattern.source)).toEqual(expected);
  expect(SECRET_PATTERNS.map(({ pattern }) => pattern.source)).toEqual(expected);

});

// REGRESSION: fails if diagnostics restores a private credential catalog.
it('shares the exact kernel catalog with scanner consumers', () => {
  expect(SECRET_PATTERNS).toBe(SECRET_SHAPE_PATTERNS);
});

// PARITY: diagnostics keeps identifiers and prose readable under its own policy.
it.each([
  '123e4567-e89b-12d3-a456-426614174000',
  '0123456789abcdef0123456789abcdef01234567',
  'claude-sonnet-4-5-20250929',
  '/Users/alice/project/0123456789abcdef0123456789abcdef01234567.log',
  'ERR-0123456789abcdef0123456789',
])('preserves non-secret context: %s', text => {
  expect(redactSecretShapes({ text, policy: {} })).toEqual({ text, redactions: 0 });
  expect(redactText({ text })).toBe(text);
});

// REGRESSION: fails if redactText stops applying SECRET_SHAPE_PATTERNS.
it('uses credential shapes throughout the text policy', () => {
  const secret = 'AIza' + 'a'.repeat(35);
  expect(redactText({ text: 'credential ' + secret })).toBe('credential [REDACTED]');
});

it.each([
  '-----BEGIN RSA PRIVATE KEY-----\nYm9keQ==\n-----END RSA PRIVATE KEY-----',
  '-----BEGIN RSA PRIVATE KEY-----\nYm9keQ==',
])('suppresses the entire private key body in text: %s', block => {
  expect(redactText({ text: block })).toBe('[REDACTED]');
});
