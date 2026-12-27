import type { ToolExecutionContext } from '@jini-ai/core';
import { validateSchedule } from '../schedule.js';
import { contributeRoutineTools, ROUTINE_TOOL_COPY, type RoutineToolsRequired } from '../tools.js';
import { expect, it, vi } from 'vitest';
import { createRoutineCommands } from '../commands.js';
import { RoutineHandlerSet, type RoutineJobHandler } from '../handlers.js';
import { createInMemoryRoutineStore } from '../routine-store.js';

const actor = { principalId: 'owner', workspaceId: 'workspace' };
const target = { mode: 'create_each_run' } as const;
const schedule = { kind: 'daily', time: '09:00', timezone: 'UTC' } as const;
const draft = { name: 'Report', schedule };
const reminder = { kind: 'reminder', input: { text: 'Send the report' } };
const agentRun = { kind: 'agent-run', input: { prompt: 'Write the report' } };
const autoPay = { autoPay: true, currency: 'USD', capMicros: 50_000_000, per: 'month' } as const;

function createFixture() {
  const store = createInMemoryRoutineStore({});
  const start: RoutineJobHandler['start'] = () => ({ completion: Promise.resolve({ status: 'succeeded' }) });
  const registry = new RoutineHandlerSet([
    { kind: 'reminder', creationApproval: 'none', inputSchema: { type: 'object' }, start },
    { kind: 'agent-run', creationApproval: 'when-agent-created', inputSchema: { type: 'object' }, start },
  ]);
  const service = {
    jobHandler: registry.get.bind(registry), validateJob: registry.validate.bind(registry),
    rescheduleOne: vi.fn(), unschedule: vi.fn(), runNow: vi.fn(),
  };
  const refusal = { reason: 'denied', message: 'Access denied' };
  const refusals = {
    forbidden: refusal, starting: refusal, 'desktop-only': refusal,
    'assistant-off': refusal, 'other-window': refusal, error: refusal, missing: refusal,
  };
  const commands = createRoutineCommands({
    store, service, access: async () => true, availability: () => 'ready', target, onCommandCommitted: vi.fn(), refusals,
  });
  const approve = vi.fn(async () => true);
  return { commands, store, service, approve, agent: { approve }, refusals };
}

it('creates an agent reminder immediately and holds an agent job until its approval resolves', async () => {
  const { commands, store, service, approve, agent } = createFixture();
  const reminderResult = await commands.create({ actor, draft: { ...draft, job: reminder } }, { agent });
  expect(reminderResult).toMatchObject({ ok: true, routine: { enabled: true, job: reminder } });
  expect(approve).not.toHaveBeenCalled();
  let confirm!: (value: boolean) => void;
  approve.mockImplementation(() => new Promise(resolve => { confirm = resolve; }));
  const creating = commands.create({ actor, draft: { ...draft, job: agentRun } }, { agent });
  await vi.waitFor(() => expect(approve).toHaveBeenCalledOnce());
  expect(await store.list()).toHaveLength(1);
  expect(service.rescheduleOne).toHaveBeenCalledOnce();
  confirm(true);
  expect(await creating).toMatchObject({ ok: true, routine: { job: agentRun } });
  expect(await store.list()).toContainEqual(expect.objectContaining({ job: agentRun, createdByKind: 'agent' }));
});

it('saves the job input presented for approval even when the caller edits it while waiting', async () => {
  const { commands, store } = createFixture();
  const job = { kind: 'agent-run', input: { prompt: 'Original' } };
  await commands.create({ actor, draft: { ...draft, job } }, {
    agent: { approve: async () => {
      job.input.prompt = 'Changed';
      return true;
    } },
  });
  expect(await store.list()).toMatchObject([{ job: { input: { prompt: 'Original' } } }]);
});

