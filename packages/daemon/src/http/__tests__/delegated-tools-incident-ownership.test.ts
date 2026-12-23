import { createReporterRouteInternalError } from '@jini-ai/http-kit';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APPROVAL_WAIT_TIMEOUT_MS, createToolRegistry, type Principal } from '@jini-ai/core';
import { statusForError } from '@jini-ai/core/contracts/server';
import { createDaemonRunServices } from '../../run-services.js';
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor, type ToolExecutionResult, type ToolExecutor } from '../../index.js';
import { delegatedToolErrorDisclosure } from '../../tool-recovery/redaction.js';
import { withToolCallObservability } from '../../tool-recovery/observability.js';
import { delegatedToolExecuteRoute, delegatedToolRoutes, type DelegatedToolsHttpDeps } from '../delegated-tools.js';
import { createRouteTestErrors, fakeDaemonRouteHost } from './fakes/route-host.js';
import { serveRoutes } from './fakes/serve-routes.js';

const PRINCIPAL: Principal = { id: 'test-principal' };
const IDS = ['ERR-0001-0000-0000-0000', 'ERR-0002-0000-0000-0000', 'ERR-0003-0000-0000-0000'];
const CLIENT_ID = 'ERR-FFFF-FFFF-FFFF-FFFF';
const GENERIC = 'The tool could not run because of a server fault. Do not retry the same call; tell the user to copy the request ID and report this problem.';

function executorDoing(execute: ToolExecutor['execute']): ToolExecutor {
  return { ...createToolExecutor({ registry: createToolRegistry({}) }), execute };
}

