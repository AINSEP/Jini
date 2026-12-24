import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };

it('leaves no row for a fast, successful request that asked to be quiet, and keeps every other one', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trace-quiet-'));
  const path = join(directory, 'trace.sqlite');
  const store = createSqliteTraceStore({ path, tags, open: () => openTestTraceDatabase(path).db });
  let time = 1_000;
  const port = createSqliteTraceObservabilityPort({ store }, { now: () => time });
  const request = (routePattern: string, { statusCode = 200, took = 1, quietWhenFast = true } = {}) => {
    const tracker = port.trackRequest({ method: 'POST', path: 'unmatched' });
    time += took;
    tracker.end({ statusCode, routePattern, ...(quietWhenFast ? { quietWhenFast } : {}) });
  };
  try {
    request('/fast');
    request('/at-the-limit', { took: 50 });
    request('/failed', { statusCode: 500 });
    request('/refused', { statusCode: 400 });
    request('/slow', { took: 51 });
    request('/unmarked', { quietWhenFast: false });
    await store.flush({});
    const reader = openTestTraceDatabase(path);
    const rows = await reader.db.query({ sql: `SELECT json_extract(attributes, '$."http.route"') AS route FROM spans ORDER BY route` });
    expect(rows.map(row => (row as { route: string }).route)).toEqual(['/failed', '/refused', '/slow', '/unmarked']);
    reader.db.close({});
  } finally {
    await store.close({});
    await rm(directory, { recursive: true, force: true });
  }
});

it('names a request from its method until a safe route pattern is available', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ path: ':memory:', tags, open: () => db });
  const port = createSqliteTraceObservabilityPort({ store });
  const request = port.trackRequest({ method: 'GET', path: '/projects/individual?view=detail' });
  const rows = () => db.query({ sql: 'SELECT name, attributes FROM spans ORDER BY name' });

  await store.flush({});
  expect(await rows()).toEqual([{ name: 'GET', attributes: '{"http.method":"GET"}' }]);

  request.end({ statusCode: 200, routePattern: '/projects/:id?view=detail#section' });
  port.trackRequest({ method: 'GET', path: '/projects/elsewhere' }).end({ statusCode: 404, routePattern: '/projects/1234567890' });
  await store.flush({});
  const [unmatched, matched] = await rows();
  expect(unmatched?.name).toBe('GET');
  expect(JSON.parse(String(unmatched?.attributes))).not.toHaveProperty(['http.route']);
  expect(matched?.name).toBe('GET /projects/:id');
  expect(JSON.parse(String(matched?.attributes))).toHaveProperty(['http.route'], '/projects/:id');
});
