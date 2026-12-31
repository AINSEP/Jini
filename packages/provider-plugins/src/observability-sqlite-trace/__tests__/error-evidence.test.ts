import { expect, it } from 'vitest';
import { readSqliteTraceConfiguration } from '../configuration.js';
import { errorEvidence } from '@jini-ai/core/errors/group';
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

  expect(settings.errorText).toBe(kept);
  expect(store.errorText).toBe(kept);
});

it('keeps the cause code and first frame even with a long outer stack', async () => {
  using database = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => database.db, path: ':memory:', tags, exactSecrets: ['violet-planet'] });
  const cause = Object.assign(new RangeError('offline violet-planet'), { code: 'E_IO' });
  cause.stack = 'RangeError: offline violet-planet\n    at read (/lib/read.js:5:6)';
  const error = new Error('dispatch failed', { cause });
  error.stack = 'Error: dispatch failed' + '\n    at dispatch (/lib/dispatch.js:1:2)'.repeat(1200);
  createSqliteTraceObservabilityPort({ store }).reportError({ error, context: { operation: 'dispatch' } });
  await store.flush({});
  const [row] = await database.db.query({ sql: 'SELECT stack FROM errors' });
  await store.close({});
  expect(row?.stack).toContain('RangeError [E_IO]');
  expect(row?.stack).toContain('offline');
  expect(row?.stack).toContain('read.js:5:6');
  expect(row?.stack).not.toContain('violet-planet');
});
