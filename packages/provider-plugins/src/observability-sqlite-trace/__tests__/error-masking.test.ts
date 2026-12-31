import { expect, it } from 'vitest';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };

it('hides private details in a stored error message and stack', async () => {
  using memory = openTestTraceDatabase();
  const db = { ...memory.db, close: () => {} };
  const store = createSqliteTraceStore({
    open: () => db, path: ':memory:', tags, errorText: 'redacted', exactSecrets: ['orchid-lantern'], homeDir: '/srv/people/dana',
  });
  store.recordError({
    errorId: 'e1', operation: 'save', occurredAt: 1_700_000_000_000,
    message: 'orchid-lantern refused for person@example.com at 1700000000',
    stack: 'Error\n    at save (/srv/people/dana/app/store.js:1:2)\n    at run (/Users/alice/app/run.js:3:4)',
  });
  await store.flush({});

  expect(await db.query({ sql: 'SELECT message, stack FROM errors' })).toEqual([{
    message: '[REDACTED:exact_secret] refused for [REDACTED:email] at 1700000000',
    stack: 'Error\n    at save (~/app/store.js:1:2)\n    at run (~/app/run.js:3:4)',
  }]);
  await store.close({});
});

it('keeps the masked message without errorText, whatever the capture, unless the host asks for type', async () => {
  // What the store says it applies, and what it then saves for a reported error.
  const applied = async (options: Partial<Parameters<typeof createSqliteTraceStore>[0]>) => {
    using memory = openTestTraceDatabase();
    const db = { ...memory.db, close: () => {} };
    const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags, ...options });
    const error = new Error('private note');
    error.stack = 'Error: private note\n    at save (/srv/app/store.js:1:2)';
    createSqliteTraceObservabilityPort({ store }).reportError({ error, context: { operation: 'save' } });
    await store.flush({});
    const rows = await db.query({ sql: 'SELECT message, stack FROM errors' });
    await store.close({});
    return { errorText: store.errorText, rows };
  };
  const kept = { errorText: 'redacted', rows: [{ message: 'private note', stack: 'Error: private note\n    at save (/srv/app/store.js:1:2)' }] };
  const dropped = { errorText: 'type', rows: [{ message: 'Error', stack: 'Error\n    at save (/srv/app/store.js:1:2)' }] };

  expect(await applied({})).toEqual(kept);
  expect(await applied({ capture: 'metadata' })).toEqual(kept);
  expect(await applied({ capture: 'off' })).toEqual(kept);
  expect(await applied({ errorText: 'type' })).toEqual(dropped);
  expect(await applied({ capture: 'full', errorText: 'type' })).toEqual(dropped);
  expect(await applied({ capture: 'metadata', errorText: 'redacted' })).toEqual(kept);
});

it('defaults a direct store to metadata and keeps error text independent', async () => {
  using memory = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => memory.db, path: ':memory:', tags });
  try {
    expect(store).toMatchObject({ capture: 'metadata', errorText: 'redacted' });
  } finally { await store.close({}); }
});