it('requires approval for grants changes and raised limits from agents only', async () => {
  const { commands, store, approve, agent } = createFixture();
  const { id } = await store.create({ ...draft, job: agentRun, prompt: '', target });
  const patch = { grants: { browser: 'read' }, limits: { costMicros: 5_000_000 } };
  approve.mockResolvedValueOnce(false);
  expect(await commands.update({ actor, id, patch }, { agent })).toMatchObject({ ok: false, reason: 'ROUTINE_APPROVAL_REQUIRED' });
  expect((await store.get({ id }))?.grants).toBeFalsy();
  expect(approve).toHaveBeenCalledOnce();
  expect(await commands.update({ actor, id, patch })).toMatchObject({ ok: true, routine: patch });
  expect(approve).toHaveBeenCalledOnce();
});

it('rejects a mismatched revision before presenting an update for approval', async () => {
  const { commands, store, approve, agent } = createFixture();
  const { id, revision } = await store.create({ ...draft, job: agentRun, prompt: '', target });
  const patch = { grants: { browser: 'read' } };
  await expect(commands.update({ actor, id, patch }, { agent, expectedRevision: (revision ?? 0) + 1 })).rejects.toThrow();
  expect(approve).not.toHaveBeenCalled();
  expect((await store.get({ id }))?.grants).toBeFalsy();
});

it.each([
  ['declined', 403, 'ROUTINE_APPROVAL_DECLINED', 'Die Genehmigung wurde abgelehnt.'],
  ['expired', 408, 'ROUTINE_APPROVAL_EXPIRED', 'Die Genehmigung ist abgelaufen.'],
] as const)('reports a %s approval and leaves the scheduled job unsaved', async (reason, status, code, message) => {
  const { commands, store } = createFixture();
  const result = await commands.create({ actor, draft: { ...draft, job: agentRun } }, {
    agent: { locale: 'de', approve: async () => ({ approved: false, reason }) },
  });
  expect(result).toEqual({ ok: false, status, reason: code, message });
  expect(await store.list()).toEqual([]);
});

it('re-arms approval on a reminder when turning on auto-pay, changing periods or changing timezones', async () => {
  const { commands, store, approve, agent } = createFixture();
  const { id } = await store.create({ ...draft, job: reminder, prompt: '', target });
  expect(await commands.update({ actor, id, patch: { spend: autoPay } }, { agent })).toMatchObject({ ok: true });
  expect(await commands.update({ actor, id, patch: { spend: { ...autoPay, per: 'week' } } }, { agent })).toMatchObject({ ok: true });
  expect(await commands.update({ actor, id, patch: { schedule: { ...schedule, timezone: 'Europe/London' } } }, { agent })).toMatchObject({ ok: true });
  expect(approve).toHaveBeenCalledTimes(3);
});


it('returns the exact cap error from the agent create tool without opening a card', async () => {
  const { commands, store, refusals } = createFixture();
  const requireHumanConfirm = vi.fn<RoutineToolsRequired['requireHumanConfirm']>(async () => ({ confirmed: true }));
  const contributor = contributeRoutineTools({
    commands, validateSchedule, availability: () => 'ready', refusals, copy: ROUTINE_TOOL_COPY,
    resolveOwnerActor: async () => actor, permission: 'routines.manage', requireHumanConfirm,
  });
  const tools = contributor.build({ workspaceId: actor.workspaceId, authorize: vi.fn() }, {} as never);
  const create = tools.find(tool => tool.descriptor.id === 'routine_create')!;
  const ctx = {
    input: { ...draft, job: reminder, spend: { autoPay: true } },
    principal: { id: actor.principalId }, signal: new AbortController().signal,
  } as ToolExecutionContext;
  expect(await create.handler(ctx, {})).toMatchObject({
    created: false, code: 'ROUTINE_SPEND_CAP_REQUIRED',
    error: 'ROUTINE_SPEND_CAP_REQUIRED: auto-pay is on but no spending cap is set; set a maximum amount per run, day, week or month before saving',
  });
  expect(requireHumanConfirm).not.toHaveBeenCalled();
  expect(await store.list()).toEqual([]);
});

