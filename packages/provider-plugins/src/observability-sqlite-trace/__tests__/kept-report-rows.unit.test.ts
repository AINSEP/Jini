import { expect, it } from 'vitest';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const id = 'ERR-1a2b-3c4d-5e6f-7a8b';

it.each([{ origin: 'server' as const }, {}])('leaves a saved error and its facts alone for a report that must not replace it (%o)', async first => {
  const database = openTestTraceDatabase();
  using _database = database;
  const store = createSqliteTraceStore({ tags: { app: 'test', scenario: 'checkout', commit: 'one' }, open: () => database.db, path: ':memory:' });
  const base = { errorId: id, operation: 'save', occurredAt: 5 };
  // Also a placeholder, which a later report would otherwise upgrade.
  store.recordError({ ...base, ...first, message: 'from the server', synthetic: true });
  store.recordError({ ...base, message: 'from a page', origin: 'page', thrown: new TypeError('x'), keepExisting: true });
  await store.flush({});
  expect(await database.db.query({ sql: 'SELECT message FROM errors' })).toEqual([{ message: 'from the server' }]);
  const facts = await database.db.query({ sql: 'SELECT origin FROM error_facts WHERE origin = ?', params: ['page'] });
  expect(facts).toEqual([]);
});

it('saves such a report, with its facts, when nothing has its ID', async () => {
  const database = openTestTraceDatabase();
  using _database = database;
  const store = createSqliteTraceStore({ tags: { app: 'test', scenario: 'checkout', commit: 'one' }, open: () => database.db, path: ':memory:' });
  store.recordError({ errorId: id, operation: 'save', occurredAt: 5, message: 'from a page', origin: 'page', thrown: new TypeError('x'), keepExisting: true });
  await store.flush({});
  expect(await database.db.query({ sql: 'SELECT error_id, message FROM errors' })).toEqual([{ error_id: id, message: 'from a page' }]);
  expect(await database.db.query({ sql: 'SELECT origin, type FROM error_facts' })).toEqual([{ origin: 'page', type: 'TypeError' }]);
});

it.each([
  { name: 'a real report', later: { origin: 'server' as const, thrown: new RangeError('y') }, facts: [{ origin: 'server', type: 'RangeError' }] },
  { name: 'a placeholder', later: { synthetic: true }, facts: [] },
])('lets $name replace a row saved under an ID from outside', async ({ later, facts }) => {
  const database = openTestTraceDatabase();
  using _database = database;
  const store = createSqliteTraceStore({ tags: { app: 'test', scenario: 'checkout', commit: 'one' }, open: () => database.db, path: ':memory:' });
  const base = { errorId: id, operation: 'save', occurredAt: 5 };
  store.recordError({ ...base, message: 'from a page', stack: 'page stack', origin: 'page', thrown: new TypeError('x'), keepExisting: true });
  store.recordError({ ...base, ...later, message: 'from the server' });
  // A second page report changes nothing.
  store.recordError({ ...base, message: 'from a page again', origin: 'page', thrown: new TypeError('x'), keepExisting: true });
  await store.flush({});
  expect(await database.db.query({ sql: 'SELECT message, stack, provisional FROM errors' }))
    .toEqual([{ message: 'from the server', stack: null, provisional: null }]);
  expect(await database.db.query({ sql: 'SELECT origin, type FROM error_facts' })).toEqual(facts);
});
