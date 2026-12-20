import { expect, it, vi } from 'vitest';
import { createRoutineCommands } from '../commands.js';
import { RoutineHandlerRegistry, type RoutineJobHandler } from '../handlers.js';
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
  const registry = new RoutineHandlerRegistry([
    { kind: 'reminder', creationApproval: 'none', inputSchema: { type: 'object' }, start },
    { kind: 'agent-run', creationApproval: 'when-agent-created', inputSchema: { type: 'object' }, start },
  ]);
  const service = {
    jobHandler: registry.get.bind(registry), validateJob: registry.validate.bind(registry),
    rescheduleOne: vi.fn(), unschedule: vi.fn(), runNow: vi.fn(),
  };
  const refusal = { reason: 'denied', message: 'Access denied' };
  const commands = createRoutineCommands({
    store, service, access: async () => true, availability: () => 'ready', target, onCommandCommitted: vi.fn(),
    refusals: {
      forbidden: refusal, starting: refusal, 'desktop-only': refusal,
      'assistant-off': refusal, 'other-window': refusal, error: refusal, missing: refusal,
    },
  });
  const approve = vi.fn(async () => true);
  return { commands, store, service, approve, agent: { approve } };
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

it('re-arms approval on a reminder when turning on auto-pay, changing periods or changing timezones', async () => {
  const { commands, store, approve, agent } = createFixture();
  const { id } = await store.create({ ...draft, job: reminder, prompt: '', target });
  expect(await commands.update({ actor, id, patch: { spend: autoPay } }, { agent })).toMatchObject({ ok: true });
  expect(await commands.update({ actor, id, patch: { spend: { ...autoPay, per: 'week' } } }, { agent })).toMatchObject({ ok: true });
  expect(await commands.update({ actor, id, patch: { schedule: { ...schedule, timezone: 'Europe/London' } } }, { agent })).toMatchObject({ ok: true });
  expect(approve).toHaveBeenCalledTimes(3);
});
