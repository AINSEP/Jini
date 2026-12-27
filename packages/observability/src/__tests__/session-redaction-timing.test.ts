import { expect, test } from 'vitest';
import { redactPageMessage, redactSecretShapes } from '../redaction/secrets-only.js';

const size = 100_000;
const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length));
const inputs = [
  fill('session'), 'session' + ' '.repeat(size), 'session=' + ' '.repeat(size), 'session="' + fill('a\\'),
  fill('session="'), fill("session='x "), fill('session: '), fill('a-session='), 'session=' + fill('[REDACTED]'),
];

test.each(inputs.map((text, at) => [at, text] as const))('stays fast on long session input %#', (_at, text) => {
  const started = performance.now();
  redactPageMessage({ text, limit: 500 });
  redactSecretShapes({ text, policy: {} });
  // Generous for a slow runner; quadratic matching takes far longer at this size.
  expect(performance.now() - started).toBeLessThan(2000);
});
