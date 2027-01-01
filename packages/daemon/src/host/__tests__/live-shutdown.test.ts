import { expect, it, vi } from 'vitest';
import { boot, fixture, gate, stubExecutor } from './fixture.js';

const release = vi.hoisted(() => vi.fn());
vi.mock('../../agent-executor/live-chat/storage.js', () => ({
  applicationPeerTurns: () => ({ close: release }),
}));

async function setup(closeLiveChats: () => Promise<void>) {
  release.mockClear();
  const { required, controller, dispose } = fixture();
  const make = stubExecutor();
  const host = await boot(required, { makeAgentExecutor: (...args) => ({ ...make(...args), closeLiveChats }) });
  return { host, controller, dispose };
}

it('returns at the deadline and releases storage only after late worker completion', async () => {
  const stopped = gate();
  const started = gate();
  const { host, controller, dispose } = await setup(() => {
    started.release();
    return stopped.promise;
  });
  const closing = host.close({});
  await started.promise;
  controller.abort();
  try {
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    expect(release).not.toHaveBeenCalled();
  } finally {
    stopped.release();
    await closing;
  }
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
});

it('keeps storage open if the worker stop fails', async () => {
  const { host } = await setup(async () => { throw new Error('still running'); });
  await host.close({});
  expect(release).not.toHaveBeenCalled();
});
