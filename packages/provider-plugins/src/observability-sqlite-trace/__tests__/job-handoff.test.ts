import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

it.each([0, 1])('keeps one failed attempt when a new release finishes it %i ms later', async delay => {
  const folder = mkdtempSync(join(tmpdir(), 'job-handoff-'));
  const path = join(folder, 'trace.sqlite');
  const job = { kind: 'job_run', jobId: 'billing', name: 'invoice', queue: null, attempt: 1,
    enqueuedAt: 900, startedAt: 1000, maxAttempts: 2 } as const;
  try {
    for (const commit of ['first', 'second']) {
      const store = createSqliteTraceStore({ path, tags: { app: 'test', scenario: 'live', commit },
        open: () => openTestTraceDatabase(path).db });
      if (commit === 'first') store.signals.record({ ...job, at: 1000, state: 'running', errorCode: null, endedAt: null });
      else store.signals.record({ ...job, at: 1000 + delay, state: 'failed', endedAt: 1000 + delay, errorCode: 'invoice_timeout' });
      await store.close({});
    }
    const reader = createTraceObservabilityReader({ path });
    const range = { since: 0 };
    expect.soft((await reader.readJobs(range)).rows).toMatchObject([{ state: 'failed', errorCode: 'invoice_timeout' }]);
    expect.soft((await reader.readJobs({ ...range, states: ['running'] })).rows).toEqual([]);
    expect(await reader.readJobTotals(range)).toMatchObject({ running: 0, failed: 1,
      failures: [{ name: 'invoice', failed: 1, failure: { reasons: [{ text: 'invoice_timeout' }] } }] });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it('a successful retry tomorrow does not erase the reason for yesterday’s failure', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'job-retry-'));
  const path = join(folder, 'trace.sqlite');
  const store = createSqliteTraceStore({ path, tags: { app: 'test', scenario: 'live', commit: 'first' },
    open: () => openTestTraceDatabase(path).db });
  try {
    const job = { kind: 'job_run', jobId: 'billing', name: 'invoice', queue: null,
      enqueuedAt: 900, startedAt: 1000, maxAttempts: 2 } as const;
    store.signals.record({ ...job, at: 1100, attempt: 1, state: 'failed', endedAt: 1100, errorCode: 'invoice_timeout' });
    store.signals.record({ ...job, at: 86401100, attempt: 2, startedAt: 86401000, state: 'succeeded', endedAt: 86401100, errorCode: null });
    await store.flush({});
    const reader = createTraceObservabilityReader({ path });
    const range = { since: 0, until: 2000 };
    expect((await reader.readJobs(range)).rows).toMatchObject([{ state: 'failed', errorCode: 'invoice_timeout' }]);
    expect(await reader.readJobTotals({ since: 0 })).toMatchObject({ failed: 0, succeeded: 1 });
    expect(await reader.readJobTotals(range)).toMatchObject({ failed: 1, succeeded: 0,
      failures: [{ name: 'invoice', failure: { reasons: [{ text: 'invoice_timeout' }] } }] });
  } finally {
    await store.close({});
    rmSync(folder, { recursive: true, force: true });
  }
});
