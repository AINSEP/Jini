import { afterEach, beforeEach, expect, it } from 'vitest';
import type { SqliteTraceDatabase } from '../contract.js';
import { readTraceTimeline } from '../reader.js';
import { migrate } from '../schema.js';
import { openTestTraceDatabase } from './trace-database.js';

const incidentId = 'ERR-1234-ABCD-1234-0001';
const attributes = JSON.stringify({ 'agent.run.id': 'run-a' });
let db: SqliteTraceDatabase;

beforeEach(async () => {
  db = openTestTraceDatabase().db;
  await migrate({ db });
  await db.exec({ sql: `
    INSERT INTO runs (app, scenario, "commit", trace_id, run_id, started_at)
      VALUES ('demo', 's', 'v1', 'chat', 'run-a', 10), ('demo', 's', 'v2', 'other', 'run-a', 11);
    INSERT INTO spans (app, scenario, "commit", trace_id, span_id, kind, name, started_at, attributes)
      VALUES ('demo', 's', 'v1', 'http', 'request', 'http.request', 'POST /rpc', 12, '{}'),
             ('demo', 's', 'v1', 'http', 'tool', 'operation', 'tool.call', 13, '${attributes}'),
             ('demo', 's', 'v2', 'foreign', 'tool', 'operation', 'tool.call', 14, '${attributes}');
    INSERT INTO errors (app, scenario, "commit", trace_id, span_id, error_id, operation, message, occurred_at)
      VALUES ('demo', 's', 'v1', 'http', 'tool', '${incidentId}', 'tool.call', 'timed out', 15);` });
});

afterEach(async () => { await db.close({}); });

const byIncident = () => readTraceTimeline({ db, by: { incidentId } });
const byRun = () => readTraceTimeline({ db, by: { runId: 'run-a' } }, { commit: 'v1' });

it('links a detached HTTP tool incident and its approval evidence both ways within one tag set', async () => {
  await db.run({ sql: "UPDATE spans SET attributes = ? WHERE span_id = 'tool' AND trace_id = 'http'",
    params: [JSON.stringify({ 'agent.run.id': 'run-a', 'tool.frontend_approval': 'approved' })] });
  const timeline = await byIncident();
  expect(timeline).toEqual(await byRun());
  expect(timeline.traces).toEqual(['chat', 'http']);
  expect(timeline.run.map(run => run.run_id)).toEqual(['run-a']);
  expect(timeline.events.map(event => event.error_id ?? event.span_id)).toEqual(['request', 'tool', incidentId]);
  expect(JSON.parse(String(timeline.events[1]?.attributes))).toEqual({ 'agent.run.id': 'run-a', 'tool.frontend_approval': 'approved' });
});

it('uses an explicit tool error owner when no tool span was stored', async () => {
  await db.exec({ sql: "DELETE FROM spans WHERE span_id = 'tool'" });
  await db.run({ sql: "UPDATE errors SET operation = 'tool.call', attributes = ?", params: [attributes] });
  expect((await byIncident()).traces).toEqual(['chat', 'http']);
  expect((await byRun()).events.map(event => event.kind)).toEqual(['span', 'error']);
});

it.each(['bad-json', '{}', '{"agent.run.id":42}', '{"agent.run.id":"run-a","agent.run.id":"run-b"}'])(
  'leaves malformed or ambiguous tool ownership detached (%s)', async value => {
    await db.run({ sql: "UPDATE spans SET attributes = ? WHERE span_id = 'tool'", params: [value] });
    expect((await byIncident()).run).toEqual([]);
    expect((await byRun()).traces).toEqual(['chat']);
  },
);

it('refuses conflicting owners and ignores matching attributes on unrelated operations', async () => {
  await db.exec({ sql: `
    UPDATE errors SET operation = 'tool.call', attributes = '{"agent.run.id":"run-b"}';
    INSERT INTO spans (app, scenario, "commit", trace_id, span_id, kind, name, started_at, attributes)
      VALUES ('demo', 's', 'v1', 'unrelated', 'config', 'operation', 'preferences', 13, '${attributes}');` });
  expect((await byIncident()).run).toEqual([]);
  expect((await byRun()).traces).toEqual(['chat']);
});

it('cannot merge disconnected conversations with a reused run ID', async () => {
  await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, run_id)
    VALUES ('demo', 's', 'v1', 'second-chat', 'run-a');` });
  expect((await byIncident()).run).toEqual([]);
  expect((await byRun()).notice).toBe('The run ID matches disconnected traces. Use a trace or incident ID.');
});

it('keeps explicit resume links authoritative over conflicting tool ownership', async () => {
  await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, run_id, parent_trace_id)
    VALUES ('demo', 's', 'v1', 'resumed', 'other-run', 'http');` });
  expect((await byIncident()).traces).toEqual(['http', 'resumed']);
  expect((await byRun()).traces).toEqual(['chat']);
});

it.each(['[REDACTED:exact_secret]', 'r'.repeat(512)])('cannot use masked or potentially truncated identifiers to join traces', async runId => {
  await db.run({ sql: 'UPDATE runs SET run_id = ?', params: [runId] });
  await db.run({ sql: "UPDATE spans SET attributes = ? WHERE span_id = 'tool'", params: [JSON.stringify({ 'agent.run.id': runId })] });
  expect((await byIncident()).traces).toEqual(['http']);
});

it('accepts the run tracker’s typed owner when the incident has no attributes', async () => {
  await db.exec({ sql: "UPDATE spans SET kind = 'agent.run', name = 'invoke_agent' WHERE span_id = 'tool'" });
  expect((await byIncident()).traces).toEqual(['chat', 'http']);
});
