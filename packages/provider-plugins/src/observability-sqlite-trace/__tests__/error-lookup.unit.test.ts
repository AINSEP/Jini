import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createSqliteObservabilityProvider } from '../index.js';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { migrate } from '../schema.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'lookup', commit: 'one' };

let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'trace-lookup-')); });
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

it('says whether an id is stored, was removed by the age limit, or cannot be told', async () => {
  const path = join(folder, 'trace.sqlite');
  using database = openTestTraceDatabase(path);
  const { db } = database;
  await migrate({ db });
  await db.run({ sql: `INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at, trace_id)
    VALUES ('test', 'lookup', 'one', 'old', 'dispatch', 'cause', 1, NULL),
           ('test', 'lookup', 'one', 'kept', 'dispatch', 'cause', ?, 'trace-1')`, params: [Date.now()] });
  const lease = createSqliteObservabilityProvider({ ...tags, path, maxAgeMs: '60000' }, { open: () => ({
    ...db, close: () => { /* The fixture owns the connection. */ },
  }) });
  lease.port.reportError({ error: new Error('recent'), context: { operation: 'dispatch', incidentId: 'recent' } });
  await lease.dispose({});
  const reader = createTraceObservabilityReader({ path });

  expect(await reader.readError!({ errorId: 'old' })).toEqual({ row: null, outcome: 'expired' });
  expect(await reader.readError!({ errorId: 'never' })).toEqual({ row: null, outcome: 'unknown' });
  expect(await reader.readError!({ errorId: 'kept' })).toMatchObject({
    outcome: 'found', row: { errorId: 'kept', traceId: 'trace-1' }, steps: { spans: [], truncated: false },
  });
});