/** The daemon's own wiring: one recording reporter behind the tool decorator, the disclosure and the route fallback. */
function wired({ inner, decorate = true, disclose = true }: { inner: ToolExecutor; decorate?: boolean; disclose?: boolean }, overrides: Partial<DelegatedToolsHttpDeps> = {}) {
  const rec = createRecordingReporter({ ids: IDS, iso: '2026-11-25T00:00:00.000Z' });
  const disclosure = delegatedToolErrorDisclosure({ reporter: rec.reporter, redactSecretShapes: ({ text }) => ({ text, redactions: 0 }) });
  const deps: DelegatedToolsHttpDeps = {
    reportInternalError: createReporterRouteInternalError({ reporter: rec.reporter }),
    lifecycle: createRunLifecycle({ eventLog: createInMemoryEventLog({}) }),
    toolExecutor: decorate ? withToolCallObservability({ inner, reporter: rec.reporter }, {}) : inner,
    resolvePrincipal: () => PRINCIPAL,
    ...(disclose ? disclosure : {}),
    ...overrides,
  };
  const call = async (input: unknown = {}, toolId = 'slow') => {
    const { run } = await deps.lifecycle.start({ contextRef: 'ctx-incident' });
    return delegatedToolExecuteRoute.handle({ input: { runId: run.id, toolUseId: 'tu-1', toolId, input }, deps });
  };
  return { rec, call };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('delegated tool route: one incident, one id', () => {
  it.each([true, false])('reports an unanswered approval once without write recovery (decorated=%s)', async decorate => {
    vi.useFakeTimers();
    try {
      const registry = createToolRegistry({});
      const handler = vi.fn(async () => 'published');
      registry.register({ descriptor: { id: 'slow', inputSchema: { type: 'object' }, requiresConfirmation: true },
        policy: { authorize: () => 'allow' }, handler });
      const recoverInterruptedTool = vi.fn();
      const { rec, call } = wired({ inner: createToolExecutor({ registry }), decorate }, { recoverInterruptedTool });
      const pending = call();
      await vi.advanceTimersByTimeAsync(APPROVAL_WAIT_TIMEOUT_MS);
      const response = await pending;
      expect(response).toEqual({ ok: false, error: { code: 'TOOL_APPROVAL_TIMEOUT', requestId: IDS[0],
        message: `The approval expired. The action was not done because nobody approved it within 30 minutes. Ask again and approve it in the chat, or do it in the admin. (error ${IDS[0]})` } });
      if (response.ok) throw new Error('Expected an expired approval');
      expect(statusForError({ error: response.error })).toBe(408);
      expect(rec.reports.map(report => report.context.incidentId)).toEqual([IDS[0]]);
      expect(handler).not.toHaveBeenCalled();
      expect(recoverInterruptedTool).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("a thrown tool error answered by the delegated route keeps the decorator's id and is reported once", async () => {
    const { rec, call } = wired({ inner: executorDoing(async () => { throw new Error('db down'); }) });
    const result = await call();
    expect(result).toEqual({ ok: false, error: { code: 'INTERNAL_ERROR', message: `The tool could not finish. Share the error reference with support. (error ${IDS[0]})`, requestId: IDS[0] } });
    expect(rec.entries).toHaveLength(1);
    expect(rec.reports).toHaveLength(1);
  });

  it('a timed-out tool answered by the delegated route is reported once with one id', async () => {
    const timedOut: ToolExecutionResult = { executionId: 'x', status: 'timed-out' };
    for (const disclose of [true, false]) {
      const { rec, call } = wired({ inner: executorDoing(async () => timedOut), disclose });
      const result = await call();
      const message = disclose ? `Error ${IDS[0]}: tool "slow" timed out before it finished` : `${GENERIC} (error ${IDS[0]})`;
      expect(result).toEqual({ ok: false, error: { code: 'INTERNAL_ERROR', message, requestId: IDS[0] } });
      expect(rec.entries).toHaveLength(1);
      expect(rec.reports).toHaveLength(1);
    }
  });

  it('a throwing describeInternalError writes no console line and keeps one id', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const describerFailure = new Error('describer bug sk-live-0123456789abcdefghij');
    for (const warn of [vi.fn(), vi.fn(() => { throw new Error('logger down'); })]) {
      const describeInternalError = vi.fn(() => { throw describerFailure; });
      const { rec, call } = wired({ inner: executorDoing(async () => { throw new Error('db down'); }) }, { describeInternalError, logger: { warn } });
      const result = await call();
      expect(result).toEqual({ ok: false, error: { code: 'INTERNAL_ERROR', message: `${GENERIC} (error ${IDS[0]})`, requestId: IDS[0] } });
      expect(rec.entries).toHaveLength(1);
      expect(rec.reports).toHaveLength(1);
      expect(describeInternalError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ errorId: IDS[0] }));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('describer bug');
    }
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it('reuses the incident reference when the host describer declines', async () => {
    const describeInternalError = vi.fn(() => undefined);
    const { rec, call } = wired({ inner: executorDoing(async () => { throw new Error('db down'); }) }, { describeInternalError });
    await expect(call()).resolves.toEqual({ ok: false, error: { code: 'INTERNAL_ERROR', message: `${GENERIC} (error ${IDS[0]})`, requestId: IDS[0] } });
    expect(describeInternalError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ errorId: IDS[0] }));
    expect(rec.reports.map(report => report.context.incidentId)).toEqual(IDS.slice(0, 1));
  });

  it('a client-supplied id is never taken as proof of recording', async () => {
    const { rec, call } = wired({ inner: executorDoing(async () => ({ executionId: 'x', status: 'timed-out' })), decorate: false, disclose: false });
    const result = await call({ errorId: CLIENT_ID });
    expect(result).toEqual({ ok: false, error: { code: 'INTERNAL_ERROR', message: `${GENERIC} (error ${IDS[0]})`, requestId: IDS[0] } });
    expect(rec.entries).toHaveLength(1);
  });
});

it('records a failed recovery separately and retains the original interruption reference', async () => {
  const execute = vi.fn<ToolExecutor['execute']>().mockResolvedValue({ executionId: 'x', status: 'timed-out' });
  const recoverInterruptedTool = vi.fn(async () => { throw new Error('private recovery state'); });
  const { rec, call } = wired({ inner: executorDoing(execute), disclose: false }, { recoverInterruptedTool });
  await expect(call()).resolves.toEqual({ ok: false, error: { code: 'INTERNAL_ERROR', message: `${GENERIC} (error ${IDS[0]})`, requestId: IDS[0] } });
  expect(rec.entries.map(entry => [entry.meta?.errorId, entry.meta?.step])).toEqual([[IDS[0], 'Run tool'], [IDS[1], 'Recover interrupted tool']]);
  expect(execute).toHaveBeenCalledOnce();
  expect(recoverInterruptedTool).toHaveBeenCalledOnce();
});

it('uses the default run services incident for a delegated failure without recording it again', async () => {
  const rec = createRecordingReporter({ ids: IDS, iso: '2026-12-01T00:00:00Z' });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'delegated-default' });
  const { registry, toolExecutor } = createDaemonRunServices({ lifecycle }, { toolFailureReporter: rec.reporter });
  const handler = vi.fn(async () => { throw new Error('private delegated tool state'); });
  registry.register({ descriptor: { id: 'broken', inputSchema: { type: 'object' } }, policy: { authorize: () => 'allow' }, handler });
  const result = await delegatedToolExecuteRoute.handle({
    input: { runId: run.id, toolUseId: 'delegated-1', toolId: 'broken', input: {} },
    deps: { lifecycle, toolExecutor, resolvePrincipal: () => PRINCIPAL, reportInternalError: createReporterRouteInternalError({ reporter: rec.reporter }) },
  });
  expect(result).toEqual({ ok: false, error: { code: 'INTERNAL_ERROR', message: `${GENERIC} (error ${IDS[0]})`, requestId: IDS[0] } });
  expect(handler).toHaveBeenCalledOnce();
  expect(rec.reports.map(report => report.context.incidentId)).toEqual(IDS.slice(0, 1));
});

