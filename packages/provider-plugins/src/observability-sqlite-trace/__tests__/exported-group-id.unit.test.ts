import type {
  ExportedRecord, ObservabilityExportSettings, ObservabilityStore, ObservabilityStoreOptions,
} from '@jini-ai/core/contracts/observability-module';
import { createObservabilityServer } from '@jini-ai/observability/server';
import { describe, expect, it } from 'vitest';
import { createSqliteAiTraceSink } from '../ai-trace-sink.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'export', commit: 'one' };
const settings: ObservabilityExportSettings = {
  enabled: true, kinds: ['error'], aiFields: { model: false, toolNames: false, tokens: false },
  target: { endpoint: 'https://telemetry.example.test/v1', credentialRef: null },
};
const incidentId = 'ERR-1a2b-3c4d-5e6f-7a8b';

/** One server over the real store, keeping what it saves and what it sends. */
function setup(keeps: ObservabilityStoreOptions) {
  const database = openTestTraceDatabase();
  const sent: ExportedRecord[] = [];
  const server = createObservabilityServer({
    appName: 'test', dataDir: '/data',
    openStore: (_, options) => {
      const store = createSqliteTraceStore({ ...options as Omit<ObservabilityStoreOptions, 'retention'>, tags, path: ':memory:', open: () => database.db });
      return {
        errorText: store.errorText, observability: createSqliteTraceObservabilityPort({ store }),
        aiTraceSink: createSqliteAiTraceSink({ store }), close: () => store.close({}),
      } as unknown as ObservabilityStore;
    },
  }, {
    exporter: () => ({ providerId: 'test', export: async batch => { sent.push(...batch); }, shutdown: async () => {} }),
    exportSettings: settings, sampling: false, freezes: false, store: keeps,
  });
  /** The group ids of the one error, as saved and as sent. Closing writes and sends what waits. */
  const groupIds = async () => {
    await server.close();
    const saved = await database.db.query({ sql: 'SELECT group_id, grouped_by FROM error_facts' });
    const exported = sent.flatMap(record => record.kind === 'error' ? [record.groupId] : []);
    return { saved, exported };
  };
  return { database, server, groupIds };
}

function minified(): Error {
  const error = new TypeError('x is not a function');
  error.stack = 'TypeError: x is not a function\n    at a (https://app.test/assets/index-9f2c.js:1:200)';
  return error;
}

function stackless(): Error {
  const error = new RangeError('too far');
  delete error.stack;
  return error;
}

describe('a saved error and its exported copy', () => {
  it.each([
    { name: 'a server error', error: new TypeError('gateway refused'), origin: 'server', groupedBy: 'location' },
    { name: 'a minified browser error', error: minified(), origin: 'page', groupedBy: 'operation' },
    { name: 'an error with no stack', error: stackless(), origin: 'server', groupedBy: 'operation' },
  ] as const)('have one group id: $name', async ({ error, origin, groupedBy }) => {
    const { database, server, groupIds } = setup({ minifiedOrigins: ['page'] });
    using _database = database;
    void server.recorder.observability.reportError({ error, context: { operation: 'save', origin } });
    const { saved, exported } = await groupIds();
    expect(saved).toEqual([{ group_id: exported[0], grouped_by: groupedBy }]);
    expect(exported).toHaveLength(1);
  });

  // A failed run with no reported incident is sent as a span only, so it has no exported group id.
  it('have one group id: a failed AI run with its incident', async () => {
    const { database, server, groupIds } = setup({});
    using _database = database;
    const { aiTraceSink, observability } = server.recorder;
    aiTraceSink.record({ kind: 'run_started', traceId: 'run', runId: 'run', at: 1, agentId: 'agent' } as never);
    void observability.reportError({
      error: new Error('gateway refused'), context: { operation: 'assistant-host.start', incidentId },
    });
    aiTraceSink.record({
      kind: 'run_finished', traceId: 'run', at: 3, outcome: 'failed',
      error: { message: 'agent stopped', code: 'E_START', errorId: incidentId },
      totals: { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null },
    } as never);
    const { saved, exported } = await groupIds();
    expect(saved).toEqual([{ group_id: exported[0], grouped_by: 'location' }]);
    expect(exported).toHaveLength(1);
  });
});
