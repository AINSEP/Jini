import { describe, expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import type {
  ExportedRecord, ObservabilityExporterFactory, ObservabilityExportSettings, ObservabilityStore,
  ObservabilityStoreOptions,
} from '@jini-ai/core/contracts/observability-module';
import { createObservabilityServer, InvalidObservabilityExportTarget } from '../index.js';

const BAD = [
  'sk-live-4f9a8b7c6d5e4f3a2b1c0d9e',
  'Summarise the merger plan for Friday',
  'jane.roe@example.com',
  '221 Baker Street, London',
  'https://example.com/reset?token=4f9a8b7c6d5e4f3a',
];

const on = (endpoint = 'https://telemetry.example.test/v1'): ObservabilityExportSettings => ({
  enabled: true, kinds: ['span', 'metric', 'error'], aiFields: { model: true, toolNames: true, tokens: true },
  target: { endpoint, credentialRef: null },
});

function setup(exportBatch: (batch: readonly ExportedRecord[]) => Promise<void>, settings = on()) {
  let storeOptions: ObservabilityStoreOptions | undefined;
  const store = {
    observability: { ...createNoopObservabilityPort({}), recordFinished: () => {} },
    aiTraceSink: { record: () => {} }, close: async () => {},
  } as unknown as ObservabilityStore;
  const exporter: ObservabilityExporterFactory = () => ({ providerId: 'test', export: exportBatch, shutdown: async () => {} });
  const server = createObservabilityServer(
    { appName: 'app', dataDir: '/data', openStore: (_, options) => { storeOptions = options; return store; } },
    { exporter, exportSettings: settings, sampling: false, freezes: false },
  );
  return { server, crash: () => storeOptions?.onCrashImported };
}

/** Every way an app hands this module text, each carrying `bad`. */
function recordEverything({ server, crash }: ReturnType<typeof setup>, bad: string): void {
  const { observability, aiTraceSink } = server.recorder;
  const error = Object.assign(new Error(bad), { name: bad, code: bad });
  const attributes = { [bad]: bad, operation: bad, route: bad };
  observability.trackRequest({ method: bad, path: bad }, { requestId: bad }).end({ statusCode: 500, routePattern: bad });
  observability.trackDbQuery({ system: bad }).end({ operation: bad, table: bad, error });
  observability.trackOutboundCall({ method: bad, url: bad }).end({ error });
  observability.trackAgentRun({ runId: bad }, { agentName: bad, conversationId: bad })
    .end({ status: 'failed', error, usage: { inputTokens: 1, costUsd: 5 } });
  observability.trackOperation({ name: bad, attributes }).end({ outcome: bad, failed: true, attributes });
  observability.recordFinished?.({
    kind: bad, name: bad, startedAt: 1, durationMs: 1, outcome: bad, failed: false, attributes,
  });
  void observability.metric({ name: bad, value: 1 });
  void observability.metric({ name: 'jobs.done', value: 1 }, { unit: bad, attributes: { ...attributes, jobName: bad, outcome: bad } });
  void observability.reportError({ error, context: { operation: bad, attributes, label: bad, origin: bad, incidentId: bad } });
  const text = { chars: bad.length, text: bad };
  const events = [
    { kind: 'run_started', traceId: bad, runId: bad, at: 1, agentId: bad, provider: bad, model: bad, sessionId: bad, input: text, tags: [bad] },
    {
      kind: 'model_turn', traceId: bad, turnId: bad, index: 0, startedAt: 1, endedAt: 2, model: bad, input: text,
      output: text, reasoning: text, usage: null, costUsd: 5, costSource: null, ttftMs: null, stopReason: bad,
      error: bad, errorCode: bad, errorContent: text,
    },
    { kind: 'tool_call', traceId: bad, toolCallId: bad, turnId: bad, name: bad, input: text, output: text, isError: true, errorClass: null, startedAt: 1, endedAt: 2 },
  ];
  for (const event of events) aiTraceSink.record(event as never);
  crash()?.({ at: 1, role: 'main', appVersion: null, errorType: bad, errorCode: bad, traceId: bad });
}

describe('export', () => {
  it.each(BAD)('never sends %s, or a cost', async (bad) => {
    const sent: ExportedRecord[] = [];
    const subject = setup(async batch => { sent.push(...batch); });
    recordEverything(subject, bad);
    await subject.server.close();
    expect(new Set(sent.map(record => record.kind))).toEqual(new Set(['span', 'metric', 'error']));
    const wire = JSON.stringify(sent).toLowerCase();
    for (const piece of [bad, 'sk-live', 'merger', 'example.com', 'baker', 'token=', 'costusd']) {
      expect(wire).not.toContain(piece.toLowerCase());
    }
  });

  it('leaves the app unaffected when the service refuses a batch, and counts what was lost', async () => {
    const exportBatch = vi.fn(async () => { throw new Error('down'); });
    const { server } = setup(exportBatch);
    expect(() => server.recorder.observability.trackOperation({ name: 'save' }).end({ outcome: 'ok', failed: false }))
      .not.toThrow();
    await server.close();
    expect(exportBatch).toHaveBeenCalledTimes(1);
    await expect(server.exportStatus()).resolves.toEqual([
      expect.objectContaining({ providerId: 'test', dropped: 1, lastExport: expect.objectContaining({ outcome: 'failed', host: 'telemetry.example.test' }) }),
    ]);
  });

  it('stays off, and builds nothing, for an address that holds a secret', async () => {
    const exportBatch = vi.fn(async () => {});
    const { server } = setup(exportBatch, on('https://user:secret@telemetry.example.test/v1'));
    server.recorder.observability.trackOperation({ name: 'save' }).end({ outcome: 'ok', failed: false });
    expect(() => server.applyExportSettings?.(on('https://telemetry.example.test/v1?key=abc')))
      .toThrow(InvalidObservabilityExportTarget);
    await server.close();
    expect(exportBatch).not.toHaveBeenCalled();
    await expect(server.exportStatus()).resolves.toEqual([]);
  });
});
