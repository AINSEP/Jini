import { expect, it, vi } from 'vitest';
import { createTerminalQueueRetentionPolicies } from '../terminal-queues.js';

it('measures and sweeps the explicitly bound disposable stores using the configured age', async () => {
  const days = 14;
  const day = 86_400_000;
  const now = () => 60 * day;
  const purgeTerminal = vi.fn(async ({ dryRun }: { dryRun?: boolean }) => dryRun ? 2 : 1);
  const policies = createTerminalQueueRetentionPolicies({ stores: { notifications: { purgeTerminal } }, now, days });
  expect(policies.map(policy => policy.id)).toEqual(['notifications']);
  const [policy] = policies;
  expect(await policy!.measure()).toEqual({ bytes: null, items: 2 });
  expect(await policy!.sweep({ now: now() + day })).toEqual({ freedBytes: null, removed: 1 });
  expect(purgeTerminal.mock.calls).toEqual([[{ before: 46 * day, dryRun: true }], [{ before: 47 * day }]]);
});
