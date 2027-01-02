/** The shared error reporter and tracker writing through the real port into SQLite. Each test reads the
 * saved rows, since a report can be accepted and still lose what it was about. */
import { createTracker, reportErrorOnce } from '@jini-ai/observability/node';
import { expect, it } from 'vitest';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'reported', commit: 'one' };

function recorder(errorText: 'redacted' | 'type' = 'redacted') {
  const memory = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => memory.db, path: ':memory:', tags, errorText });
  return {
    port: createSqliteTraceObservabilityPort({ store }),
    async rows(sql: string) {
      await store.flush({});
      return memory.sqlite.prepare(sql).all();
    },
    async [Symbol.asyncDispose]() { await store.close({}); memory[Symbol.dispose](); },
  };
}

function programFailure(secret: string) {
  const stderr = `${'noise\n'.repeat(1000)}token ${secret}\nfatal: disk full`;
  return Object.assign(new Error('tool exited with code 3.'), { stderr, exitCode: 3, signal: 'SIGKILL' });
}

it('saves how a reported program failed, with the masked end of its stderr', async () => {
  await using saved = recorder();
  const secret = ['orchard', 'gate', 'seven'].join('-');
  expect(reportErrorOnce({ observability: saved.port, error: programFailure(secret), operation: 'tool.run' }, { exactSecrets: [secret] })).toBe(true);

  const [row] = await saved.rows('SELECT operation, message, details FROM errors');
  expect(row).toMatchObject({ operation: 'tool.run', message: 'tool exited with code 3.' });
  const details = JSON.parse(String(row?.details));
  expect(details).toMatchObject({ exitCode: 3, signal: 'SIGKILL' });
  expect(details.stderr).toHaveLength(2048);
  expect(details.stderr).toMatch(/token \[REDACTED:[^\]]+\]\nfatal: disk full$/);
  expect(JSON.stringify(row)).not.toContain(secret);
});

it('saves the exit facts but no stderr where error text is not kept', async () => {
  await using saved = recorder('type');
  reportErrorOnce({ observability: saved.port, error: programFailure('unused'), operation: 'tool.run' });
  const [row] = await saved.rows('SELECT details FROM errors');
  expect(JSON.parse(String(row?.details))).toEqual({ exitCode: 3, signal: 'SIGKILL' });
});

it('saves no program details for an ordinary error', async () => {
  await using saved = recorder();
  reportErrorOnce({ observability: saved.port, error: new Error('boom'), operation: 'save' });
  expect(await saved.rows('SELECT message, details FROM errors')).toEqual([{ message: 'boom', details: null }]);
});

it('saves cancelled work as cancelled and only real failures as errors', async () => {
  await using saved = recorder();
  const tracker = createTracker({ observability: saved.port });
  const stopped = new Error('stopped by the owner');
  const broken = new Error('disk full');
  const rejects = (run: Promise<unknown>, error: Error) => expect(run).rejects.toBe(error);
  await rejects(tracker.trace({ name: 'site.publish', run: span => { span.setOutcome({ outcome: 'cancelled', failed: false }); throw stopped; } }), stopped);
  await rejects(tracker.trace({ name: 'assistant.run', run: span => { span.setOutcome({ status: 'canceled' }); throw stopped; } }, { agent: { runId: 'run-1' } }), stopped);
  await rejects(tracker.trace({ name: 'site.build', run: () => { throw broken; } }), broken);

  expect(await saved.rows('SELECT name, outcome, failed FROM spans ORDER BY rowid')).toEqual([
    { name: 'site.publish', outcome: 'cancelled', failed: 0 },
    { name: 'invoke_agent', outcome: 'canceled', failed: 0 },
    { name: 'site.build', outcome: 'error', failed: 1 },
  ]);
  // The error is joined to the span it happened in.
  expect(await saved.rows('SELECT operation, message, spans.name AS span FROM errors JOIN spans USING (span_id)')).toEqual([
    { operation: 'site.build', message: 'disk full', span: 'site.build' },
  ]);
  expect(await saved.rows('SELECT count(*) AS errors FROM errors')).toEqual([{ errors: 1 }]);
});