it('re-arms approval when changing a reminder into an agent job or changing its prompt or time', async () => {
  const { commands, store, approve, agent } = createFixture();
  const { id } = await store.create({ ...draft, job: reminder, prompt: '', target });
  expect(await commands.update({ actor, id, patch: { job: agentRun } }, { agent })).toMatchObject({ ok: true });
  expect(await commands.update({ actor, id, patch: { job: { ...agentRun, input: { prompt: 'New prompt' } } } }, { agent }))
    .toMatchObject({ ok: true });
  expect(await commands.update({ actor, id, patch: { schedule: { ...schedule, time: '10:00' } } }, { agent }))
    .toMatchObject({ ok: true });
  expect(approve).toHaveBeenCalledTimes(3);
});

it('asks the owner before an agent can pre-approve actions or change the job they belong to', async () => {
  const { commands, approve, agent } = createFixture();
  const grants = { actions: [{ toolId: 'post', input: { channel: 'news' } }] };
  approve.mockResolvedValueOnce(false);
  expect(await commands.create({ actor, draft: { ...draft, job: reminder, grants } }, { agent })).toMatchObject({ reason: 'ROUTINE_APPROVAL_REQUIRED' });
  const created = await commands.create({ actor, draft: { ...draft, job: reminder, grants } }, { agent });
  if (!created.ok) throw new Error(created.message);
  expect(created.routine.grants).toEqual(grants);
  const { id } = created.routine;
  approve.mockClear();
  await commands.update({ actor, id, patch: { name: 'Renamed' } }, { agent });
  expect(approve).not.toHaveBeenCalled();
  approve.mockResolvedValue(false);
  for (const patch of [
    { schedule: { ...schedule, time: '10:00' } },
    { grants: { actions: [{ toolId: 'post', input: { channel: 'private' } }] } },
  ]) expect(await commands.update({ actor, id, patch }, { agent })).toMatchObject({ reason: 'ROUTINE_APPROVAL_REQUIRED' });
  expect(approve).toHaveBeenCalledTimes(2);
});

it('validates the per-run limit and persists the owner-reviewed varying-content grant', async () => {
  const { commands, approve, agent } = createFixture();
  const action = {
    toolId: 'post', input: { channel: 'news', text: 'Draft' },
    varyingContent: { fields: ['text'], maxCallsPerRun: 2 },
  };
  const grants = { actions: [action], allowContentChanges: false };
  const create = (maxCallsPerRun: number) => commands.create({ actor, draft: {
    ...draft, job: reminder, grants: { ...grants, actions: [{ ...action, varyingContent: { fields: ['text'], maxCallsPerRun } }] },
  } }, { agent });
  await expect(create(0)).rejects.toMatchObject({ apiError: { details: { reason: 'ROUTINE_JOB_CONFIG_INVALID' } } });
  expect(approve).not.toHaveBeenCalled();
  await expect(create(2)).resolves.toMatchObject({ ok: true, routine: { grants } });
  expect(approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ draft: expect.objectContaining({ grants }) }));
});

it('requires the owner to approve a change to the content setting even without active action grants', async () => {
  const { commands, store, approve, agent } = createFixture();
  const grants = { allowContentChanges: false };
  const { id } = await store.create({ ...draft, job: reminder, prompt: '', target, grants });
  approve.mockResolvedValue(false);
  expect(await commands.update({ actor, id, patch: { grants: null } }, { agent })).toMatchObject({ reason: 'ROUTINE_APPROVAL_REQUIRED' });
  expect((await store.get({ id }))?.grants).toEqual(grants);
  expect(await commands.update({ actor, id, patch: { grants: null } })).toMatchObject({ ok: true, routine: { grants: null } });
  expect(approve).toHaveBeenCalledOnce();
});
