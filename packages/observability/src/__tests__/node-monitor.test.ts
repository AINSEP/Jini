import { expect, it, vi } from 'vitest';
import { checkHealthProbe, createHealthMonitor, httpHealthProbe, type HealthAlert } from '../node-monitor.js';

it('times out a probe even if it ignores cancellation', async () => {
  let probeSignal: AbortSignal | undefined;
  const hanging = new Promise<boolean>(() => {});
  const result = await checkHealthProbe(({ signal }) => {
    probeSignal = signal;
    return hanging;
  }, 5);
  expect(result).toBe(false);
  expect(probeSignal?.aborted).toBe(true);
});

it('accepts a liveness response and rejects an unrelated successful response', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ ok: true, version: '1' }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const probe = httpHealthProbe({ url: new URL('https://service.example/health'), fetch });
  expect(await checkHealthProbe(probe)).toBe(true);
  expect(await checkHealthProbe(probe)).toBe(false);
  expect(fetch).toHaveBeenCalledWith(new URL('https://service.example/health'), expect.objectContaining({ redirect: 'error' }));
});

it('alerts on outages, error jumps and new losses, with one notification per ongoing incident', async () => {
  const alerts: HealthAlert[] = [];
  let healthy = true;
  let counts = { errors: { current: 3, previous: 1 }, lostRecords: 2 };
  const monitor = createHealthMonitor({
    probe: () => healthy,
    readSignals: async () => counts,
    alert: async ({ alert }) => { alerts.push(alert); },
  });
  await monitor.poll();
  healthy = false;
  counts = { errors: { current: 12, previous: 4 }, lostRecords: 8 };
  await Promise.all([monitor.poll(), monitor.poll()]);
  await monitor.poll();
  expect(alerts).toEqual([
    { kind: 'app_down' },
    { kind: 'error_jump', current: 12, previous: 4 },
    { kind: 'lost_records', count: 6 },
  ]);

  healthy = true;
  counts = { errors: { current: 0, previous: 12 }, lostRecords: 0 };
  await monitor.poll();
  healthy = false;
  counts = { errors: { current: 10, previous: 0 }, lostRecords: 2 };
  await monitor.poll();
  expect(alerts.slice(3)).toEqual([
    { kind: 'app_down' },
    { kind: 'error_jump', current: 10, previous: 0 },
    { kind: 'lost_records', count: 2 },
  ]);
});

it('retries a failed delivery and reports an outage when the metrics source is unreachable', async () => {
  const alert = vi.fn<Parameters<typeof createHealthMonitor>[0]['alert']>()
    .mockRejectedValueOnce(new Error('recipient unavailable')).mockResolvedValue(undefined);
  const monitor = createHealthMonitor({
    probe: async () => { throw new Error('app unavailable'); },
    readSignals: async () => { throw new Error('metrics unavailable'); },
    alert,
  });
  await expect(monitor.poll()).rejects.toBeInstanceOf(AggregateError);
  await expect(monitor.poll()).rejects.toBeInstanceOf(AggregateError);
  await expect(monitor.poll()).rejects.toBeInstanceOf(AggregateError);
  expect(alert).toHaveBeenCalledTimes(2);
  expect(alert).toHaveBeenLastCalledWith(expect.objectContaining({ alert: { kind: 'app_down' } }));
});
