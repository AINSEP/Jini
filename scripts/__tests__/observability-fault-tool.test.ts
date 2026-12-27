import { describe, expect, it, vi } from 'vitest';
import type { ErrorReport } from '@jini-ai/core/contracts/observability';
import type { ErrorOccurrenceRow } from '@jini-ai/core/contracts/observability-module';
import type { ToolExecutionContext } from '@jini-ai/core';
import { buildDevelopmentFaultTools, type DevelopmentFault } from '../testing/observability-fault-tool.js';

const context = (input: unknown, signal = new AbortController().signal) => ({
  input, signal,
} as ToolExecutionContext);

describe('development fault registration', () => {
  const kinds: DevelopmentFault[] = [
    'tool_throw', 'model_stream_cut', 'launch_failure', 'child_crash',
    'database_full', 'export_down', 'browser_error', 'slow_call',
  ];

  it.each(kinds)('runs the injected %s fixture and reads the marked record back', async kind => {
    const fault = new Error('Fixture failure');
    const reportError = vi.fn((_report: ErrorReport) => true);
    const readError = vi.fn(async ({ errorId }: { errorId: string }) => ({ row: { errorId } as ErrorOccurrenceRow }));
    const [tool] = buildDevelopmentFaultTools({
      faults: { [kind]: async ({ report }: { report: (error: unknown) => unknown }) => { await report(fault); } },
      authorize: () => 'allow', reportError, readError,
    });
    const result = await tool!.handler(context({ kind }));
    expect(result).toEqual({ kind, errorId: expect.stringMatching(/^ERR-/), saved: true });
    const { incidentId, selfTest, operation } = reportError.mock.calls[0]![0].context;
    expect(reportError).toHaveBeenCalledOnce();
    expect(reportError.mock.calls[0]![0].error).toBe(fault);
    expect({ incidentId, selfTest, operation }).toEqual({
      incidentId: (result as { errorId: string }).errorId, selfTest: true, operation: `observability.fault.${kind}`,
    });
    expect(readError).toHaveBeenCalledWith({ errorId: incidentId });
  });

  it('refuses absent fixtures, extra input and cancelled calls', async () => {
    const defaults = { authorize: () => 'deny' as const, reportError: vi.fn(), readError: vi.fn() };
    expect(buildDevelopmentFaultTools({ ...defaults, faults: {} })).toEqual([]);
    const run = vi.fn();
    const [tool] = buildDevelopmentFaultTools({ ...defaults, faults: { tool_throw: run } });
    expect(tool!.descriptor.requiresConfirmation).toBe(true);
    await expect(tool!.handler(context({ kind: 'child_crash' }))).rejects.toThrow('no fixture');
    await expect(tool!.handler(context({ kind: 'tool_throw', target: 'other' }))).rejects.toThrow('Choose one');
    await expect(tool!.handler(context({ kind: 'tool_throw' }, AbortSignal.abort()))).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});

it('exercises all isolated fault fixtures without a live service', async () => {
  const { createIsolatedFaultFixtures } = await import('../testing/observability-fault-fixtures.js');
  const fixtures = createIsolatedFaultFixtures();
  const reported = new Map<DevelopmentFault, unknown>();
  await Promise.all(Object.entries(fixtures).map(async ([key, run]) => {
    await run({
      signal: new AbortController().signal,
      report: error => { reported.set(key as DevelopmentFault, error); },
    });
  }));
  expect([...reported.keys()].sort()).toEqual(Object.keys(fixtures).sort());
  expect(reported.get('model_stream_cut')).toMatchObject({ message: expect.stringContaining('transport') });
  expect(reported.get('launch_failure')).toMatchObject({ code: expect.stringMatching(/ENOTDIR|ENOENT/) });
  expect(reported.get('child_crash')).toMatchObject({ code: 17 });
  expect(reported.get('database_full')).toMatchObject({ errcode: 13 });
  expect(reported.get('export_down')).toMatchObject({ status: 503 });
  expect(reported.get('browser_error')).toBeInstanceOf(TypeError);
});
