import { expect, it, vi } from 'vitest';
import { agentMayStart, createAgentTurns, inAgentScope, withAgentTurn } from '../agent-turns.js';
import { withCatalogPlace } from '../catalog-place.js';
import { withModelProbeTimeout } from '../probe-clock.js';
import { createProbeScheduler } from '../probe-scheduler.js';

it('runs every stage of the preferred agent before any other queued check', async () => {
  const schedule = createProbeScheduler({});
  const started: string[] = [];
  const detect = async (agentId: string) => {
    for (const stage of ['version', 'help', 'auth'] as const) {
      await schedule({ work: async () => { started.push(`${agentId}:${stage}`); } }, { priority: stage === 'version' ? 'version' : 'metadata' });
    }
  };
  await Promise.all([
    inAgentScope({ agentId: 'a', work: () => detect('a') }),
    inAgentScope({ agentId: 'b', work: () => detect('b') }),
    withAgentTurn({ agentId: 'c', work: () => detect('c') }, { rank: 'preferred' }),
  ]);
  expect(started).toEqual([
    // 'a' was already running; after 'c' ends, the agent that had the slot last keeps it.
    'a:version', 'c:version', 'c:help', 'c:auth', 'b:version', 'b:help', 'b:auth', 'a:help', 'a:auth',
  ]);
});

function gate() {
  let open!: () => void;
  const closed = new Promise<void>(resolve => { open = resolve; });
  return { open, closed };
}

/** Lets every queued microtask run. */
const settle = () => new Promise<void>(resolve => { setImmediate(resolve); });

it('promotes an agent that already waits in both queues when its turn starts', async () => {
  const schedule = createProbeScheduler({});
  const host = {};
  const started: string[] = [];
  const holder = gate();
  const process = (agentId: string, held?: Promise<void>) => inAgentScope({ agentId, work: () =>
    schedule({ work: async () => { started.push(`process:${agentId}`); await held; } }) });
  const catalog = (agentId: string, held?: Promise<void>) => inAgentScope({ agentId, work: () =>
    withCatalogPlace({ key: host, work: async () => { started.push(`catalog:${agentId}`); await held; } }) });
  const others = [process('x', holder.closed), catalog('x', holder.closed), process('z'), catalog('z')];
  const waiting = [process('y'), catalog('y')];
  await settle();
  const turn = withAgentTurn({ agentId: 'y', work: () => Promise.all(waiting) });
  await settle();
  // 'x' still has both queues, yet 'y' got past the catalog place; 'z' did not.
  expect([...started].sort()).toEqual(['catalog:x', 'catalog:y', 'process:x']);
  holder.open();
  await Promise.all([turn, ...others]);
  // 'y' was queued behind 'z' for the process slot and runs before it.
  expect(started[3]).toBe('process:y');
});

it('keeps each instance\'s turns to itself', async () => {
  const own = createAgentTurns({});
  const holder = gate();
  const turn = own.withAgentTurn({ agentId: 'y', work: () => holder.closed });
  expect(own.agentMayStart({ agentId: 'other' })).toBe(false);
  expect(agentMayStart({ agentId: 'other' })).toBe(true);
  holder.open();
  await turn;
});

it('leaves no turn behind after overlapping turns, an abort or a thrown job', async () => {
  const turns = createAgentTurns({});
  const first = gate();
  const second = gate();
  const caller = new AbortController();
  const othersWait = () => !turns.agentMayStart({ agentId: 'other' });
  const early = turns.withAgentTurn({ agentId: 'y', work: () => first.closed });
  const late = turns.withAgentTurn({ agentId: 'y', work: () => second.closed }, { signal: caller.signal });
  first.open();
  await early;
  expect(othersWait()).toBe(true);
  caller.abort();
  expect(othersWait()).toBe(false);
  const next = turns.withAgentTurn({ agentId: 'y', work: () => second.closed });
  second.open();
  await late;
  // Ending the aborted call must not release the turn a second time.
  await next;
  await expect(turns.withAgentTurn({ agentId: 'y', work: async () => { throw new Error('boom'); } })).rejects.toThrow('boom');
  expect(othersWait()).toBe(false);
});

it('does not count time spent waiting for the process slot against a probe timeout', async () => {
  vi.useFakeTimers();
  try {
    const schedule = createProbeScheduler({});
    const holder = gate();
    const running = schedule({ work: () => holder.closed });
    const queued = withModelProbeTimeout({ work: () => schedule({ work: async () => 'listed' }), timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(500);
    holder.open();
    await expect(queued).resolves.toBe('listed');
    await running;
    // Once running, the limit applies again.
    const hung = withModelProbeTimeout({ work: () => schedule({ work: () => new Promise<void>(() => {}) }), timeoutMs: 100 });
    const refused = expect(hung).rejects.toThrow('Probe timed out');
    await vi.advanceTimersByTimeAsync(100);
    await refused;
  } finally {
    vi.useRealTimers();
  }
});

it('rejects a cancelled caller at once while it waits in either queue', async () => {
  const schedule = createProbeScheduler({});
  const host = {};
  const holder = gate();
  const running = [schedule({ work: () => holder.closed }), withCatalogPlace({ key: host, work: () => holder.closed })];
  const caller = new AbortController();
  const work = vi.fn(async () => {});
  const refused = [
    expect(schedule({ work }, { signal: caller.signal })).rejects.toThrow('Probe cancelled'),
    expect(withCatalogPlace({ key: host, work }, { signal: caller.signal })).rejects.toThrow('Probe cancelled'),
  ];
  caller.abort();
  await Promise.all(refused);
  holder.open();
  await Promise.all(running);
  expect(work).not.toHaveBeenCalled();
});
