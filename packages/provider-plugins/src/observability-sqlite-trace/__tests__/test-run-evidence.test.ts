import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

it('isolates concurrent request, database, tool and error records in one read per test', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'test-run-trace-'));
  const path = join(folder, 'trace.sqlite');
  const store = createSqliteTraceStore({
    path, open: () => openTestTraceDatabase(path).db, tags: { app: 'test', scenario: 'test', commit: 'test' },
  });
  const port = createSqliteTraceObservabilityPort({ store });
  const reader = createTraceObservabilityReader({ path, beforeRead: () => store.flush({}) });
  const first = 'abcd'.repeat(8);
  const second = 'bcde'.repeat(8);

  async function recordTest(id: string, name: string) {
    const request = port.trackRequest({ path: '/test', method: 'POST' }, {
      traceparent: `00-${id}-abababababababab-01`, testRunName: name,
    });
    await request.run!(async () => {
      await Promise.resolve();
      const query = port.trackDbQuery({ system: 'sqlite' });
      query.end({ operation: 'select', table: name });
      const parentTrace = port.activeTraceIds?.({});
      if (parentTrace === undefined) throw new Error('Test request did not establish a trace.');
      store.recordAiTrace({ event: {
        kind: 'run_started', traceId: `ai-${name}`, runId: name, at: 20, agentId: 'agent', provider: null,
        model: null, sessionId: null, input: null, tags: [], parentTrace,
      } });
      store.recordAiTrace({ event: {
        kind: 'tool_call', traceId: `ai-${name}`, toolCallId: `tool-${name}`, turnId: 'turn', name,
        input: null, output: null, isError: false, errorClass: null, startedAt: 20, endedAt: 25,
      } });
      if (id === second) port.reportError({ error: new Error('isolated incident'), context: { operation: name } });
    });
    request.end({ statusCode: 200, routePattern: '/test', quietWhenFast: true });
  }

  try {
    await Promise.all([recordTest(first, 'first'), recordTest(second, 'second')]);
    const a = await reader.readTestRun({ testRunId: first });
    const b = await reader.readTestRun({ testRunId: second });
    expect(a).toMatchObject({ testName: 'first', truncated: false });
    expect(b).toMatchObject({ testName: 'second', truncated: false });
    expect(a.records.map(row => row.kind).sort()).toEqual(['run', 'span', 'span', 'tool']);
    expect(b.records.map(row => row.kind).sort()).toEqual(['error', 'run', 'span', 'span', 'tool']);
    expect(a.records).toContainEqual(expect.objectContaining({ kind: 'span', name: 'select first' }));
    expect(b.records).toContainEqual(expect.objectContaining({ kind: 'span', name: 'select second' }));
    expect(a.records.find(row => row.kind === 'tool')).toMatchObject({ name: 'first', durationMs: 5 });
    expect(b.records.find(row => row.kind === 'tool')).toMatchObject({ name: 'second', durationMs: 5 });
    expect(b.records.find(row => row.kind === 'error')).toMatchObject({ name: 'second', failed: true });
    expect(await reader.readTestRun({ testRunId: second, limit: 1 })).toMatchObject({ truncated: true });
    expect(await reader.readTestRun({ testRunId: 'cdef'.repeat(8) })).toMatchObject({ testName: null, records: [] });
  } finally {
    await store.close({});
    rmSync(folder, { recursive: true, force: true });
  }
});
