import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteTraceDatabase } from '../contract.js';
import { readTraceTimeline, type TraceTimeline, type TraceTimelineSelector } from '../reader.js';
import { migrate } from '../schema.js';
import { openTestTraceDatabase } from './trace-database.js';

const incidentId = 'ERR-0123-4567-89AB-CDEF';
const outsideId = 'ERR-0000-0000-0000-0001';

// Insert in a different order than the expected presentation, with ties across kinds and IDs.
const traceFixture = `
INSERT INTO runs (app, scenario, "commit", trace_id, run_id, started_at)
VALUES ('jini', 'checkout', 'abc123', 'trace-1', 'run-1', 90);
INSERT INTO turns (app, scenario, "commit", trace_id, turn_id, started_at)
VALUES ('jini', 'checkout', 'abc123', 'trace-1', 'turn-b', 100),
       ('jini', 'checkout', 'abc123', 'trace-1', 'turn-a', 100);
INSERT INTO tool_calls (app, scenario, "commit", trace_id, turn_id, tool_call_id, name, started_at, is_error)
VALUES ('jini', 'checkout', 'abc123', 'trace-1', 'turn-a', 'call-1', 'save', 100, 1);
INSERT INTO spans (app, scenario, "commit", trace_id, span_id, kind, name, started_at)
VALUES ('jini', 'checkout', 'abc123', 'trace-1', 'span-1', 'operation', 'checkout.save', 100),
       ('jini', 'checkout', 'abc123', 'operation-only', 'span-2', 'operation', 'config.load', 50);
INSERT INTO errors (app, scenario, "commit", trace_id, span_id, error_id, operation, message, occurred_at)
VALUES ('jini', 'checkout', 'abc123', 'trace-1', 'span-1', '${incidentId}', 'checkout.save', 'write failed', 100),
       ('jini', 'checkout', 'abc123', NULL, NULL, '${outsideId}', 'boot', 'config missing', 40);`;

const resumeFixture = `
INSERT INTO runs (app, scenario, "commit", trace_id, run_id, parent_trace_id, started_at)
VALUES ('jini', 'checkout', 'abc123', 'trace-2', 'run-2', 'trace-1', 120),
       ('jini', 'checkout', 'other', 'unrelated-resume', 'run-3', 'trace-1', 140);
INSERT INTO turns (app, scenario, "commit", trace_id, turn_id, started_at)
VALUES ('jini', 'checkout', 'abc123', 'trace-2', 'turn-resumed', 130),
       ('jini', 'checkout', 'other', 'unrelated-resume', 'unrelated-turn', 150);`;

const expectedEvents = [
  ['turn', 'turn-a', 'trace-1', 100],
  ['turn', 'turn-b', 'trace-1', 100],
  ['tool_call', 'call-1', 'trace-1', 100],
  ['span', 'span-1', 'trace-1', 100],
  ['error', incidentId, 'trace-1', 100],
];

function eventKeys(timeline: TraceTimeline) {
  return timeline.events.map(event => [
    event.kind, event.error_id ?? event.tool_call_id ?? event.turn_id ?? event.span_id,
    event.trace_id, event.started_at ?? event.occurred_at,
  ]);
}

function runKeys(timeline: TraceTimeline) {
  return timeline.run.map(row => [row.run_id, row.trace_id, row.parent_trace_id]);
}

