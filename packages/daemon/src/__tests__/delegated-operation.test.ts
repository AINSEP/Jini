import { expect, it, vi } from 'vitest';
import { createDelegatedOperationHandler } from '../delegated-operation.js';

const approval = { channel: 'mcp-ui', payload: { resource: { uri: 'ui://approval/exact' } } };
const call = {
  executionId: 'attempt-1',
  operationId: 'stable-op',
  principal: { id: 'owner-1' },
  run: { id: 'run-1' },
  input: {},
};

it('does not send a pending approval when the dispatch was cancelled', async () => {
  const controller = new AbortController();
  const cancellation = new Error('The owner cancelled this operation.');
  const emitSurface = vi.fn(async () => {});
  const handler = createDelegatedOperationHandler({
    toolId: 'draft.publish',
    dispatch: () => {
      controller.abort(cancellation);
      return { status: 'pending', approval };
    },
  });

  await expect(handler({ ...call, signal: controller.signal }, { emitSurface })).rejects.toBe(cancellation);
  expect(emitSurface).not.toHaveBeenCalled();
});

it('does not return a pending receipt when delivering the owner approval fails', async () => {
  const deliveryFailure = new Error('The owner stream stopped accepting approvals.');
  const emitSurface = vi.fn(async () => { throw deliveryFailure; });
  const handler = createDelegatedOperationHandler({
    toolId: 'draft.publish',
    dispatch: () => ({ status: 'pending', approval }),
  });

  await expect(handler({ ...call, signal: new AbortController().signal }, { emitSurface })).rejects.toBe(deliveryFailure);
  expect(emitSurface).toHaveBeenCalledExactlyOnceWith(approval);
});
