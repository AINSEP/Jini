import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';
import { pageSecretRedactionRules, redactPageSecretText, redactSecretShapes } from '../redaction/secrets-only.js';

test('the serialized page function applies the strict policy without module bindings', () => {
  const vendorKey = 'ghp_' + '0'.repeat(36);
  const text = [
    `key ${vendorKey} at /var/test`,
    'API_KEY: abcdef123456789',
    'Authorization: Bearer abcd1234efgh5678',
    'https://example.test/?token=abc123',
  ].join('\n');
  const expected = [
    'key [REDACTED:credential] at /var/test',
    'API_KEY: [REDACTED:labeled_secret]',
    'Authorization: Bearer [REDACTED:auth_header]',
    'https://example.test/?token=[REDACTED:labeled_secret]',
  ].join('\n');
  const evaluate = runInNewContext(`(${redactPageSecretText.toString()})`) as typeof redactPageSecretText;
  const rules: ReturnType<typeof pageSecretRedactionRules> = JSON.parse(JSON.stringify(pageSecretRedactionRules()));
  expect(evaluate({ text, rules })).toBe(expected);
  expect(evaluate({ text: expected, rules })).toBe(expected);
  expect(redactSecretShapes({ text, policy: {} })).toEqual({ text: expected, redactions: 4 });
});
