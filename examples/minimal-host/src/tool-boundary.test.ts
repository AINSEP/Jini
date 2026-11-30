import { beforeAll, describe, expect, it } from 'vitest';
import { createToolExecutor } from '@jini-ai/daemon';
import { runToolBoundaryCanary, type ToolBoundaryReport } from './tool-boundary.js';

describe('minimal host direct tool boundary', () => {
  let report: ToolBoundaryReport;
  beforeAll(async () => { report = await runToolBoundaryCanary({}); }, 10_000);

  it('runs an allowed handler exactly once with the supplied input', () => {
    const witness = report.witnesses.find(item => item.scenario === 'allowed');
    expect(witness?.result).toMatchObject({ status: 'completed', output: 'minimal-host-input', truncated: false });
    expect(witness?.handlerCalls).toBe(1);
  });

  it('denies policy access without invoking the handler or returning output', () => {
    const witness = report.witnesses.find(item => item.scenario === 'denied');
    expect(witness?.result.status).toBe('denied');
    expect(witness?.result.output).toBeUndefined();
    expect(witness?.handlerCalls).toBe(0);
    expect(witness?.audit.events.map(event => event.phase)).toEqual(['requested', 'denied']);
  });

  it.each([
    { scenario: 'confirmation-allowed', status: 'completed', calls: 1 },
    { scenario: 'confirmation-denied', status: 'confirmation-denied', calls: 0 },
  ])('parks $scenario until a separate confirmation decision', ({ scenario, status, calls }) => {
    const witness = report.witnesses.find(item => item.scenario === scenario);
    expect(witness?.pendingConfirmation).toEqual({
      settled: false, handlerCalls: 0, phases: ['requested', 'authorized'],
    });
    expect(witness?.result.status).toBe(status);
    expect(witness?.handlerCalls).toBe(calls);
  });

  it.each(['timed-out', 'cancelled'])('propagates %s to the handler signal and audit', scenario => {
    const witness = report.witnesses.find(item => item.scenario === scenario);
    expect(witness?.result.status).toBe(scenario);
    expect(witness?.result.output).toBeUndefined();
    expect(witness?.handlerCalls).toBe(1);
    expect(witness?.aborted).toBe(true);
    expect(witness?.audit.events.map(event => event.phase)).toEqual(['requested', 'authorized', 'started', scenario]);
  });

  it('truncates UTF-8 bytes without exposing a partial character', () => {
    const witness = report.witnesses.find(item => item.scenario === 'truncated');
    expect(witness?.result).toMatchObject({ status: 'completed', output: 'é', truncated: true });
    expect(Buffer.byteLength(String(witness?.result.output), 'utf8')).toBeLessThanOrEqual(5);
  });

  it('retains a distinct identity-bound ordered audit for every execution', () => {
    expect(report.marker).toBe('MINIMAL_HOST_TOOL_BOUNDARY_OK');
    expect(report.witnesses.map(item => item.scenario)).toEqual([
      'allowed', 'denied', 'confirmation-allowed', 'confirmation-denied', 'timed-out', 'cancelled', 'truncated',
    ]);
    expect(new Set(report.witnesses.map(item => item.result.executionId)).size).toBe(7);
    for (const witness of report.witnesses) {
      expect(witness.audit).toMatchObject({ executionId: witness.result.executionId,
        toolId: `minimal.${witness.scenario}`, principalId: 'minimal-host-principal', runId: `minimal-host-tool-${witness.scenario}` });
      expect(witness.audit.events[0]?.phase).toBe('requested');
      expect(witness.audit.events.at(-1)?.phase).toBe(witness.result.status);
    }
  });

  it('refuses to report success when the executor loses its audit', async () => {
    const createExecutor: typeof createToolExecutor = (required, optional = {}) => ({
      ...createToolExecutor(required, optional), getAuditRecord: () => null,
    });
    await expect(runToolBoundaryCanary({}, { createExecutor })).rejects.toThrow('allowed: audit record is missing');
  });

  it('refuses a successful result whose audit belongs to another run', async () => {
    const createExecutor: typeof createToolExecutor = (required, optional = {}) => {
      const executor = createToolExecutor(required, optional);
      return { ...executor, getAuditRecord: args => {
        const record = executor.getAuditRecord(args);
        return record ? { ...record, runId: 'another-run' } : null;
      } };
    };
    await expect(runToolBoundaryCanary({}, { createExecutor })).rejects.toThrow('allowed: audit run does not match');
  });
});
