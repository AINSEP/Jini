import { expect, it, vi } from 'vitest';
import { handoffLaunch } from '../launch-child.js';
import type { ExecutorScope, StagedLaunch } from '../launch.js';

it('releases the acquired turn and staged files when the approval status cannot be written', async () => {
  const stop = vi.fn(async () => {});
  const releaseStagedResources = vi.fn(async () => {});
  const unavailable = new Error('status could not be written');
  const failure = new Error('launch failed');
  const failBeforeSpawn = vi.fn(async () => { throw failure; });
  const scope = {
    warm: { acquire: async () => ({ turn: { stop, personalToolApproval: 'unsupported' } }) },
    options: { personalToolApproval: {} },
    lifecycle: { emit: async () => { throw unavailable; }, onCancelRequested: () => () => {} },
    failBeforeSpawn,
  } as unknown as ExecutorScope;
  const staged = { prepared: {
    admitted: { input: { runId: 'run', liveChat: {} }, def: { name: 'Agent' }, streamFormat: 'stream-json' },
    resources: {}, lock: { releaseStagedResources },
  } } as unknown as StagedLaunch;

  await expect(handoffLaunch({ scope, staged })).rejects.toBe(failure);
  expect(stop).toHaveBeenCalledOnce();
  expect(releaseStagedResources).toHaveBeenCalledOnce();
  expect(failBeforeSpawn).toHaveBeenCalledWith(expect.objectContaining({
    runId: 'run', code: 'AGENT_SPAWN_FAILED', message: expect.stringContaining(unavailable.message),
  }));
});