describe('readTraceTimeline', () => {
  let db: SqliteTraceDatabase;

  beforeEach(async () => {
    db = openTestTraceDatabase().db;
    await migrate({ db });
    await db.exec({ sql: traceFixture });
  });

  afterEach(async () => { await db.close({}); });

  it.each([
    ['incident ID', { incidentId }],
    ['run ID', { runId: 'run-1' }],
    ['trace ID', { traceId: 'trace-1' }],
  ] satisfies [string, TraceTimelineSelector][])('reads the same ordered timeline by %s', async (_label, by) => {
    const timeline = await readTraceTimeline({ db, by });
    expect(timeline.traces).toEqual(['trace-1']);
    expect(runKeys(timeline)).toEqual([['run-1', 'trace-1', null]]);
    expect(eventKeys(timeline)).toEqual(expectedEvents);
    expect(timeline.events.map(event => event.span_kind)).toEqual([undefined, undefined, undefined, 'operation', undefined]);
    expect(timeline.notice).toBeUndefined();
  });

  it('follows resumed segments from either end within the same tag set', async () => {
    await db.exec({ sql: resumeFixture });
    const root = await readTraceTimeline({ db, by: { incidentId } });
    const resumed = await readTraceTimeline({ db, by: { runId: 'run-2' } });
    expect(root).toEqual(resumed);
    expect(resumed.traces).toEqual(['trace-1', 'trace-2']);
    expect(runKeys(resumed)).toEqual([['run-1', 'trace-1', null], ['run-2', 'trace-2', 'trace-1']]);
    expect(eventKeys(resumed)).toEqual([...expectedEvents, ['turn', 'turn-resumed', 'trace-2', 130]]);
  });

  it('visits each resume trace once when parent links form a cycle', async () => {
    await db.exec({ sql: resumeFixture });
    await db.run({ sql: 'UPDATE runs SET parent_trace_id = ? WHERE trace_id = ?', params: ['trace-2', 'trace-1'] });
    const timeline = await readTraceTimeline({ db, by: { traceId: 'trace-2' } });
    expect(timeline.traces).toEqual(['trace-1', 'trace-2']);
    expect(runKeys(timeline)).toEqual([['run-1', 'trace-1', 'trace-2'], ['run-2', 'trace-2', 'trace-1']]);
    expect(eventKeys(timeline)).toEqual([...expectedEvents, ['turn', 'turn-resumed', 'trace-2', 130]]);
  });

  it('returns only the error row for an incident outside a traced run', async () => {
    expect(await readTraceTimeline({ db, by: { incidentId: outsideId } })).toEqual({
      traces: [], run: [], notice: 'This incident was recorded outside a traced run.',
      events: [{ kind: 'error', app: 'jini', scenario: 'checkout', commit: 'abc123', error_id: outsideId,
        operation: 'boot', label: null, level: null, trace_id: null, span_id: null, message: 'config missing',
        stack: null, attributes: '{}', occurred_at: 40 }],
    });
  });

  it('reads an observability-only trace with no run row', async () => {
    const timeline = await readTraceTimeline({ db, by: { traceId: 'operation-only' } });
    expect(timeline.traces).toEqual(['operation-only']);
    expect(timeline.run).toEqual([]);
    expect(eventKeys(timeline)).toEqual([['span', 'span-2', 'operation-only', 50]]);
  });

  it('finds a resumed run when the requested trace only appears as its parent', async () => {
    await db.exec({ sql: resumeFixture });
    await db.run({ sql: 'UPDATE runs SET parent_trace_id = ? WHERE trace_id = ?', params: ['missing-parent', 'trace-2'] });
    const timeline = await readTraceTimeline({ db, by: { traceId: 'missing-parent' } });
    expect(timeline.traces).toEqual(['missing-parent', 'trace-2']);
    expect(runKeys(timeline)).toEqual([['run-2', 'trace-2', 'missing-parent']]);
    expect(eventKeys(timeline)).toEqual([['turn', 'turn-resumed', 'trace-2', 130]]);
  });

  it('requests a trace or incident ID when a run ID names disconnected traces', async () => {
    await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, run_id, started_at)
      VALUES ('jini', 'checkout', 'abc123', 'trace-disconnected', 'run-1', 150);` });
    expect(await readTraceTimeline({ db, by: { runId: 'run-1' } })).toEqual({
      traces: [], run: [], events: [], notice: 'The run ID matches disconnected traces. Use a trace or incident ID.',
    });
  });

  it.each([
    ['incident ID', { incidentId: "missing' OR 1=1 --" }],
    ['run ID', { runId: 'missing' }],
    ['trace ID', { traceId: 'missing' }],
  ] satisfies [string, TraceTimelineSelector][])('returns a notice and no rows for an unknown %s', async (_label, by) => {
    expect(await readTraceTimeline({ db, by })).toEqual({
      traces: [], run: [], events: [], notice: 'No matching incident, run, or trace was found.',
    });
  });

  it('narrows duplicate IDs by tag and keeps events in the selected tag set', async () => {
    await db.exec({ sql: `INSERT INTO turns (app, scenario, "commit", trace_id, turn_id, started_at)
      VALUES ('jini', 'checkout', 'other', 'trace-1', 'unrelated-turn', 80);` });
    const by = { traceId: 'trace-1' };
    expect(await readTraceTimeline({ db, by })).toEqual({
      traces: [], run: [], events: [], notice: 'The ID matches multiple tag sets. Narrow the lookup by app, scenario, or commit.',
    });
    const timeline = await readTraceTimeline({ db, by }, { app: 'jini', scenario: 'checkout', commit: 'abc123' });
    expect(timeline.traces).toEqual(['trace-1']);
    expect(eventKeys(timeline)).toEqual(expectedEvents);
  });
});

it('shows successful runs with errors and the wrapper link beside the single inner call', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  await migrate({ db });
  await db.exec({ sql: traceFixture });
  await db.exec({ sql: "UPDATE runs SET outcome='succeeded', tool_errors=1" });
  await db.exec({ sql: "INSERT INTO run_activity (app,scenario,\"commit\",trace_id,event_id,label,tool_call_id,wrapper_id) VALUES ('jini','checkout','abc123','trace-1','link','delegated_wrapper','call-1','outer')" });
  const timeline = await readTraceTimeline({ db, by: { runId: 'run-1' } });
  expect(timeline.run[0]).toMatchObject({ outcome: 'succeeded', outcome_label: 'Finished with 1 tool error.' });
  expect(timeline.events).toContainEqual(expect.objectContaining({ kind: 'run_activity', wrapper_id: 'outer', tool_call_id: 'call-1' }));
});

it('reads a pre-activity v1 trace on a read-only connection', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  await migrate({ db });
  await db.exec({ sql: traceFixture });
  await db.exec({ sql: 'DROP TABLE run_activity' });
  await db.exec({ sql: 'PRAGMA query_only = ON' });
  expect(eventKeys(await readTraceTimeline({ db, by: { traceId: 'trace-1' } }))).toEqual(expectedEvents);
});
