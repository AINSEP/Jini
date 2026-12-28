import { expect, it, vi } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import { createRoutineCommands } from '../commands.js';
import { createInMemoryRoutineStore } from '../routine-store.js';
import { validateSchedule } from '../schedule.js';
import { contributeRoutineTools, ROUTINE_TOOL_COPY, type RoutineToolsRequired } from '../tools.js';

const actor = { principalId: 'owner', workspaceId: 'workspace' };
const draft = { name: 'Report', prompt: 'Summarize notes', schedule: { kind: 'weekly', time: '09:00', timezone: 'UTC', weekday: 1 } };

function fixture(overrides: Partial<RoutineToolsRequired> = {}) {
  const store = createInMemoryRoutineStore({}, { newId: () => 'test' });
  const state = { owner: true };
  const message = { reason: 'refused', message: 'Access refused.' };
  const refusals = {
    forbidden: message, missing: message, starting: message, 'desktop-only': message,
    'assistant-off': message, 'other-window': message, error: message,
  };
  const commands = createRoutineCommands({
    store, service: { rescheduleOne: vi.fn(), unschedule: vi.fn(), runNow: vi.fn() },
    access: async () => state.owner, availability: () => 'ready',
    target: { mode: 'create_each_run' }, refusals, onCommandCommitted() {},
  });
  const requireHumanConfirm = vi.fn<RoutineToolsRequired['requireHumanConfirm']>(async () => ({ confirmed: true }));
  const contributor = contributeRoutineTools({
    commands, validateSchedule, availability: () => 'ready', refusals, copy: ROUTINE_TOOL_COPY,
    resolveOwnerActor: async () => state.owner ? actor : null, permission: 'routines.manage', requireHumanConfirm, ...overrides,
  });
  const tools = contributor.build({ workspaceId: actor.workspaceId, authorize: vi.fn() }, {} as never);
  function call(id: string, input: unknown) {
    const ctx = { input, principal: { id: actor.principalId }, signal: new AbortController().signal } as ToolExecutionContext;
    return tools.find(tool => tool.descriptor.id === id)!.handler(ctx, {});
  }
  return { call, store, state, requireHumanConfirm, tools };
}

it('requires fresh confirmation for create, pause and delete and marks deletion as dangerous', async () => {
  const { call, store, requireHumanConfirm } = fixture();
  requireHumanConfirm.mockImplementationOnce(async () => {
    expect(await store.list()).toEqual([]);
    return { confirmed: true };
  });
  expect(await call('routine_create', draft)).toMatchObject({ created: true });
  const first = await store.get({ id: 'routine-test' });
  expect(await call('routine_set_enabled', { id: 'routine-test', revision: first?.revision, enabled: false })).toMatchObject({ changed: true });
  const paused = await store.get({ id: 'routine-test' });
  expect(paused?.enabled).toBe(false);
  expect(await call('routine_delete', { id: 'routine-test', revision: paused?.revision })).toEqual({ deleted: true });
  expect(await store.list()).toEqual([]);
  expect(requireHumanConfirm.mock.calls.map(([call]) => call.spec.toolId)).toEqual([
    'routine_create', 'routine_set_enabled', 'routine_delete',
  ]);
  expect(requireHumanConfirm.mock.calls[2]?.[0].spec.danger).toBe(true);
});

it('refuses invalid and stale input before showing a card, and rechecks access after acceptance', async () => {
  const { call, store, state, requireHumanConfirm } = fixture();
  expect(await call('routine_create', { ...draft, schedule: { ...draft.schedule, weekday: 'monday' } })).toMatchObject({ created: false });
  await call('routine_create', draft);
  expect(await call('routine_delete', { id: 'routine-test', revision: 88 })).toMatchObject({ deleted: false });
  expect(requireHumanConfirm).toHaveBeenCalledTimes(1);
  requireHumanConfirm.mockImplementationOnce(async () => {
    state.owner = false;
    return { confirmed: true };
  });
  expect(await call('routine_create', draft)).toMatchObject({ created: false, note: 'Access refused. Nothing was changed.' });
  expect(await store.list()).toHaveLength(1);
});

it('refuses a revision changed while the card was open', async () => {
  const { call, store, requireHumanConfirm } = fixture();
  await call('routine_create', draft);
  requireHumanConfirm.mockImplementationOnce(async () => {
    await store.update({ id: 'routine-test', patch: { name: 'Changed while awaiting approval' } }, { expectedRevision: 1 });
    return { confirmed: true };
  });
  expect(await call('routine_delete', { id: 'routine-test', revision: 1 })).toMatchObject({ deleted: false });
  expect(await store.get({ id: 'routine-test' })).toMatchObject({ name: 'Changed while awaiting approval', revision: 2 });
});

it('skips only the cards a host turns off and marks prompt routines agent-created when asked', async () => {
  const { call, store, requireHumanConfirm, tools } = fixture({ confirm: { create: false, setEnabled: false }, markAgentCreated: true });
  expect(await call('routine_create', draft)).toMatchObject({ created: true });
  expect(await store.get({ id: 'routine-test' })).toMatchObject({ createdByKind: 'agent' });
  expect(await call('routine_set_enabled', { id: 'routine-test', revision: 1, enabled: false })).toMatchObject({ changed: true });
  expect(requireHumanConfirm).not.toHaveBeenCalled();
  expect(await call('routine_set_enabled', { id: 'routine-test', revision: 1, enabled: true })).toEqual({
    changed: false, error: 'This routine changed since you looked. List routines again.',
  });
  requireHumanConfirm.mockResolvedValueOnce({ confirmed: false, reason: 'declined' });
  expect(await call('routine_delete', { id: 'routine-test', revision: 2 })).toMatchObject({ deleted: false });
  expect(requireHumanConfirm).toHaveBeenCalledOnce();
  const describe = (id: string) => tools.find(tool => tool.descriptor.id === id)!.descriptor.description;
  expect(describe('routine_set_enabled')).not.toContain('card');
  expect(describe('routine_delete')).toContain('confirms a card');
});

it('keeps the card for spending and grants when the create card is off', async () => {
  const { call, requireHumanConfirm } = fixture({ confirm: { create: false } });
  await call('routine_create', { ...draft, spend: { autoPay: false } });
  expect(requireHumanConfirm).toHaveBeenCalledOnce();
});

it('words tool results through the message port', async () => {
  const { call } = fixture({ message: ({ key }) => `fr:${key}` });
  expect(await call('routine_create', { ...draft, name: '' })).toEqual({ created: false, error: 'fr:A routine needs a name and a prompt.' });
  const invalid = await call('routine_create', { ...draft, schedule: { ...draft.schedule, weekday: 'monday' } });
  expect(invalid).toMatchObject({ error: expect.stringMatching(/^fr:That schedule is not valid: (?!\{detail\})/) });
});
