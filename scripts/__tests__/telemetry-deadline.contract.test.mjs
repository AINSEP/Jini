import { setImmediate } from 'node:timers/promises';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createTracker } from '../../packages/diagnostics/src/observability/tracker.js';
import { createTelemetryTestProbe } from '../../packages/diagnostics/src/observability/telemetry-test.js';
import { expect, it } from 'vitest';

it('returns the healthy admission at the injected deadline even while another provider is pending', async () => {
  let expire;
  let finish;
  const stalled = new Promise(resolve => { finish = resolve; });
  const probe = createTelemetryTestProbe({}, { scheduleDeadline: input => { expire = input.expire; return () => {}; } });
  const tracker = createTracker({ observability: {
    ...createNoopObservabilityPort({}),
    reportError(input) {
      probe.accepted({ providerId: 'healthy', method: 'reportError', input }, { result: true });
      probe.accepted({ providerId: 'stalled', method: 'reportError', input }, { result: stalled });
    },
  } });
  try {
    const sending = probe.send({ tracker, error: new Error('Diagnostic'), userId: 'site:test' });
    expire();
    expect(await Promise.race([sending, setImmediate('deadline did not settle')])).toEqual({
      providers: [{ providerId: 'healthy', signals: ['error'] }],
    });
  } finally {
    finish(false);
  }
});
