import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSqliteTraceDatabase } from '../load.js';
import { createSqliteTraceStore } from '../store.js';
import { V1_SCHEMA } from './trace-database.js';

let root: string;
let path: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jini-trace-file-'));
  path = join(root, 'trace.sqlite');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** One run written through the store, with every failure it reported. */
async function record() {
  const onFailure = vi.fn();
  const tags = { app: 'test', scenario: 'file', commit: 'one' };
  const store = createSqliteTraceStore({ open: openSqliteTraceDatabase, path, tags }, { onFailure });
  store.recordAiTrace({ event: { kind: 'run_started', traceId: 't1', runId: 'r1', at: 1, agentId: 'agent-one',
    provider: 'provider-one', model: 'm', sessionId: null, input: null, tags: [] } });
  await store.flush({});
  await store.close({});
  return onFailure;
}

function read(sql: string) {
  using db = new DatabaseSync(path, { readOnly: true });
  return db.prepare(sql).all();
}

it.each(['DELETE', 'WAL'])('refuses an application database in %s mode and leaves it unchanged', async mode => {
  // Its own tool_calls table must not pass for the trace store's.
  const app = new DatabaseSync(path);
  try {
    app.exec(`PRAGMA journal_mode = ${mode}; CREATE TABLE tool_calls (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE users (name TEXT); INSERT INTO users VALUES ('sample')`);
    const before = await readFile(path);
    const onFailure = await record();
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      kind: 'migration_failed', 'db.sqlite.error_code': 'sqlite_trace_not_a_trace_file',
      error: expect.objectContaining({
        code: 'sqlite_trace_not_a_trace_file',
        message: "SQLite trace refused the file: it holds tables but none of the trace store's own, so it looks like another database. No trace table was added. Set the trace path to a new file or to an existing trace file (code sqlite_trace_not_a_trace_file). The batch was dropped.",
      }),
    });
    expect(await readFile(path)).toEqual(before);
    expect(read('PRAGMA journal_mode')).toEqual([{ journal_mode: mode.toLowerCase() }]);
  } finally {
    app.close();
  }
});

it('opens a new file', async () => {
  expect(await record()).not.toHaveBeenCalled();
  expect(read('SELECT run_id FROM runs')).toEqual([{ run_id: 'r1' }]);
});

it('opens a trace file made by version 1', async () => {
  const old = new DatabaseSync(path);
  old.exec(V1_SCHEMA);
  old.close();
  expect(await record()).not.toHaveBeenCalled();
  expect(read('SELECT run_id FROM runs')).toEqual([{ run_id: 'r1' }]);
  expect(read('PRAGMA user_version')).toEqual([{ user_version: 5 }]);
});
