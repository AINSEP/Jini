import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };
const NOW = 100_000_000;

it.each([
  ['ended_unexpectedly', 'The process stopped unexpectedly.'],
  ['oom', 'The process ran out of memory.'],
  ['killed', 'The process was forcibly stopped.'],
  [null, 'The process crashed.'],
] as const)('describes an untyped crash and preserves its reason (%s)', async (reason, sentence) => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-crash-'));
  const path = join(folder, 'trace.sqlite');
  const store = createSqliteTraceStore({ path, tags, open: () => openTestTraceDatabase(path).db });
  const reader = createTraceObservabilityReader({ path, beforeRead: () => store.flush({}), now: () => NOW });
  try {
    store.signals.record({ kind: 'process_crash', at: NOW, crashId: 'untyped', role: 'main',
      launchId: null, reason, exitCode: null, appVersion: null });
    const { rows } = await reader.readCrashes({});
    expect(rows[0]).toMatchObject({ errorType: null, reason, message: expect.stringContaining(sentence) });
  } finally {
    await store.close({});
    rmSync(folder, { recursive: true, force: true });
  }
});
