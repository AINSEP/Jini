import { expect, it } from 'vitest';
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

it('follows capture without errorText, and lets a given errorText win over full capture', async () => {
  const open = () => { throw new Error('never opened'); };
  const applied = async (options: Partial<Parameters<typeof createSqliteTraceStore>[0]>) => {
    const store = createSqliteTraceStore({ open, path: ':memory:', tags, ...options });
    await store.close({});
    return store.errorText;
  };
  expect(await applied({})).toBe('redacted');
  expect(await applied({ capture: 'metadata' })).toBe('type');
  expect(await applied({ errorText: 'type' })).toBe('type');
  expect(await applied({ capture: 'metadata', errorText: 'redacted' })).toBe('redacted');
});