describe('delegated tool route: a call cancelled because the run stopped', () => {
  const STOPPED = 'The run was stopped before this tool call finished. Check the current state before repeating it.';
  const cancelled: ToolExecutionResult = { executionId: 'x', status: 'cancelled' };

  /** A run whose tool call comes back cancelled after `stop` has acted on the run. */
  function stopping(
    { stop }: { stop: (required: { lifecycle: ReturnType<typeof createRunLifecycle>; runId: string }) => Promise<unknown> },
    overrides: Partial<DelegatedToolsHttpDeps> = {},
  ) {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    let runId = '';
    const inner = executorDoing(async () => { await stop({ lifecycle, runId }); return cancelled; });
    const rec = createRecordingReporter({ ids: IDS, iso: '2026-12-22T00:00:00.000Z' });
    const deps: DelegatedToolsHttpDeps = {
      lifecycle,
      toolExecutor: withToolCallObservability({ inner, reporter: rec.reporter }, {}),
      resolvePrincipal: () => PRINCIPAL,
      reportInternalError: createReporterRouteInternalError({ reporter: rec.reporter }),
      ...delegatedToolErrorDisclosure({ reporter: rec.reporter, redactSecretShapes: ({ text }) => ({ text: text.replaceAll('private-value', '[redacted]'), redactions: 0 }) }),
      ...overrides,
    };
    const call = async () => {
      const { run } = await lifecycle.start({ contextRef: 'ctx-stop' });
      runId = run.id;
      return delegatedToolExecuteRoute.handle({ input: { runId, toolUseId: 'tu-1', toolId: 'slow', input: {} }, deps });
    };
    return { rec, call };
  }

  const requestStop = ({ lifecycle, runId }: { lifecycle: ReturnType<typeof createRunLifecycle>; runId: string }) => lifecycle.cancel({ runId });
  const endRun = ({ lifecycle, runId }: { lifecycle: ReturnType<typeof createRunLifecycle>; runId: string }) =>
    lifecycle.finish({ runId, status: 'succeeded', code: 0, signal: null, resumable: false });

  const watchdog = ({ lifecycle, runId }: { lifecycle: ReturnType<typeof createRunLifecycle>; runId: string }) =>
    lifecycle.cancel({ runId, reason: 'inactivity-watchdog' });
  const watchdogEndsRun = (status: 'failed' | 'cancelled' | 'succeeded') =>
    async (stopped: { lifecycle: ReturnType<typeof createRunLifecycle>; runId: string }) => {
      await watchdog(stopped);
      await stopped.lifecycle.finish({ runId: stopped.runId, status, code: null, signal: null, resumable: false });
    };

  it.each([['Stop was pressed', requestStop], ['the run ended', endRun], ['the watchdog closed an already answered run', watchdogEndsRun('succeeded')]])('answers a 409 and records nothing when %s', async (_name, stop) => {
    const { rec, call } = stopping({ stop });
    const result = await call();
    expect(result).toEqual({ ok: false, error: { code: 'CONFLICT', message: STOPPED } });
    expect(rec.entries).toHaveLength(0);
    expect(rec.reports).toHaveLength(0);
  });

  it.each([
    ['is ending', watchdog],
    ['has failed', watchdogEndsRun('failed')],
    ['was closed as cancelled by its driver', watchdogEndsRun('cancelled')],
  ])('keeps the record of a hung tool when the watchdog run %s', async (_name, stop) => {
    const { rec, call } = stopping({ stop });
    await expect(call()).resolves.toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
    expect(rec.entries).toHaveLength(1);
  });

  it('still returns the recovery facts, redacted', async () => {
    const recoverInterruptedTool = vi.fn(async () => 'Record r-1 may have been saved (private-value).');
    const { rec, call } = stopping({ stop: requestStop }, { recoverInterruptedTool });
    await expect(call()).resolves.toEqual({ ok: false, error: { code: 'CONFLICT', message: `${STOPPED} Record r-1 may have been saved ([redacted]).` } });
    expect(recoverInterruptedTool).toHaveBeenCalledOnce();
    expect(rec.reports).toHaveLength(0);
  });
});

it('records one incident, not two, for a fault answered through the mounted route', async () => {
  const { errors, reporter, reports, reportInternalError } = createRouteTestErrors();
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'ctx-mounted' });
  const deps: DelegatedToolsHttpDeps = {
    lifecycle,
    reportInternalError,
    toolExecutor: executorDoing(async () => ({ executionId: 'x', status: 'timed-out' })),
    resolvePrincipal: () => PRINCIPAL,
    ...delegatedToolErrorDisclosure({ reporter, redactSecretShapes: ({ text }) => ({ text, redactions: 0 }) }),
  };
  const host = fakeDaemonRouteHost();
  const serve = serveRoutes({ routes: delegatedToolRoutes({ deps, host: { ...host, context: { ...host.context, errors } } }) });
  const response = await serve(new Request('http://local/api/delegated-tool-calls', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId: run.id, toolUseId: 'tu-1', toolId: 'slow' }),
  }));
  expect(response.status).toBe(500);
  expect(reports).toHaveLength(1);
});
