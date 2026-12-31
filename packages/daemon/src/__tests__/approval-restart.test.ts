import { createToolRegistry } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createToolExecutor } from '../tool-executor.js';

it('closes a persisted card on restart and fences even a delayed answer from its old executor', async () => {
  const registry = createToolRegistry({});
  const handler = vi.fn(async () => 'saved');
  registry.register({ descriptor: { id: 'save', requiresConfirmation: true }, policy: { authorize: () => 'allow' }, handler });
  const rows = new Set<string>();
  const close = vi.fn();
  const confirmations = {
    save: ({ executionId }: { executionId: string }) => { rows.add(executionId); },
    take: ({ executionId }: { executionId: string }) => rows.delete(executionId),
    closePending: ({ reason }: { reason: string }) => {
      for (const executionId of rows) close(executionId, reason);
      rows.clear();
    },
  };
  let show!: (id: string) => void;
  const shown = new Promise<string>(resolve => { show = resolve; });
  const start = () => createToolExecutor({ registry }, { confirmations, delegate: {
    onConfirm: ({ executionId }) => { show(executionId); },
  } });
  const old = start();
  const pending = old.execute({ principal: { id: 'owner' }, run: { id: 'run' }, toolId: 'save', input: {} });
  const executionId = await shown;
  const fresh = start();
  expect(close).toHaveBeenCalledWith(executionId, expect.stringMatching(/restarted/));
  expect(() => fresh.resumeConfirmation({ executionId, decision: 'confirm' })).toThrow();
  old.resumeConfirmation({ executionId, decision: 'confirm' });
  expect((await pending).status).not.toBe('completed');
  expect(handler).not.toHaveBeenCalled();
});

it('persists before display and consumes a live answer once', async () => {
  const registry = createToolRegistry({});
  const handler = vi.fn(async () => 'saved');
  registry.register({ descriptor: { id: 'save', requiresConfirmation: true }, policy: { authorize: () => 'allow' }, handler });
  const save = vi.fn();
  const take = vi.fn(() => true);
  const executor = createToolExecutor({ registry }, {
    confirmations: { save, take, closePending: vi.fn() },
    delegate: { onConfirm: ({ executionId }) => {
      expect(save).toHaveBeenCalledWith({ executionId, toolId: 'save', runId: 'run', principalId: 'owner' });
      return 'confirm';
    } },
  });
  const result = await executor.execute({ principal: { id: 'owner' }, run: { id: 'run' }, toolId: 'save', input: {} });
  expect(result.status).toBe('completed');
  expect(take).toHaveBeenCalledTimes(1);
  expect(() => executor.resumeConfirmation({ executionId: result.executionId, decision: 'confirm' })).toThrow();
  expect(handler).toHaveBeenCalledTimes(1);
});

it('never displays or executes an approval that could not be saved', async () => {
  const registry = createToolRegistry({});
  const handler = vi.fn(async () => 'saved');
  const onConfirm = vi.fn(() => 'confirm' as const);
  registry.register({ descriptor: { id: 'save', requiresConfirmation: true }, policy: { authorize: () => 'allow' }, handler });
  const executor = createToolExecutor({ registry }, {
    confirmations: { save: () => { throw new Error('unavailable'); }, take: () => false, closePending: vi.fn() },
    delegate: { onConfirm },
  });
  const result = await executor.execute({ principal: { id: 'owner' }, run: { id: 'run' }, toolId: 'save', input: {} });
  expect(result.status).toBe('failed');
  expect(onConfirm).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
});
