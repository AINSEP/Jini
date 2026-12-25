import { describe, expect, it } from 'vitest';

import { redactSecrets } from '../redact.js';

// Made-up values built at runtime; no credential literal enters the repository.
const value = 'abc123'.repeat(4);
const second = 'Zy9'.repeat(4);
const MASK = '[REDACTED:labeled_secret]';
const redact = (input: string): string => redactSecrets({ input }, { redactPii: false });

describe('redactSecrets: lists under a secret name', () => {
  it.each([
    [`password=[["${value}", "${second}"]]`, `password=[["${MASK}", "${MASK}"]]`],
    [`password=[${value}, "${second}"]`, `password=${MASK} "${MASK}"]`],
    [`password: [null, "${value}"]`, `password: ${MASK} "${MASK}"]`],
    [`rawHeaders: ['Cookie', 'sid=${value}', 'Host', 'example.test']`, `rawHeaders: ['Cookie', '${MASK}', 'Host', 'example.test']`],
    [`headers["cookie"] = ["sid=${value}", "t=${second}"]`, `headers["cookie"] = ["${MASK}", "${MASK}"]`],
  ])('masks every value in %s', (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it('keeps a list of header names readable', () => {
    const names = "redact: ['authorization', 'cookie', 'set-cookie']";
    expect(redact(names)).toBe(names);
  });

});
