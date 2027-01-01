import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { expect, it, onTestFinished } from 'vitest';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { openSqliteEventLog } from '../../store/event-log/sql/sqlite.js';

const worker = `
import { createRequire } from 'node:module';
import { createSurfaceExchangeStore } from './dist/surface-exchanges.js';
import { requireHumanConfirm } from './dist/surface-exchanges/human-confirm.js';
import { withRunApprovalTiming } from './dist/run-approval-timing.js';
import { createRunLifecycle } from './dist/run-lifecycle.js';
import { openSqliteEventLog } from './dist/store/event-log/sql/sqlite.js';
const Database = createRequire(new URL('../db/package.json', import.meta.url))('better-sqlite3');
const [, file, stage] = process.argv;
const eventLog = openSqliteEventLog({ file, open: (file, settings) => new Database(file, settings), clock: { nowMs: Date.now } });
const lifecycle = createRunLifecycle({ eventLog });
const runId = 'review';
await lifecycle.start({ contextRef: 'chapter' }, { runId, idempotencyKey: 'one' });
await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta: 'Saved text' } } });
if (stage === 'approval') {
  const exchanges = createSurfaceExchangeStore({
    scheduler: { schedule: ({ callback, delayMs }) => {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    } },
    clock: { nowMs: Date.now }, idGenerator: { newId: () => 'card' }, defaultChannel: 'mcp-ui',
  });
  const run = withRunApprovalTiming(lifecycle, { id: runId });
  await new Promise((resolve, reject) => {
    requireHumanConfirm({
      ctx: { run, executionId: 'lookup', principal: { id: 'reader' }, input: {}, signal: new AbortController().signal },
      surfaces: { surfaceExchanges: exchanges },
      spec: { toolId: 'review', title: 'Review', details: [], confirmLabel: 'Read', errorCode: 'READ' },
      requireDeleteGrant: async () => {},
      render: () => ({ type: 'resource', resource: { uri: 'ui://review', mimeType: 'text/html', text: 'Review' } }),
    }, { emitSurface: Object.assign(async () => resolve(), { exchangeLifetime: {
      signal: new AbortController().signal, runId, toolId: 'review', principalId: 'reader', retry: async () => {},
    } }) }).catch(reject);
  });
  if (exchanges.size() !== 1) throw new Error('Expected a pending confirmation');
  await lifecycle.settleEmits({ runId });
}
if (stage === 'answer') await lifecycle.finish({ runId, status: 'succeeded', code: 0, signal: null, resumable: false });
process.send('saved');
setInterval(() => {}, 1000);
`;

it.each(['running', 'approval', 'answer'])('reopens a daemon run twice after the process exits during %s', async stage => {
  const dir = await mkdtemp(join(tmpdir(), 'daemon-restart-'));
  const file = join(dir, 'events.db');
  const child = spawn(process.execPath, ['--input-type=module', '-e', worker, file, stage], {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)), stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await rm(dir, { recursive: true, force: true });
  });
  const closed = once(child, 'close');
  expect(await Promise.race([once(child, 'message'), closed])).toEqual(['saved', undefined]);
  child.kill('SIGKILL');
  await closed;
  for (let attempt = 0; attempt < 2; attempt++) {
    const log = openSqliteEventLog({ file, open: (path, settings) => new Database(path, settings), clock: { nowMs: Date.now } });
    try {
      const lifecycle = createRunLifecycle({ eventLog: log });
      await lifecycle.rehydrate({});
      const events: RunProtocolEvent[] = [];
      const runId = 'review';
      await lifecycle.stream({ runId, onEvent: event => events.push(event) });
      expect(events.filter(e => e.kind === 'agent')).toMatchObject([{ payload: { type: 'text_delta', delta: 'Saved text' } }]);
      if (stage === 'approval') expect(events.some(e => e.kind === 'approval-wait' && e.payload.pending)).toBe(true);
      expect(events.filter(e => e.kind === 'end')).toHaveLength(1);
      const status = await lifecycle.waitForTerminal({ runId });
      expect(status.state).toBe(stage === 'answer' ? 'succeeded' : 'failed');
      expect((await lifecycle.start({ contextRef: 'chapter' }, { idempotencyKey: 'one' })).run.id).toBe(runId);
    } finally { await log.close({}); }
  }
});
