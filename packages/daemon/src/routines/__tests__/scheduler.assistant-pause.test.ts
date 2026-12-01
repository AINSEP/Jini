import { afterEach, expect, it, vi } from 'vitest';
import { createInMemoryRoutineStore } from '../routine-store.js';
import { RoutineService } from '../scheduler.js';
import { RoutinePausedError } from '../routine-errors.js';
import type { Routine, RoutinePersistence, RoutineRun, RoutineAgentPauseGate } from '../types.js';

const boot = Date.UTC(2026, 10, 24, 12);
const draft = { name: 'Brief', prompt: 'Brief', schedule: { kind: 'hourly', minute: 0 } as const,
  target: { mode: 'create_each_run' } as const };

async function fixture({ gate }: { gate?: RoutineAgentPauseGate }, _optional = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(boot);
  let id = 0;
  const store = createInMemoryRoutineStore({}, { now: () => boot, newId: () => String(++id) });
  const agent = await store.create(draft, { creatorId: 'agent-1', createdByKind: 'agent' });
  const person = await store.create(draft, { creatorId: 'person-1', createdByKind: 'person' });
  const routines: Routine[] = [agent, person];
  const runs: RoutineRun[] = [];
  const persistence: RoutinePersistence = {
    list: () => routines,
    insertRun: ({ run }) => { runs.push(run); },
    updateRun: ({ id, patch }) => { const run = runs.find(row => row.id === id); if (run) Object.assign(run, patch); },
    getLatestRun: ({ routineId }) => runs.filter(run => run.routineId === routineId).at(-1) ?? null,
  };
  const effects: string[] = [];
  const service = () => {
    const scheduler = new RoutineService({ persistence, ...(gate ? { agentPauseGate: gate } : {}) }, { now: Date.now });
    scheduler.setRunHandler({ handler: async ({ routine }) => {
      effects.push(routine.id);
      return { projectId: 'p', conversationId: 'c', agentRunId: 'a', completion: Promise.resolve({ status: 'succeeded' }) };
    } });
    return scheduler;
  };
  return { store, agent, person, runs, effects, service };
}

afterEach(() => { vi.useRealTimers(); });

it('persists immutable creator kind in the reference store', async () => {
  const f = await fixture({});
  const patch = { name: 'Renamed', createdByKind: 'person' as const };
  await f.store.update({ id: f.agent.id, patch });
  expect((await f.store.get({ id: f.agent.id }))?.createdByKind).toBe('agent');
  expect((await f.store.list()).map(row => row.createdByKind)).toEqual(['agent', 'person']);
});

it('holds agent work across restart until approval while person work continues', async () => {
  let allowed = false;
  let checks = 0;
  const f = await fixture({ gate: { agentWorkAllowed: async () => { checks++; return allowed; } } });
  let service = f.service();
  await expect(service.runNow({ routineId: f.agent.id })).rejects.toBeInstanceOf(RoutinePausedError);
  await (await service.runNow({ routineId: f.person.id })).completion;
  service.stop({});
  service = f.service();
  await expect(service.runNow({ routineId: f.agent.id })).rejects.toBeInstanceOf(RoutinePausedError);
  expect(f.effects).toEqual([f.person.id]);
  expect(f.runs.map(run => run.routineId)).toEqual([f.person.id]);
  allowed = true;
  await (await service.runNow({ routineId: f.agent.id })).completion;
  expect(f.effects).toEqual([f.person.id, f.agent.id]);
  expect(checks).toBe(3);
});

it('fails closed for agent work with no pause gate or a failing gate', async () => {
  const missing = await fixture({});
  await expect(missing.service().runNow({ routineId: missing.agent.id })).rejects.toThrow('Agent-created routine is paused');
  const broken = await fixture({ gate: { agentWorkAllowed: async () => { throw new Error('private token'); } } });
  await expect(broken.service().runNow({ routineId: broken.agent.id })).rejects.toThrow('Agent-created routine is paused');
  expect(missing.effects).toEqual([]);
  expect(broken.effects).toEqual([]);
  expect(broken.runs).toEqual([]);
});

it('a scheduled hold retries without invoking the handler or recording a run', async () => {
  let allowed = false;
  const f = await fixture({ gate: { agentWorkAllowed: async () => allowed } });
  const service = f.service();
  service.start({});
  try {
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(f.effects).toEqual([f.person.id]);
    allowed = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.effects).toEqual([f.person.id, f.agent.id]);
    expect(f.runs.map(run => run.routineId)).toEqual([f.person.id, f.agent.id]);
  } finally { service.stop({}); }
});
