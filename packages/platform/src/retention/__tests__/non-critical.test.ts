import { expect, it, vi } from 'vitest';
import { createNonCriticalRetentionPolicies } from '../index.js';

it('applies the live age and on/off settings only to allowed disposable stores', async () => {
  const day = 86_400_000;
  const pruneOlderThan = vi.fn(async (_input: { cutoff: number }) => ({ removed: 1, freedBytes: 2 }));
  const measure = vi.fn(async () => ({ bytes: 2 }));
  const store = { pruneOlderThan, measure };
  const stores = { logs: store, traces: store, temporaryFiles: store, caches: store, crashDumps: store, chats: store };
  let settings: { enabled?: boolean; days?: number } = {};
  const policies = createNonCriticalRetentionPolicies({ stores, readSettings: () => settings });
  expect(policies.map(policy => policy.id)).toEqual(['logs', 'traces', 'temporaryFiles', 'caches', 'crashDumps']);

  const logs = policies[0]!;
  await expect(logs.measure()).resolves.toEqual({ bytes: 2 });
  expect(pruneOlderThan).not.toHaveBeenCalled();
  await expect(logs.sweep({ now: 80 * day })).resolves.toEqual({ removed: 1, freedBytes: 2 });
  expect(pruneOlderThan).toHaveBeenLastCalledWith({ cutoff: 20 * day });

  settings = { enabled: false, days: 3 };
  await expect(logs.sweep({ now: 80 * day })).resolves.toEqual({ removed: 0, freedBytes: 0 });
  expect(pruneOlderThan).toHaveBeenCalledTimes(1);
  settings = { enabled: true, days: 3 };
  await logs.sweep({ now: 80 * day });
  expect(pruneOlderThan).toHaveBeenLastCalledWith({ cutoff: 77 * day });

  settings = { enabled: true, days: -1 };
  await expect(logs.sweep({ now: 80 * day })).rejects.toThrow(/whole number/);
  expect(pruneOlderThan).toHaveBeenCalledTimes(2);
});
