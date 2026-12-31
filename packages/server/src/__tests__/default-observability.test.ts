import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { createAiTraceRecorder, createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import { createDefaultLocalObservability } from '../observability/default.js';

it('records tracker operations and recorder events in the same default trace file', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'jini-default-observability-'));
  const local = createDefaultLocalObservability({ appName: 'test-app', dataDir, openLocalTrace: openDefaultLocalTrace });
  try {
    await local.tracker.trace({ name: 'test.operation', run: () => 'result' });
    const recorder = createAiTraceRecorder({ sink: local.aiTraceSink, runId: 'test-run', agentId: 'test-agent' });
    recorder.start({});
    await local.close();
    using db = new DatabaseSync(join(dataDir, 'traces', 'test-app.sqlite'), { readOnly: true });
    expect(db.prepare('SELECT COUNT(*) AS count FROM spans').get()?.count).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS count FROM runs').get()?.count).toBe(1);
  } finally {
    await local.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('keeps both extra sinks when the optional local SQLite provider is unavailable', async () => {
  const end = vi.fn();
  const ai = createRecordingAiTraceSink({});
  const local = createDefaultLocalObservability({ appName: 'test', dataDir: '.', openLocalTrace: () => undefined }, {
    extraSinks: [{ ...createNoopObservabilityPort({}), trackOperation: () => ({ end, run: work => work() }) }],
    aiTraceSinks: [ai],
  });
  await local.tracker.trace({ name: 'studio.publish', run: () => undefined });
  createAiTraceRecorder({ sink: local.aiTraceSink, runId: 'fallback-run', agentId: 'test' }).start({});
  await local.close();

  expect(end).toHaveBeenCalledOnce();
  expect(ai.events).toEqual([expect.objectContaining({ kind: 'run_started', runId: 'fallback-run' })]);
});

it('stores reported failures separately in the shared local preset', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'server-record-'));
  const local = createDefaultLocalObservability({ appName: 'fixture', dataDir, openLocalTrace: openDefaultLocalTrace });
  try {
    await local.observability.reportError({ error: new Error('Failed password=fixture123'), context: { operation: 'save' } });
    await local.close();
    using db = new DatabaseSync(join(dataDir, 'failure-records', 'fixture.sqlite'), { readOnly: true });
    const errors = db.prepare('SELECT message FROM errors').all();
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).not.toContain('fixture123');
    expect(db.prepare('SELECT count(*) AS n FROM spans').get()?.n).toBe(0);
  } finally {
    await local.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
