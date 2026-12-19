import { expect, it, vi } from 'vitest';
import { createRoutineRunHandler, type RoutineRunHandlerRequired } from '../run-handler.js';
import { createInMemoryRoutineStore } from '../routine-store.js';
import type { RoutineRun } from '../types.js';

async function fixture() {
  const routine = await createInMemoryRoutineStore({}, { newId: () => 'routine' }).create({
    name: 'Report', prompt: 'Private input', target: { mode: 'create_each_run' },
    schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' },
  }, { creatorId: 'host-owner' });
  const run: RoutineRun = {
    id: 'run', routineId: routine.id, trigger: 'scheduled', status: 'running',
    startedAt: 120, projectId: '', conversationId: '', agentRunId: '',
    completedAt: null, summary: null, error: null, errorCode: null,
  };
  const scope = { principalId: 'host-owner', workspaceId: 'workspace' };
  const chat = {
    create: vi.fn(async () => true), appendMessage: vi.fn(async () => true), delete: vi.fn(async () => true),
  };
  const owners = { resolveCurrentOwner: vi.fn(async (_input: { creatorId: string }) => scope) };
  const approvals = { track: vi.fn(), untrack: vi.fn() };
  const runStarter = {
    acceptOwnerChatRun: vi.fn<RoutineRunHandlerRequired<string>['runStarter']['acceptOwnerChatRun']>(async () => ({ runId: 'agent-run' })),
    watchSettlement: vi.fn<RoutineRunHandlerRequired<string>['runStarter']['watchSettlement']>(async () => ({ status: 'completed', text: '  Done \n now  ' })),
  };
  const handler = createRoutineRunHandler({
    chatHistory: () => chat, owners, approvals, runStarter,
    chooseAgent: () => ({ agentId: 'agent', model: 'model' }),
    updateRun: () => {}, newId: () => 'assistant', now: () => 120,
    identify: ({ runId, slotAt }) => ({ conversationId: runId, userMessageId: `user-${slotAt}`, marker: 'marker' }),
    redact: () => ({ text: 'Redacted input' }),
    localeTime: () => '09:00', catchUpText: ({ localTime }) => `Missed ${localTime}`,
  });
  const handle = await handler({ routine, trigger: 'scheduled', startedAt: 120, runId: run.id, catchUp: true, slotAt: 90 });
  return { handle, run, chat, owners, approvals, runStarter, scope };
}

it('does no storage, owner lookup or agent I/O until a claim wins', async () => {
  const { handle, chat, owners, runStarter } = await fixture();
  handle.discardUnstarted?.();
  expect(await handle.completion).toEqual({ status: 'canceled' });
  expect(owners.resolveCurrentOwner).not.toHaveBeenCalled();
  expect(chat.create).not.toHaveBeenCalled();
  expect(runStarter.acceptOwnerChatRun).not.toHaveBeenCalled();
});

it('prepares the scoped redacted turn, then tracks and settles an accepted attempt', async () => {
  const { handle, run, chat, runStarter, approvals, scope } = await fixture();
  await handle.prepare?.(run);
  expect(chat.appendMessage).toHaveBeenCalledWith({
    conversationId: run.id, message: { id: 'user-90', role: 'user', content: 'Missed 09:00\n\nRedacted input', createdAt: 120 },
  }, {});
  await handle.start?.();
  expect(runStarter.acceptOwnerChatRun).toHaveBeenCalledWith(expect.objectContaining({
    ...scope, messageId: 'assistant', conversationId: run.id,
  }), { agentId: 'agent', routine: 'marker' });
  expect(handle.agentRunId).toBe('agent-run');
  expect(await handle.completion).toEqual({ status: 'succeeded', summary: 'Done now' });
  expect(approvals.track).toHaveBeenCalledWith({ ...scope, routineRunId: run.id, agentRunId: 'agent-run', messageId: 'assistant' });
  expect(approvals.untrack).toHaveBeenCalledWith({ agentRunId: 'agent-run' });
  handle.discard?.();
  expect(chat.delete).not.toHaveBeenCalled();
});

it('discards the stub after refused acceptance', async () => {
  const { handle, run, chat, runStarter } = await fixture();
  runStarter.acceptOwnerChatRun.mockResolvedValue(null);
  await handle.prepare?.(run);
  await expect(handle.start?.()).rejects.toThrow('could not start');
  handle.discard?.();
  expect(chat.delete).toHaveBeenCalledWith({ id: run.id }, {});
  expect(await handle.completion).toEqual({ status: 'canceled' });
});
