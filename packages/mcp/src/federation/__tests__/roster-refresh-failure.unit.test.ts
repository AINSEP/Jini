import { expect, it, vi } from 'vitest';
import { createMcpRosterChangeBus } from '../roster-change.js';

it.each(['throw', 'reject'] as const)('contains a refresh listener %s and still fails closed on lowering', async (mode) => {
  const fault = new Error('private refresh details');
  const refused = new Error('Stop the active session before lowering access.');
  const onRefreshFailure = vi.fn(() => { throw new Error('reporting unavailable'); });
  const bus = createMcpRosterChangeBus({ createLoweringError: () => refused }, { onRefreshFailure });
  const healthy = vi.fn();
  bus.on({ key: 'broken', listener: () => { if (mode === 'throw') throw fault; return Promise.reject(fault); } });
  bus.on({ key: 'healthy', listener: healthy });

  await expect(bus.notify()).resolves.toBeUndefined();
  expect(healthy).toHaveBeenCalledTimes(1);
  expect(onRefreshFailure).toHaveBeenCalledExactlyOnceWith({ error: fault });
  await expect(bus.notify({ lowered: { serverIds: ['server'] } })).rejects.toBe(refused);
  expect(onRefreshFailure).toHaveBeenCalledTimes(1);
});
