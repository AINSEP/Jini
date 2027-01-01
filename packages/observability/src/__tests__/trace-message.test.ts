import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { captureTraceContext, runTracedMessage } from '@jini-ai/core/contracts/observability';
import { expect, it } from 'vitest';

it('continues each worker message under only its own parent', async () => {
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads');
    import('@jini-ai/core/contracts/observability').then(({ runTracedMessage }) => {
      parentPort.on('message', async ({ traceparent }) => {
        const observability = { trackOperation: input => ({
          run: fn => fn(), end: outcome => parentPort.postMessage({ ...input, ...outcome }),
        }) };
        await runTracedMessage({ observability, traceparent, name: 'worker.read', work: () => 1 });
      });
    });
  `, { eval: true });
  try {
    const parent = `00-${'1'.repeat(32)}-${'2'.repeat(16)}-01`;
    worker.postMessage(captureTraceContext({ observability: { activeTraceparent: () => parent } }));
    expect(await once(worker, 'message')).toMatchObject([{ traceparent: parent, failed: false }]);
    worker.postMessage({ traceparent: 'invalid' });
    expect((await once(worker, 'message'))[0]).not.toHaveProperty('traceparent');
  } finally {
    await worker.terminate();
  }
});

it('preserves a rejected task and finishes once', async () => {
  const outcomes: unknown[] = [];
  const observability = { trackOperation: () => ({
    run: <T>(work: () => T) => work(), end: (outcome: unknown) => { outcomes.push(outcome); },
  }) };
  await expect(runTracedMessage({ observability, name: 'worker.read', work: async () => { throw new Error('failed'); } }))
    .rejects.toThrow('failed');
  expect(outcomes).toEqual([{ failed: true, outcome: 'failed' }]);
});
