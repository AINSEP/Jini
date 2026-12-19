import { expect, it, vi } from 'vitest';
import { createRoutineCommands, toRunSummary, type RoutineCommandAvailability } from '../commands.js';
import { createInMemoryRoutineStore } from '../routine-store.js';

const actor = { principalId: 'owner', workspaceId: 'workspace' };
const draft = { name: 'Report', prompt: 'Summarize notes', schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' } };

function fixture() {
  const store = createInMemoryRoutineStore({}, { newId: () => 'test' });
  const state = { allowed: true, availability: 'ready' as RoutineCommandAvailability };
  const message = { reason: 'refused', message: 'Please try again.' };
  const refusals = {
    forbidden: message, missing: message, starting: message, 'desktop-only': message,
    'assistant-off': message, 'other-window': message, error: message,
  };
  const service = {
    rescheduleOne: vi.fn(), unschedule: vi.fn(),
    runNow: vi.fn(async () => ({ projectId: 'p', conversationId: 'c', agentRunId: 'a' })),
  };
  const onCommandCommitted = vi.fn();
  const availability = vi.fn(() => state.availability);
  const log = vi.fn();
  const commands = createRoutineCommands({
    store, service, access: async () => state.allowed, availability,
    target: { mode: 'reuse', projectId: 'trusted' }, refusals, onCommandCommitted,
  }, { log });
  return { commands, store, state, service, onCommandCommitted, availability, log };
}

it('checks access before readiness and uses the host readiness refusal', async () => {
  const { commands, store, state, availability } = fixture();
  state.allowed = false;
  expect(await commands.create({ actor, draft })).toMatchObject({ status: 403 });
  expect(availability).not.toHaveBeenCalled();
  state.allowed = true;
  state.availability = 'starting';
  expect(await commands.create({ actor, draft })).toMatchObject({ status: 503, availability: 'starting' });
  expect(await store.list()).toEqual([]);
});

it('stamps creator and target, projects private fields away, and reschedules only after persistence', async () => {
  const { commands, store, service, onCommandCommitted } = fixture();
  const hostileDraft = { ...draft, creatorId: 'impostor', target: { mode: 'create_each_run' }, context: {} };
  const seen: Array<string | undefined> = [];
  onCommandCommitted.mockImplementation(async () => {
    seen.push((await store.get({ id: 'routine-test' }))?.creatorId);
  });
  const created = await commands.create({ actor, draft: hostileDraft });
  expect(created).toMatchObject({ ok: true, routine: { creatorId: 'owner', target: { mode: 'reuse', projectId: 'trusted' } } });
  expect(created).not.toHaveProperty('routine.context');
  await vi.waitFor(() => expect(seen).toEqual(['owner']));
  expect(service.rescheduleOne).toHaveBeenCalledWith({ routineId: 'routine-test' }, {});
  expect(onCommandCommitted).toHaveBeenCalledWith({ kind: 'create', routineId: 'routine-test' }, {});
  const key = { actor, id: 'routine-test' };
  expect(await commands.runNow(key)).toEqual({ ok: true, run: { projectId: 'p', conversationId: 'c', agentRunId: 'a' } });
  expect(await commands.listRuns(key)).toEqual({ ok: true, runs: [], nextCursor: null });
  expect(await commands.delete(key)).toEqual({ ok: true });
  expect(service.unschedule).toHaveBeenCalledWith({ routineId: 'routine-test' });
  expect(await commands.get(key)).toMatchObject({ status: 404 });
});

it('keeps a committed row when either post-commit effect fails', async () => {
  const { commands, store, service, onCommandCommitted, log } = fixture();
  service.rescheduleOne.mockImplementation(() => { throw new Error('timer'); });
  onCommandCommitted.mockRejectedValue(new Error('hook'));
  expect(await commands.create({ actor, draft })).toMatchObject({ ok: true });
  expect((await store.get({ id: 'routine-test' }))?.name).toBe(draft.name);
  expect(log.mock.calls.map(([entry]) => entry.event)).toEqual([
    'routine-schedule-after-commit-failed', 'routine-commit-hook-failed',
  ]);
});

it('projects legacy run identifiers and omits private and null fields', () => {
  expect(toRunSummary({ run: {
    id: 'run', trigger: 'scheduled', status: 'running', summary: null, completedAt: null,
    errorCode: null, holderId: 'private', approvalRef: 'private', slotAt: 123,
  } })).toEqual({ runId: 'run', trigger: 'scheduled', status: 'running', slotAt: 123 });
});
