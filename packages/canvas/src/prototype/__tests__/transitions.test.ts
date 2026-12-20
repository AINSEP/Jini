import { expect, it, vi } from 'vitest';
import { runTransition } from '../transitions.js';

it.each(['abort', 'reject'] as const)('commits a slide once when the adapter fails by %s', async failure => {
  const controller = new AbortController();
  const wrapper = document.createElement('div');
  const commit = vi.fn(async () => {});
  const run = vi.fn(async ({ commit: apply }: { commit: () => Promise<void> }) => {
    if (failure === 'reject') throw new Error('View transition rejected');
    controller.abort();
    expect(commit).toHaveBeenCalledTimes(1);
    // A skipped native transition can still invoke its update callback.
    await apply();
  });
  await runTransition({ run }, {
    from: wrapper, to: wrapper, commit, signal: controller.signal, matches: [],
    transition: { kind: 'slide', direction: 'left', durationMs: 200, easing: 'linear' },
  });
  expect(run).toHaveBeenCalledTimes(1);
  expect(commit).toHaveBeenCalledTimes(1);
});
