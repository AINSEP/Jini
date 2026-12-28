import { expect, test } from 'vitest';
import { pageMessageRedactorSource, redactPageMessage } from '../redaction/page-message.js';
import { pageCases, sensitiveCases } from './page-message.fixtures.js';

test.each(pageCases)('bounded page message %#', (text, limit, expected) => {
  expect(redactPageMessage({ text, limit })).toBe(expected);
});

test.each(sensitiveCases)('masks sensitive message %#', text => {
  expect(redactPageMessage({ text, limit: 500 })).toBe('[REDACTED]');
});

test.each([-1, 0.5, Infinity, NaN, 2 ** 53, '5', null])('rejects invalid limit %#', limit => {
  expect(() => redactPageMessage({ text: '', limit: limit as number })).toThrow(RangeError);
});

test('does not convert an arbitrary thrown object', () => {
  const fail = () => { throw new Error('unexpected conversion'); };
  const text = { toString: fail, toJSON: fail } as unknown as string;
  expect(redactPageMessage({ text, limit: 500 })).toBe('');
});

test('returns a fixed expression safe for inline script', () => {
  expect(pageMessageRedactorSource()).toBe('(' + redactPageMessage.toString() + ')');
  expect(pageMessageRedactorSource()).not.toMatch(/<\/script/i);
  expect(pageMessageRedactorSource()).not.toMatch(/\beval\b|\bFunction\b/);
});

test.each([
  'exp:192.0.2.10:8081', 'exp:dev.example.test', 'wss:socket.example.test', 'WSS:socket.example.test?room=1', '"wss:socket.example.test"',
])('masks a location written without slashes: %s', text => {
  const run = new Function('return ' + pageMessageRedactorSource())() as typeof redactPageMessage;
  for (const redact of [redactPageMessage, run]) {
    expect(redact({ text: `failed at ${text} today`, limit: 500 })).toBe('failed at [REDACTED] today');
  }
});

test.each([
  'claim exp: 1700000000', 'the wss: scheme is required', "only 'wss:' is allowed", 'Math.exp:2', 'regexp:abc',
])('leaves prose that only names a scheme: %s', text => {
  expect(redactPageMessage({ text, limit: 500 })).toBe(text);
});
