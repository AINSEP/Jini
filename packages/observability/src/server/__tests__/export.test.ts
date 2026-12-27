import { createExportingAiTraceSink } from '../export/ai-sink.js';
import { describe, expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createAiTraceRecorder, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type {
  ExportedRecord, ObservabilityExporterFactory, ObservabilityExportSettings, ObservabilityStore,
  ObservabilityStoreOptions,
} from '@jini-ai/core/contracts/observability-module';
import { createExportPipeline } from '../export/pipeline.js';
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

function setup(
  exportBatch: (batch: readonly ExportedRecord[]) => Promise<void>, settings = on(), keeps: ObservabilityStoreOptions = {},
  storeSink: AiTraceSink = { record: () => {} },
) {
  let storeOptions: ObservabilityStoreOptions | undefined;
  const store = {
    observability: { ...createNoopObservabilityPort({}), recordFinished: () => {} },
    aiTraceSink: storeSink, close: async () => {}, errorText: keeps.errorText,
  } as unknown as ObservabilityStore;
  const exporter: ObservabilityExporterFactory = () => ({ providerId: 'test', export: exportBatch, shutdown: async () => {} });
  const server = createObservabilityServer(
    { appName: 'app', dataDir: '/data', openStore: (_, options) => { storeOptions = options; return store; } },
    { exporter, exportSettings: settings, sampling: false, freezes: false, store: keeps },
  );
  return { server, crash: () => storeOptions?.onCrashImported, opened: () => storeOptions };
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
  crash()?.({ at: 1, role: 'main', appVersion: null, errorType: bad, errorCode: bad, traceId: bad, message: bad, stack: bad });
}

describe('export', () => {
  it('does not send a fast, successful request to the telemetry ingress, and does send a failed one', async () => {
    const sent: ExportedRecord[] = [];
    const subject = setup(async batch => { sent.push(...batch); });
    const { observability } = subject.server.recorder;
    observability.trackRequest({ method: 'POST', path: 'unmatched' }).end({ statusCode: 200, routePattern: '/quiet', quietWhenFast: true });
    observability.trackRequest({ method: 'POST', path: 'unmatched' }).end({ statusCode: 500, routePattern: '/broken', quietWhenFast: true });
    observability.trackRequest({ method: 'POST', path: 'unmatched' }).end({ statusCode: 200, routePattern: '/other' });
    await subject.server.close();
    const wire = JSON.stringify(sent);
    expect(wire).not.toContain('/quiet');
    expect(wire).toContain('/broken');
    expect(wire).toContain('/other');
  });

  it('does not send the stderr of a run that only exited, when the store keeps all of it', async () => {
    const sent: ExportedRecord[] = [];
    const saved: unknown[] = [];
    const subject = setup(async batch => { sent.push(...batch); }, on(), {},
      { capture: 'full', record: event => { saved.push(event); } });
    const recorder = createAiTraceRecorder({ sink: subject.server.recorder.aiTraceSink, runId: 'r', agentId: 'a' });
    recorder.start({});
    recorder.finish({ outcome: 'failed' }, { failure: { code: 'E_EXIT', exitCode: 9, stderrTail: 'orchard-marker' } });
    await subject.server.close();
    expect(JSON.stringify(saved)).toContain('orchard-marker');
    expect(JSON.stringify(sent)).not.toContain('orchard-marker');
    expect(JSON.stringify(sent)).toContain('E_EXIT');
  });

  it('keeps captured AI bodies out of exports even when the local sink captures them', async () => {
    const sent: ExportedRecord[] = [];
    const saved: unknown[] = [];
    const subject = setup(async batch => { sent.push(...batch); }, on(), { capture: 'full' },
      { capture: 'full', record: event => { saved.push(event); } });
    const { aiTraceSink } = subject.server.recorder;
    const marker = 'capture-fixture';
    const content = { chars: marker.length, text: marker };
    aiTraceSink.record({ kind: 'run_started', traceId: 'trace', runId: 'run', at: 1, agentId: 'helper',
      provider: null, model: null, sessionId: null, input: content, tags: [] });
    aiTraceSink.record({ kind: 'model_turn', traceId: 'trace', turnId: 'turn', index: 0, startedAt: 2, endedAt: 3,
      model: null, input: content, output: content, reasoning: content, usage: null, costUsd: 5, costSource: null,
      ttftMs: null, stopReason: null, error: marker, errorIsOutput: true });
    aiTraceSink.record({ kind: 'tool_call', traceId: 'trace', turnId: 'turn', toolCallId: 'call',
      name: 'read', startedAt: 2, endedAt: 3, input: content, output: content, isError: true, errorClass: 'execution' });
    await subject.server.close();
    expect(JSON.stringify(saved)).toContain(marker);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain(marker);
    expect(JSON.stringify(sent)).not.toContain('costUsd');
  });

  it.each(BAD)('never sends %s, or a cost', async (bad) => {
    const sent: ExportedRecord[] = [];
    // Type only, so no field at all may carry what was planted; the masked message is checked below.
    const subject = setup(async batch => { sent.push(...batch); }, on(), { errorText: 'type' });
    recordEverything(subject, bad);
    await subject.server.close();
    expect(new Set(sent.map(record => record.kind))).toEqual(new Set(['span', 'metric', 'error']));
    const wire = JSON.stringify(sent).toLowerCase();
    for (const piece of [bad, 'sk-live', 'merger', 'example.com', 'baker', 'token=', 'costusd']) {
      expect(wire).not.toContain(piece.toLowerCase());
    }
  });

  it('applies global and report secrets to exported labels and diagnostic text by default', async () => {
    const globalSecret = 'OrchardBlue';
    const reportSecret = 'MeadowGreen';
    const sent: ExportedRecord[] = [];
    const subject = setup(async batch => { sent.push(...batch); }, on(),
      { exactSecrets: [globalSecret], appVersion: reportSecret });
    const error = Object.assign(new Error(`Write failed: ${globalSecret} and ${reportSecret}`), { name: globalSecret });
    void subject.server.recorder.observability.reportError({
      error, context: { operation: 'save', exactSecrets: [reportSecret], origin: reportSecret },
    });
    subject.crash()?.({ at: 1, role: 'main', appVersion: globalSecret, errorType: 'TypeError',
      errorCode: globalSecret, traceId: null, message: 'Read failed', stack: null });
    await subject.server.close();
    expect(sent).toEqual([
      expect.objectContaining({ kind: 'error', message: expect.stringContaining('Write failed') }),
      expect.objectContaining({ kind: 'error', message: 'Read failed' }),
    ]);
    for (const secret of [globalSecret, reportSecret]) expect(JSON.stringify(sent)).not.toContain(secret);
  });

  it('sends the message and stack the app saves, with what is private masked', async () => {
    const planted = ['sk-live-4f9a8b7c6d5e4f3a2b1c0d9e', 'jane.roe@example.com', '555-123-4567', '/Users/jane', 'own-token-value'];
    const said = `disk full for ${planted.join(' ')}`;
    const sent: ExportedRecord[] = [];
    const subject = setup(async batch => { sent.push(...batch); }, on(), { errorText: 'redacted', exactSecrets: ['own-token-value'] });
    const error = new Error(said);
    error.stack = `Error: ${said}\n    at save (/Users/jane/app/save.js:3:7)`;
    void subject.server.recorder.observability.reportError({ error, context: { operation: 'save' } });
    subject.crash()?.({
      at: 1, role: 'main', appVersion: null, errorType: 'Error', errorCode: null, traceId: null, message: said, stack: error.stack,
    });
    await subject.server.close();
    expect(sent).toHaveLength(2);
    for (const record of sent) {
      expect(record).toMatchObject({
        message: expect.stringContaining('disk full for'), stack: expect.stringContaining('app/save.js:3:7'),
      });
    }
    for (const piece of planted) expect(JSON.stringify(sent)).not.toContain(piece);
  });

  it('starts with export off when the address is refused and the host\'s reporter throws, and says why', async () => {
    const failures: string[] = [];
    const subject = setup(async () => {}, on('http://remote.example/'), {
      onFailure: ({ error }) => { failures.push(error.message); throw new Error('reporter down'); },
    });
    expect(failures).toEqual([expect.stringContaining('must start with https://')]);
    expect(await subject.server.exportStatus()).toEqual([
      expect.objectContaining({ enabled: false, refused: expect.stringContaining('must start with https://') }),
    ]);
    await subject.server.close();
  });

  it('gives the host the error of a failing AI trace sink, and a throwing reporter stops nothing', async () => {
    const failures: string[] = [];
    const subject = setup(async () => {}, on(), {
      onFailure: ({ error }) => { failures.push(error.message); throw new Error('reporter down'); },
    }, { record: () => { throw new Error('sink down'); } });
    expect(() => subject.server.recorder.aiTraceSink.record(
      { kind: 'run_started', traceId: 'trace', runId: 'run', at: 1, agentId: 'agent' } as never,
    )).not.toThrow();
    expect(failures).toEqual(['sink down']);
    await expect(subject.server.readLosses()).resolves.toMatchObject({ notSaved: 1 });
    await subject.server.close();
  });

  it('keeps two errors apart when neither name may be sent', async () => {
    const sent: ExportedRecord[] = [];
    const subject = setup(async batch => { sent.push(...batch); });
    // A name that is not a label is in no group id, so where each was thrown is what tells them apart.
    const names = ['jane.roe@example.com', 'john.roe@example.com'];
    for (const [index, name] of names.entries()) {
      const error = Object.assign(new Error('down'), { name });
      error.stack = `Error: down\n    at save${index} (/app/save.js:3:7)`;
      void subject.server.recorder.observability.reportError({ error, context: { operation: 'save' } });
    }
    await subject.server.close();
    const groups = sent.map(record => (record.kind === 'error' ? [record.type, record.groupId] : []));
    expect(groups.map(([type]) => type)).toEqual(['Error', 'Error']);
    expect(new Set(groups.map(([, groupId]) => groupId)).size).toBe(2);
  });

  it('saves and sends the masked message and stack when the app sets no store options', async () => {
    const sent: ExportedRecord[] = [];
    const subject = setup(async batch => { sent.push(...batch); });
    const error = new Error('disk full for jane.roe@example.com');
    error.stack = `Error: ${error.message}\n    at save (/Users/jane/app/save.js:3:7)`;
    void subject.server.recorder.observability.reportError({ error, context: { operation: 'save' } });
    await subject.server.close();
    expect(subject.opened()).toMatchObject({ capture: 'metadata', errorText: 'redacted' });
    expect(sent).toEqual([expect.objectContaining({
      kind: 'error', message: expect.stringContaining('disk full for'), stack: expect.stringContaining('app/save.js:3:7'),
    })]);
    expect(JSON.stringify(sent)).not.toContain('jane');
  });

  it('sends the masked message of a failed model turn and tool call, and never a result', async () => {
    const sent: ExportedRecord[] = [];
    const subject = setup(async batch => { sent.push(...batch); });
    const turn = {
      kind: 'model_turn', traceId: 'trace', turnId: 'turn', index: 0, startedAt: 1, endedAt: 2, model: null,
      usage: null, errorCode: null, error: 'refused for jane.roe@example.com',
    };
    const tool = { kind: 'tool_call', traceId: 'trace', toolCallId: 'call', name: 'read', startedAt: 1, endedAt: 2 };
    for (const event of [
      { kind: 'run_started', traceId: 'trace', runId: 'run', at: 1, agentId: 'agent' }, turn,
      { ...tool, name: 'files/read', isError: true, errorClass: null, errorText: 'no such file' },
      { ...tool, isError: false, errorClass: null, output: { chars: 7, text: 'private' } },
      { kind: 'run_finished', traceId: 'trace', at: 3, outcome: 'failed', error: { message: turn.error, code: null } },
    ]) subject.server.recorder.aiTraceSink.record(event as never);
    await subject.server.close();
    // The turn already reported the run's failure, so the run adds no fourth record.
    expect(sent.map(record => (record.kind === 'span' ? record.errorMessage : null))).toEqual([
      expect.stringContaining('refused for'), 'no such file', undefined,
    ]);
    expect(JSON.stringify(sent)).not.toContain('jane');
    expect(JSON.stringify(sent)).not.toContain('private');
    expect(sent[1]).toMatchObject({ name: 'files/read', ai: { toolName: 'files/read' } });
  });

  it('still sends a run failure that differs from what a turn reported', async () => {
    const sent: ExportedRecord[] = [];
    const subject = setup(async batch => { sent.push(...batch); });
    for (const event of [
      { kind: 'run_started', traceId: 'trace', runId: 'run', at: 1, agentId: 'agent' },
      {
        kind: 'model_turn', traceId: 'trace', turnId: 'turn', index: 0, startedAt: 1, endedAt: 2, model: null,
        usage: null, errorCode: null, error: 'overloaded',
      },
      { kind: 'run_finished', traceId: 'trace', at: 3, outcome: 'failed', error: { message: 'gave up', code: null } },
    ]) subject.server.recorder.aiTraceSink.record(event as never);
    await subject.server.close();
    expect(sent.map(record => (record.kind === 'span' ? record.errorMessage : null))).toEqual(['overloaded', 'gave up']);
  });

  it('evicts old failed-turn fingerprints during a long AI run', async () => {
    const sent: ExportedRecord[] = [];
    const { server } = setup(async batch => { sent.push(...batch); });
    const { aiTraceSink } = server.recorder;
    aiTraceSink.record({ kind: 'run_started', traceId: 'trace', runId: 'run', at: 1, agentId: 'agent',
      provider: null, model: null, sessionId: null, input: null, tags: [] });
    for (let index = 0; index < 65; index++) aiTraceSink.record({
      kind: 'model_turn', traceId: 'trace', turnId: String(index), index, startedAt: index + 2, endedAt: index + 3,
      model: null, input: null, output: null, reasoning: null, usage: null, costUsd: null, costSource: null,
      ttftMs: null, stopReason: null, error: `Failed step ${index}`,
    });
    aiTraceSink.record({ kind: 'run_finished', traceId: 'trace', at: 70, outcome: 'failed',
      error: { message: 'Failed step 0', code: null },
      totals: { turns: 65, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } });
    await server.close();
    expect(sent.at(-1)).toMatchObject({ name: 'ai.run', errorMessage: 'Failed step 0' });
  });

  it('sends no error text for an app that saves none', async () => {
    const sent: ExportedRecord[] = [];
    const subject = setup(async batch => { sent.push(...batch); }, on(), { errorText: 'type' });
    void subject.server.recorder.observability.reportError({ error: new Error('disk full'), context: { operation: 'save' } });
    await subject.server.close();
    expect(sent).toEqual([expect.objectContaining({ kind: 'error', message: null, stack: null })]);
  });

  it('opens the store under the role of this process, `main` unless the app says', async () => {
    const subject = setup(async () => {});
    expect(subject.opened()?.processRole).toBe('main');
    await subject.server.close();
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

  it('counts the records still waiting when the settings change', () => {
    const pipeline = createExportPipeline({
      exporter: () => ({ providerId: 'test', shutdown: async () => {}, export: async () => {} }),
      resolveCredential: async () => undefined, appVersion: null, role: null,
    });
    pipeline.apply(on());
    for (let i = 0; i < 3; i += 1) pipeline.offer({ ...pipeline.base(), kind: 'metric', name: 'jobs', type: 'counter', value: 1, unit: '1' });
    pipeline.apply({ ...on(), enabled: false });
    expect(pipeline.status()).toEqual([expect.objectContaining({
      dropped: 3, enabled: false,
      dropFailure: expect.objectContaining({
        lastFailedAt: expect.any(Number), stillFailing: true,
        reasons: [{ text: 'Export settings changed before delivery.', count: 3, lastAt: expect.any(Number) }],
      }),
    })]);
  });

  it('on close waits for the batch being sent, then sends the rest, and ignores a replaced exporter', async () => {
    const calls: { size: number; finish: () => void; fail: () => void }[] = [];
    const pipeline = createExportPipeline({
      exporter: () => ({
        providerId: 'test', shutdown: async () => {},
        export: batch => new Promise<void>((resolve, reject) => {
          calls.push({ size: batch.length, finish: () => resolve(), fail: () => reject(new Error('down')) });
        }),
      }),
      resolveCredential: async () => undefined, appVersion: null, role: null,
    });
    const offer = (count: number) => {
      for (let i = 0; i < count; i += 1) pipeline.offer({ ...pipeline.base(), kind: 'metric', name: 'jobs', type: 'counter', value: 1, unit: '1' });
    };

    pipeline.apply(on());
    offer(100);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    pipeline.apply(on('https://other.example.test/v1'));
    calls[0]!.fail();
    await new Promise(resolve => setTimeout(resolve));
    // The batch in flight never arrived, though its failure says nothing about the new target.
    expect(pipeline.status()).toEqual([expect.objectContaining({ dropped: 100, lastExport: null })]);

    offer(100);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    offer(50);
    const closed = pipeline.close();
    calls[1]!.finish();
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    calls[2]!.finish();
    await closed;
    expect(calls.map(call => call.size)).toEqual([100, 100, 50]);
    expect(pipeline.status()).toEqual([expect.objectContaining({ dropped: 100 })]);
  });

  it('ignores settings changes from the moment the server starts closing', async () => {
    const shutdown = vi.fn(async () => {});
    const exporter = vi.fn(() => ({ providerId: 'test', export: async () => {}, shutdown }));
    const server = createObservabilityServer(
      { appName: 'app', dataDir: '', openStore: () => undefined },
      { exporter, exportSettings: on(), sampling: false, freezes: false },
    );
    const closing = server.close();
    server.applyExportSettings?.(on());
    await closing;
    server.applyExportSettings?.(on());
    await server.close();
    expect(exporter).toHaveBeenCalledOnce();
    expect(shutdown).toHaveBeenCalledOnce();
    await expect(server.exportStatus()).resolves.toEqual([expect.objectContaining({ enabled: false })]);
  });

  it('keeps the secret off the wire and out of saved settings', async () => {
    const { server } = setup(async () => {});
    const apply = (target: object) => () => server.applyExportSettings?.(
      { ...on(), target: { endpoint: 'https://telemetry.example.test/v1', credentialRef: null, ...target } } as ObservabilityExportSettings,
    );
    const key = 'sk-live-4f9a8b7c6d5e4f3a2b1c0d9e';

    expect(apply({ endpoint: 'http://telemetry.example.test/v1' })).toThrow(/https:\/\//);
    for (const local of ['http://localhost:4318', 'http://127.0.0.1:4318', 'http://[::1]:4318'])
      expect(apply({ endpoint: local })).not.toThrow();
    expect(apply({ headers: { 'x-honeycomb-team': { value: 'abc123' } } })).toThrow(InvalidObservabilityExportTarget);
    expect(apply({ headers: { 'x-honeycomb-team': { credentialRef: 'telemetry/team' }, 'x-honeycomb-dataset': { value: 'app' } } })).not.toThrow();
    for (const pasted of [{ credentialRef: key }, { headers: { 'x-api': { credentialRef: key } } }]) {
      expect(apply(pasted)).toThrow(InvalidObservabilityExportTarget);
      expect(apply(pasted)).not.toThrow(key);
    }
    await server.close();
  });

  it('stays off, and builds nothing, for an address that holds a secret', async () => {
    const exportBatch = vi.fn(async () => {});
    const { server } = setup(exportBatch, on('https://user:secret@telemetry.example.test/v1'));
    server.recorder.observability.trackOperation({ name: 'save' }).end({ outcome: 'ok', failed: false });
    expect(() => server.applyExportSettings?.(on('https://telemetry.example.test/v1?key=abc')))
      .toThrow(InvalidObservabilityExportTarget);
    await server.close();
    expect(exportBatch).not.toHaveBeenCalled();
    // The start-up refusal is shown, and never repeats the address.
    const status = await server.exportStatus();
    expect(status).toEqual([{
      providerId: 'export', enabled: false, lastExport: null, dropped: 0,
      refused: expect.stringContaining('must not hold a user name'),
    }]);
    expect(JSON.stringify(status)).not.toContain('telemetry.example.test');
  });
});

it('keeps native desktop crash metadata local even when export is enabled', async () => {
  const sent: ExportedRecord[] = [];
  const subject = setup(async batch => { sent.push(...batch); }, on(), { errorText: 'redacted' });
  subject.crash()?.({ at: 1, role: 'desktop-native', appVersion: null, errorType: 'Error', errorCode: null,
    traceId: null, message: null, stack: null });
  subject.crash()?.({ at: 2, role: 'main', appVersion: null, errorType: 'TypeError', errorCode: null,
    traceId: null, message: null, stack: null });
  await subject.server.close();
  expect(sent).toEqual([expect.objectContaining({ type: 'TypeError' })]);
});

it('exports an imported crash with its saved stack intact', async () => {
  const sent: ExportedRecord[] = [];
  const subject = setup(async batch => { sent.push(...batch); }, on(), { errorText: 'redacted' });
  const stack = 'TypeError\n    at save (save.js:3:7)\nCaused by: RangeError\n    at load (load.js:4:8)';
  subject.crash()?.({ at: 1, role: 'main', appVersion: null, errorType: 'TypeError', errorCode: null,
    traceId: null, message: 'Write failed', stack });
  await subject.server.close();
  expect(sent).toEqual([expect.objectContaining({ type: 'TypeError', message: 'Write failed', stack })]);
});

it.each([false, true])('drains a crash imported during shutdown with a throwing host callback: %s', async throws => {
  const sent: ExportedRecord[] = [];
  const hostFailure = new Error('Crash notification failed');
  const onFailure = vi.fn();
  const server = createObservabilityServer({
    appName: 'app', dataDir: '',
    openStore: (_, options) => ({
      observability: createNoopObservabilityPort({}), aiTraceSink: { record() {} }, close: async () => {},
      open: async () => {
        await new Promise<void>(resolve => { setImmediate(resolve); });
        options?.onCrashImported?.({ at: 1, role: 'main', appVersion: null, errorType: 'TypeError',
          errorCode: null, traceId: null, message: 'Write failed', stack: null });
      },
    }),
  }, {
    sampling: false, freezes: false, exportSettings: on(),
    store: { onFailure, onCrashImported: () => { if (throws) throw hostFailure; } },
    exporter: () => ({ providerId: 'test', export: async batch => { sent.push(...batch); }, shutdown: async () => {} }),
  });
  await Promise.all([server.close(), server.close()]);
  expect(sent).toEqual([expect.objectContaining({ kind: 'error', message: 'Write failed' })]);
  if (throws) expect(onFailure).toHaveBeenCalledExactlyOnceWith({ error: hostFailure });
});

it.each(['opener', 'policy', 'open'] as const)('retires an exporter when startup fails at %s', async failure => {
  const shutdown = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const start = () => createObservabilityServer({
    appName: 'app', dataDir: '',
    openStore: () => {
      if (failure === 'opener') throw new Error('Opening failed');
      return {
        observability: createNoopObservabilityPort({}), aiTraceSink: { record() {} }, close,
        errorText: failure === 'policy' ? 'type' : 'redacted',
        ...(failure === 'open' ? { open: () => { throw new Error('Opening failed'); } } : {}),
      };
    },
  }, {
    sampling: false, freezes: false, store: { errorText: 'redacted' }, exportSettings: on(),
    exporter: () => ({ providerId: 'test', export: async () => {}, shutdown }),
  });
  expect(start).toThrow();
  await vi.waitFor(() => expect(shutdown).toHaveBeenCalledTimes(1));
  expect(close).toHaveBeenCalledTimes(failure === 'opener' ? 0 : 1);
});

it('exports standalone incident summaries and prefers queued evidence under the same receipt', async () => {
  const sent: ExportedRecord[] = [];
  const { server } = setup(async batch => { sent.push(...batch); });
  const report = (incidentId: string, message: string, synthetic = false) =>
    server.recorder.observability.reportError({ error: new Error(message), context: { operation: 'work', incidentId, synthetic } });
  void report('ERR-1234-1234-1234-1234', 'Standalone summary', true);
  void report('ERR-5678-5678-5678-5678', 'Pending summary', true);
  void report('ERR-5678-5678-5678-5678', 'Specific evidence');
  await server.close();
  expect(sent).toEqual([
    expect.objectContaining({ message: 'Standalone summary' }),
    expect.objectContaining({ message: 'Specific evidence' }),
  ]);
});

it('exports finished work with its trace correlation and safe route names', async () => {
  const sent: ExportedRecord[] = [];
  const { server } = setup(async batch => { sent.push(...batch); });
  const traceId = 'a'.repeat(32);
  const parentSpanId = 'b'.repeat(16);
  const operation = { kind: 'http.request', startedAt: 100, durationMs: 10, outcome: 'ok', failed: false };
  server.recorder.observability.recordFinished?.({ ...operation, name: 'GET /records/:id', traceparent: `00-${traceId}-${parentSpanId}-01` });
  server.recorder.observability.recordFinished?.({ ...operation, name: '/records/:id', traceId });
  await server.close();
  expect(sent).toEqual([
    expect.objectContaining({ traceId, parentSpanId, name: 'GET /records/:id' }),
    expect.objectContaining({ traceId, parentSpanId: null, name: '/records/:id' }),
  ]);
});

it('advertises AI error text only while the store keeps it', async () => {
  let errorText: 'type' | 'redacted' = 'type';
  const server = createObservabilityServer({
    appName: 'app', dataDir: '', openStore: () => ({
      observability: createNoopObservabilityPort({}), aiTraceSink: { record() {} },
      close: async () => {}, get errorText() { return errorText; },
    }),
  }, { sampling: false, freezes: false, exportSettings: on(),
    exporter: () => ({ providerId: 'test', export: async () => {}, shutdown: async () => {} }) });
  const { aiTraceSink } = server.recorder;
  expect(aiTraceSink.keepsErrorText).toBe(false);
  errorText = 'redacted';
  expect(aiTraceSink.keepsErrorText).toBe(true);
  errorText = 'type';
  expect(aiTraceSink.keepsErrorText).toBe(false);
  await server.close();
});

it('keeps only the AI run fields used to build export records', async () => {
  const sent: ExportedRecord[] = [];
  const sink = createExportingAiTraceSink({
    sink: {
      allowed: () => ({ model: true, toolNames: true, tokens: true }), base: (at = 0) => ({ at, appVersion: null, role: 'main' }),
      offer: record => { if (record !== undefined) sent.push(record); },
    },
    text: { saved: () => true, exactSecrets: [] },
  });
  const started = {
    kind: 'run_started' as const, traceId: 'run-1', runId: 'run-1', at: 100, agentId: 'agent',
    provider: 'provider', model: 'model', sessionId: 'conversation-1', input: null, tags: [],
  };
  sink.record(started);
  started.provider = 'different';
  sink.record({ kind: 'model_turn', traceId: 'run-1', turnId: 'turn-1', index: 0,
    startedAt: 110, endedAt: 120, model: null, input: null, output: null, reasoning: null, usage: null,
    costUsd: null, costSource: null, ttftMs: null, stopReason: null, error: null });
  expect(sent).toEqual([expect.objectContaining({ ai: expect.objectContaining({ provider: 'provider' }) })]);
  expect(JSON.stringify(sent)).not.toContain(started.sessionId);
});

it('retries a transient failure with backoff without counting recovered records as lost', async () => {
  vi.useFakeTimers();
  try {
    const exportBatch = vi.fn<(batch: readonly ExportedRecord[]) => Promise<void>>()
      .mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 }))
      .mockResolvedValue(undefined);
    const { server } = setup(exportBatch);
    void server.recorder.observability.metric({ name: 'jobs', value: 1 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(exportBatch).toHaveBeenCalledTimes(1);
    await expect(server.exportStatus()).resolves.toMatchObject([{ dropped: 0, lastExport: { outcome: 'failed', statusCode: 503 } }]);
    await vi.advanceTimersByTimeAsync(999);
    expect(exportBatch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(exportBatch).toHaveBeenCalledTimes(2);
    expect(exportBatch.mock.calls[1]).toEqual(exportBatch.mock.calls[0]);
    await expect(server.exportStatus()).resolves.toMatchObject([{ dropped: 0, lastExport: { outcome: 'ok' } }]);
    await server.close();
  } finally {
    vi.useRealTimers();
  }
});

it.each([401, 503])('bounds retries and counts the final loss once for HTTP %s', async status => {
  vi.useFakeTimers();
  try {
    const exportBatch = vi.fn(async () => { throw Object.assign(new Error('Collector refused'), { status }); });
    const { server } = setup(exportBatch);
    void server.recorder.observability.metric({ name: 'jobs', value: 1 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(exportBatch).toHaveBeenCalledTimes(status === 401 ? 1 : 3);
    await expect(server.exportStatus()).resolves.toMatchObject([{ dropped: 1, lastExport: { outcome: 'failed', statusCode: status } }]);
    await server.close();
  } finally {
    vi.useRealTimers();
  }
});
