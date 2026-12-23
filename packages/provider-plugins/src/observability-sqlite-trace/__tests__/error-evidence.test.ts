import { expect, it } from 'vitest';
import { readSqliteTraceConfiguration } from '../configuration.js';
import { errorEvidence } from '../error-evidence.js';
import { createSqliteTraceStore } from '../store.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'errors', commit: 'one' };

async function storedError({ errorText }: { errorText: 'type' | 'redacted' }) {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags, capture: 'metadata', errorText });
  const cause = new RangeError('private cause');
  const error = Object.assign(new TypeError('private request\n    at private (/words:1:1)', { cause }), { code: 'E_BAD' });
  createSqliteTraceObservabilityPort({ store }).reportError({
    error: new AggregateError([error], 'private group'), context: { operation: 'dispatch', incidentId: 'error-1' },
  });
  await store.flush({});
  const [row] = await db.query({ sql: 'SELECT message, stack FROM errors' });
  return { message: String(row?.message), stack: String(row?.stack) };
}

it('keeps types, codes and code locations without any message in metadata capture', async () => {
  const { message, stack } = await storedError({ errorText: 'type' });
  expect(message).toBe('AggregateError');
  expect(stack).toContain('Member 1: TypeError [E_BAD]');
  expect(stack).toContain('Caused by: RangeError');
  expect(stack).toContain('error-evidence.test.ts');
  expect(stack).not.toContain('private');
});

it('keeps the message when the host asks for redacted error text', async () => {
  expect((await storedError({ errorText: 'redacted' })).message).toBe('private group');
});

it('skips a stack line too long to be a frame', () => {
  const error = new Error('x');
  error.stack = `Error: x\n    at ${'a:1:1 '.repeat(400)}(/words:1:1)\n    at short (/words:2:2)`;
  expect(errorEvidence({ error, keepMessage: false }).stack).toBe('Error\n    at short (/words:2:2)');
});

it.each([['full', 'redacted'], ['metadata', 'type']] as const)("the 'capture' choice follows the capture level: %s keeps %s", (capture, kept) => {
  const settings = readSqliteTraceConfiguration({ settings: { path: ':memory:', capture, errorText: 'capture' } });
  const store = createSqliteTraceStore({ open: () => openTestTraceDatabase(':memory:').db, path: ':memory:', tags, capture, errorText: settings.errorText });

  expect(settings).not.toHaveProperty('errorText');
  expect(store.errorText).toBe(kept);
});
