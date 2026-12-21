import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createAiTraceRecorder } from '@jini-ai/core/contracts/ai-trace';
import { createDefaultLocalObservability } from '../default.js';

it('records tracker operations and recorder events in the same default trace file', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'jini-default-observability-'));
  const local = createDefaultLocalObservability({ appName: 'test-app', dataDir });
  try {
    await local.tracker.trace({ name: 'test.operation', run: () => 'result' });
    const recorder = createAiTraceRecorder({ sink: local.aiTraceSink, runId: 'test-run', agentId: 'test-agent' });
    await recorder.runStarted({});
    await local.close();
    using db = new DatabaseSync(join(dataDir, 'traces', 'test-app.sqlite'), { readOnly: true });
    expect(db.prepare('SELECT COUNT(*) AS count FROM spans').get()?.count).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS count FROM ai_trace_events').get()?.count).toBe(1);
  } finally {
    await local.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
