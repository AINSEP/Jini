import { setImmediate } from 'node:timers/promises';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { combineObservabilityPorts } from '@jini-ai/diagnostics/observability';
import { expect, it } from 'vitest';

it('a healthy provider admits two concurrent incidents despite failed, declining and stalled siblings', async () => {
  const base = createNoopObservabilityPort({});
  const requests: Array<{ id: string | undefined; traceId: string | undefined }> = [];
  const faults: string[] = [];
  const pending: Array<(value: boolean) => void> = [];
  const port = combineObservabilityPorts({ ports: [
    { ...base, activeTraceIds() { throw new Error('lookup refused'); }, reportError() { throw new Error('provider failed'); } },
    { ...base, reportError: () => Promise.reject(new Error('delayed provider rejection')) },
    { ...base, reportError: () => false },
    { ...base, reportError: () => new Promise<boolean>(() => {}) },
    { ...base, activeTraceIds: () => ({ traceId: 'fixture-trace', spanId: 'fixture-span' }), reportError(report) {
      requests.push({ id: report.context.incidentId, traceId: report.context.trace?.traceId });
      return new Promise<boolean>(resolve => { pending.push(resolve); });
    } },
  ] }, { onFailure: () => { faults.push('provider'); } });
  const error = new Error('same cause in different occurrences');
  const ids = ['ERR-AAAA-BBBB-CCCC-0001', 'ERR-AAAA-BBBB-CCCC-0002'];
  const admitted = Promise.all(ids.map(incidentId => port.reportError({ error, context: { incidentId, operation: 'fixture.write' } })));
  expect(requests).toEqual(ids.map(id => ({ id, traceId: 'fixture-trace' })));
  for (const complete of pending) complete(true);
  expect(await Promise.race([admitted, setImmediate('not admitted')])).toEqual([true, true]);
  expect(faults).toEqual(Array.from({ length: 6 }, () => 'provider'));
});
