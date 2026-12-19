import { expect, it, vi } from 'vitest';
import { createInMemoryEventLog, createRunLifecycle } from '@jini-ai/daemon';
import { fromAssistantHost } from '../assistant-host.js';

it('CLI replays output from before acceptance, follows live events and waits for actual cancellation', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const startTurn = vi.fn(async () => {
    const { run } = await lifecycle.start({ contextRef: 'test' });
    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'early' } } });
    return { runId: run.id };
  });
  const chat = fromAssistantHost({ lifecycle, startTurn }, () => ({ agentId: 'cli', model: 'small', scope: { workspace: 1 } }));
  const message = { text: 'hello', conversationId: 'c', requestId: 'retry' };
  const [receipt, replay] = await Promise.all([chat.send(message), chat.send(message)]);
  const { runId } = receipt;
  expect(startTurn).toHaveBeenCalledTimes(1);
  expect(startTurn).toHaveBeenCalledWith({ prompt: 'hello', agentId: 'cli' },
    { model: 'small', scope: { workspace: 1 }, conversationId: 'c' });
  expect(replay).toEqual(receipt);
  const first = await chat.read(receipt);
  expect(first).toMatchObject({ text: 'early', done: false });
  await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta: ' late' } } });
  const cancel = vi.fn();
  lifecycle.onCancelRequested({ runId, listener: cancel });
  await Promise.all([chat.stop(receipt), chat.stop(receipt)]);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect((await chat.read(receipt)).done).toBe(false);
  await lifecycle.finish({ runId, status: 'cancelled', code: null, signal: null, resumable: false });
  expect(await chat.read({ runId, cursor: first.cursor })).toMatchObject({
    text: 'early late', done: true, status: 'canceled',
    events: [{ kind: 'text', text: ' late' }, { kind: 'state', status: 'canceled' }],
  });
  chat.close();
});
