import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ExportedRecord, ObservabilityExportSettings, ObservabilityStore, ObservabilityStoreOptions,
} from '@jini-ai/core/contracts/observability-module';
import { createObservabilityServer } from '@jini-ai/observability/server';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createSqliteAiTraceSink } from '../ai-trace-sink.js';
import { openDefaultLocalTrace } from '../default.js';
import { openSqliteTraceDatabase, openSqliteTraceReadConnection as openReader } from '../load.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase, V1_SCHEMA } from './trace-database.js';

const tags = { app: 'test', scenario: 'self-test', commit: 'one' };
const settings: ObservabilityExportSettings = {
  enabled: true, kinds: ['error'], aiFields: { model: false, toolNames: false, tokens: false },
  target: { endpoint: 'https://telemetry.example.test/v1', credentialRef: null },
};

let folder: string;
let path: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'trace-self-test-'));
  path = join(folder, 'trace.sqlite');
});
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

/** One server over a real trace file, keeping what it sends. */
function setup(keeps: ObservabilityStoreOptions) {
  const sent: ExportedRecord[] = [];
  const reader = createTraceObservabilityReader({ path });
  const server = createObservabilityServer({
    appName: 'test', dataDir: folder,
    openStore: (_, options) => {
      const database = openTestTraceDatabase(path);
      const store = createSqliteTraceStore({ ...options as Omit<ObservabilityStoreOptions, 'retention'>, tags, path, open: () => database.db });
      return {
        errorText: store.errorText, observability: createSqliteTraceObservabilityPort({ store }),
        aiTraceSink: createSqliteAiTraceSink({ store }), close: () => store.close({}),
        timings: { readError: async (query: { errorId: string }) => { await store.flush({}); return reader.readError!(query); } },
      } as unknown as ObservabilityStore;
    },
  }, {
    exporter: () => ({ providerId: 'test', export: async batch => { sent.push(...batch); }, shutdown: async () => {} }),
    exportSettings: settings, sampling: false, freezes: false, store: keeps,
  });
  return { server, reader, sent };
}

it('passes every check on a real trace file and leaves its row out of lists and export', async () => {
  const { server, reader, sent } = setup({});
  const result = await server.selfTest!();
  expect(result).toEqual({
    errorId: expect.stringMatching(/^ERR-/), saved: 'pass', readBack: 'pass', secretMasked: 'pass', emailMasked: 'pass',
  });
  await server.close();
  expect((await reader.readError!({ errorId: result.errorId })).row).not.toBeNull();
  expect((await reader.readErrorGroups!({ since: 0 })).rows).toEqual([]);
  expect(sent).toEqual([]);
});

it('reads its row back straight after saving, through the real store and reader, with no flush of its own', async () => {
  const server = createObservabilityServer({
    appName: 'test', dataDir: folder,
    openStore: (required, options) => openDefaultLocalTrace(required, { ...options, open: openSqliteTraceDatabase, openReader }),
  }, { sampling: false, freezes: false });
  try {
    expect(await server.selfTest!()).toMatchObject({ saved: 'pass', readBack: 'pass' });
  } finally {
    await server.close();
  }
});

it('does not claim masking was proven when no message text is saved', async () => {
  const { server } = setup({ errorText: 'type' });
  expect(await server.selfTest!()).toMatchObject({
    saved: 'pass', readBack: 'pass', secretMasked: 'not_checked', emailMasked: 'not_checked',
  });
  await server.close();
});

it('reads a file written before errors had a self-test mark', async () => {
  {
    using old = openTestTraceDatabase(path);
    old.db.exec({ sql: V1_SCHEMA });
  }
  const reader = createTraceObservabilityReader({ path });
  expect((await reader.readErrorGroups!({ since: 0 })).rows).toEqual([]);
  expect((await reader.readError!({ errorId: 'ERR-1a2b-3c4d-5e6f-7a8b' })).row).toBeNull();
});
