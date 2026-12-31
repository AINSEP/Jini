import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createAiTraceRecorder } from '@jini-ai/core/contracts/ai-trace';
import type { PluginProviderHost } from '@jini-ai/plugins/host';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import { bindDefaultObservabilityProviders } from '../observability/providers.js';

it('composes selected diagnostics providers and checks analytics consent at delivery', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'jini-observability-providers-'));
  const end = vi.fn();
  const record = vi.fn();
  const capture = vi.fn();
  const dispose = vi.fn(async () => {});
  const ports: Record<string, unknown> = {
    opentelemetry: { ...createNoopObservabilityPort({}), trackOperation: () => ({ end, run: (work: () => unknown) => work() }) },
    langfuse: { record },
    posthog: { capture, identify: vi.fn() },
  };
  const initialize = vi.fn<PluginProviderHost['initialize']>(async ({ id }) => ({
    port: ports[id], isCurrent: () => true, dispose,
  }));
  let allowed = false;
  const bound = await bindDefaultObservabilityProviders({
    appName: 'test', dataDir, openLocalTrace: openDefaultLocalTrace, host: { initialize, dispose },
  }, {
    opentelemetry: { input: {} }, langfuse: { input: {} }, posthog: { input: {}, consent: () => allowed },
  });
  try {
    await bound.tracker.trace({ name: 'studio.test', run: () => undefined });
    createAiTraceRecorder({ sink: bound.aiTraceSink, runId: 'run-1', agentId: 'test' }).start({});
    const event = { name: 'studio.test', userId: 'user-1' };
    await bound.productAnalytics?.capture(event);
    expect(capture).not.toHaveBeenCalled();
    allowed = true;
    await bound.productAnalytics?.capture(event);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'run_started', runId: 'run-1' }));
    expect(initialize.mock.calls.map(([selection]) => selection.id)).toEqual(['opentelemetry', 'langfuse', 'posthog']);
  } finally {
    await bound.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
  expect(dispose).toHaveBeenCalledTimes(3);
});


it('logs the safe provider error class and status when initialization fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const initialize = vi.fn<PluginProviderHost['initialize']>().mockRejectedValue(
    Object.assign(new Error('private provider credentials'), { name: 'TimeoutError', status: 504 }),
  );
  try {
    const bound = await bindDefaultObservabilityProviders({
      appName: 'test', dataDir: '', openLocalTrace: () => undefined, host: { initialize, dispose: async () => {} },
    }, { opentelemetry: { input: {} } });
    await bound.close();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'OBSERVABILITY_PROVIDER_UNAVAILABLE: Could not initialize observability/opentelemetry. TimeoutError (HTTP 504) Check the provider installation and settings.',
    );
  } finally {
    warn.mockRestore();
  }
});

it('reports unavailable providers and stores through a remaining destination', async () => {
  const reportError = vi.fn();
  const store = new Error('store missing');
  const provider = new Error('provider missing');
  const bound = await bindDefaultObservabilityProviders({
    appName: 'test', dataDir: '', openLocalTrace: (_, options) => { options?.onFailure?.({ error: store }); return undefined; },
    host: { initialize: async () => { throw provider; }, dispose: async () => {} },
  }, { opentelemetry: { input: {} } }, { extraSinks: [{ ...createNoopObservabilityPort({}), reportError }] });
  await bound.close();
  expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ error: store }));
  expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ error: provider }));
});
