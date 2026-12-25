import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createAgentExecutor } from '../../agent-executor/index.js';
import { fixtureLaunchModel } from '../../agent-executor/__tests__/model-discovery-fixture.js';
import { createFakeChild, launchAt, type SpawnPort } from '../../agent-executor/__tests__/r8a-rig.js';
import { agentRuntimeFixture, runtimeFixture } from '../../agent-executor/__tests__/runtime-fixture.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createTimeoutScheduler } from '../../scheduler.js';
import type { SchedulerPort } from '../../scheduler.js';
import { RoutineService } from '../scheduler.js';
import { RoutineActiveError } from '../routine-errors.js';
import type { Routine, RoutineDurablePersistence, RoutineRun, RoutineRunHandlerStart, RoutineRunHandler, RoutineAgentPauseGate } from '../types.js';

const hour = 3_600_000;
const boot = Date.UTC(2026, 10, 24, 12);
function fixture({ agentPauseGate, timers }: { agentPauseGate?: RoutineAgentPauseGate; timers?: SchedulerPort } = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(boot);
  const routine: Routine = { id: 'r', name: 'Brief', prompt: 'Brief', schedule: { kind: 'hourly', minute: 0 },
    target: { mode: 'create_each_run' }, skillId: null, agentId: null, context: {}, enabled: true,
    nextRunAt: boot + hour, lastRun: null, createdAt: 1, updatedAt: 1, revision: 1, creatorId: 'owner', model: null };
  const runs: RoutineRun[] = [];
  let holder = '';
  let expiry = 0;
  const persistence: RoutineDurablePersistence = {
    list: () => [routine],
    insertRun: ({ run }, options = {}) => {
      if (holder !== options.holderId || expiry <= Date.now()) return false;
      if (runs.some((r) => r.routineId === run.routineId && r.status === 'running')) return false;
      runs.push({ ...run }); return true;
    },
    updateRun: ({ id, patch }) => { const row = runs.find((r) => r.id === id); if (row) Object.assign(row, patch); },
    getLatestRun: () => runs.at(-1) ?? null,
    claimDueSlot: vi.fn<RoutineDurablePersistence['claimDueSlot']>(({ expectedNextRunAt, nextRunAt, run, holderId, now }) => {
      if (holder !== holderId || expiry <= now) return { claimed: false, reason: 'lease-lost' };
      if (!routine.enabled) return { claimed: false, reason: 'disabled' };
      if (routine.nextRunAt !== expectedNextRunAt) return { claimed: false, reason: 'slot-moved' };
      routine.nextRunAt = nextRunAt;
      if (runs.some((r) => r.status === 'running')) return { claimed: false, reason: 'active-run' };
      runs.push({ ...run }); return { claimed: true };
    }),
    setNextRunAt: ({ expected, nextRunAt, holderId, now }) => {
      if (holder !== holderId || expiry <= now || routine.nextRunAt !== expected) return false;
      routine.nextRunAt = nextRunAt; return true;
    },
    recordSkipped: vi.fn<RoutineDurablePersistence['recordSkipped']>(({ expected, nextRunAt, run, holderId, now }) => {
      if (holder !== holderId || expiry <= now || !routine.enabled || routine.nextRunAt !== expected) return false;
      routine.nextRunAt = nextRunAt;
      if (nextRunAt === null) routine.enabled = false;
      runs.push({ ...run }); return true;
    }),
    listInFlight: ({ excludeHolderId } = {}) => runs.filter((r) => r.status === 'running' && r.holderId !== excludeHolderId),
    markInterrupted: vi.fn<RoutineDurablePersistence['markInterrupted']>(({ runIds }) => { for (const r of runs) if (runIds.includes(r.id)) r.status = 'interrupted'; }),
    acquireLease: vi.fn<RoutineDurablePersistence['acquireLease']>(({ holderId, now, ttlMs }) => {
      if (holder && holder !== holderId && expiry > now) return false;
      holder = holderId; expiry = now + ttlMs; return true;
    }),
    releaseLease: vi.fn<RoutineDurablePersistence['releaseLease']>(({ holderId }) => { if (holder === holderId) { holder = ''; expiry = 0; } }),
  };
  let id = 0;
  const log = vi.fn();
  const report = vi.fn<ErrorReporter['record']>(() => ({ errorId: 'ERR-AAAA-BBBB-CCCC-0001' }));
  const onInterrupted = vi.fn(async () => {});
  const service = new RoutineService({ persistence, ...(agentPauseGate ? { agentPauseGate } : {}) }, { holderId: 'a', now: Date.now, newId: () => String(++id), log, onInterrupted, reporter: { record: report }, ...(timers ? { timers } : {}) });
  const prepare = vi.fn();
  const start = vi.fn();
  const discardUnstarted = vi.fn();
  const handle: RoutineRunHandlerStart = { projectId: '', conversationId: 'c', agentRunId: '',
    assistantMessageId: 'm', completion: new Promise(() => {}), prepare, start, discardUnstarted };
  const handler = vi.fn(async (_input: Parameters<RoutineRunHandler>[0]) => handle);
  service.setRunHandler({ handler });
  return { routine, runs, persistence, service, handler, handle, prepare, start, discardUnstarted, log, onInterrupted, report };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

type AcpSessionRequest = { params: { mcpServers: { name: string; command: string; env: { name: string; value: string }[] }[] } };

/** Answers `agy acp`'s first message, so the host goes on to send `session/new`, which is kept. */
function acpSessionRequests(child: ReturnType<typeof createFakeChild>) {
  const { stdin, stdout } = Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const requests: AcpSessionRequest[] = [];
  stdin.on('data', (chunk: Buffer) => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const message = JSON.parse(line) as { id: number; method: string } & AcpSessionRequest;
      if (message.method === 'initialize') stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} })}\n`);
      if (message.method === 'session/new') requests.push(message);
    }
  });
  return requests;
}

function scheduledAgy() {
  const daemonUrl = 'http://127.0.0.1:4317';
  const child = createFakeChild(8401);
  const sessionRequests = acpSessionRequests(child);
  const spawn = vi.fn<SpawnPort>((_command, _args, _options) => {
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { slowRunThresholdMs: null });
  const credential = vi.fn(({ runId }: { runId: string }) => `scheduled:${runId}`);
  const executor = createAgentExecutor({ lifecycle, hostEnv: { PATH: '/bin' }, runtime: runtimeFixture({ spawn }),
    agentRuntime: agentRuntimeFixture({ resolveAgentLaunch: launchAt('/fake/bin'), applyAgentLaunchEnv: ({ env }) => env,
      ensureAgentCapabilities: async () => {}, resolveModelForLaunch: fixtureLaunchModel,
      prepareAgentLogFile: async () => null }, { env: {} }),
  }, { mcpJsonInjection: { command: 'jini-mcp', daemonUrl, credential } });
  return { child, spawn, lifecycle, credential, executor, daemonUrl, sessionRequests };
}

it('passes the live run id, daemon URL and bearer to the scheduled agy session, not to its process', async () => {
  const f = fixture();
  const agy = scheduledAgy();
  f.routine.agentId = 'antigravity';
  f.routine.nextRunAt = boot;
  const { run } = await agy.lifecycle.start({ contextRef: 'routine-conversation' }, { agentId: f.routine.agentId });
  // The scheduler supplies the admitted start; the host's start handle runs the shared executor.
  f.handler.mockImplementation(async ({ routine }) => ({
    ...f.handle, agentRunId: run.id,
    start: () => agy.executor.run({ runId: run.id, agentId: routine.agentId!, prompt: routine.prompt, cwd: '/work' },
      { nativeCapabilities: { userMcp: true } }),
  }));
  f.service.start({});
  try {
    await f.service.whenReady();
    expect(f.handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ trigger: 'scheduled' }));
    expect(f.runs[0]?.agentRunId).toBe(run.id);
    expect(agy.credential).toHaveBeenCalledExactlyOnceWith({ runId: run.id });
    expect(agy.spawn).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(agy.sessionRequests).toHaveLength(1));
    const servers = agy.sessionRequests[0]!.params.mcpServers;
    expect(servers).toEqual([expect.objectContaining({ name: 'jini', command: 'jini-mcp' })]);
    expect(Object.fromEntries(servers[0]!.env.map(({ name, value }) => [name, value]))).toMatchObject({
      JINI_RUN_ID: run.id, JINI_DAEMON_URL: agy.daemonUrl, JINI_DAEMON_TOKEN: `scheduled:${run.id}`,
    });
    expect(agy.spawn.mock.calls[0]?.[2]?.env).toEqual({ PATH: '/bin' });
  } finally {
    f.service.stop({});
    if (agy.spawn.mock.calls.length > 0) {
      agy.child.emit('close', 0, null);
      await agy.lifecycle.waitForTerminal({ runId: run.id });
    }
  }
});

describe('durable routine slots', () => {
  it('rejects a second manual run as active and discards the losing start handle', async () => {
    const f = fixture();
    f.service.start({});
    try {
      await f.service.whenReady();
      await f.service.runNow({ routineId: 'r' });
      const second = f.service.runNow({ routineId: 'r' });
      await expect(second).rejects.toBeInstanceOf(RoutineActiveError);
      await expect(second).rejects.toMatchObject({
        name: 'RoutineActiveError', message: 'Routine already has an active run',
      });
      expect(f.runs.map(({ id, status, trigger }) => ({ id, status, trigger }))).toEqual([
        { id: 'routine-run-1', status: 'running', trigger: 'manual' },
      ]);
      expect(f.start.mock.calls).toEqual([[]]);
      expect(f.discardUnstarted.mock.calls).toEqual([[]]);
    } finally {
      f.service.stop({});
    }
  });

  it('restart after three missed slots fires once with catchUp and schedules the next future slot', async () => {
    const f = fixture(); f.routine.nextRunAt = boot - 3 * hour;
    f.service.start({}); await f.service.whenReady({}, {}); await vi.advanceTimersByTimeAsync(0);
    expect(f.handler).toHaveBeenCalledTimes(1);
    expect(f.handler.mock.calls[0]?.[0]).toMatchObject({ catchUp: true, slotAt: boot - 3 * hour });
    expect(f.routine.nextRunAt).toBe(boot + hour);
    f.service.stop({});
  });
  it("an agent-created routine set to skip records the skip instead of holding a late run for the gate", async () => {
    const allowed = vi.fn(async () => false);
    const f = fixture({ agentPauseGate: { agentWorkAllowed: allowed } });
    Object.assign(f.routine, { createdByKind: 'agent', missedRun: 'skip', nextRunAt: boot - 3 * hour, agentId: 'claude', model: 'opus' });
    f.service.start({}); await f.service.whenReady({}, {}); await vi.advanceTimersByTimeAsync(0);
    expect(f.handler).not.toHaveBeenCalled();
    expect(allowed).not.toHaveBeenCalled();
    expect(f.runs).toEqual([expect.objectContaining({ status: 'skipped', missedCount: 4, slotAt: boot - 3 * hour, lastSlotAt: boot,
      holderId: 'a', projectId: '', conversationId: '', agentRunId: '', agentId: 'claude', model: 'opus' })]);
    expect(f.routine.nextRunAt).toBe(boot + hour);
    expect(f.service.nextRunAt({ routineId: 'r' })?.getTime()).toBe(boot + hour);
    f.service.stop({});
  });
  it('a skip that loses its write arms the slot the store now holds', async () => {
    const f = fixture(); Object.assign(f.routine, { missedRun: 'skip', nextRunAt: boot - 3 * hour });
    const winner = boot + 30 * 60_000;
    vi.mocked(f.persistence.recordSkipped).mockImplementationOnce(() => { f.routine.nextRunAt = winner; return false; });
    f.service.start({}); await f.service.whenReady({}, {}); await vi.advanceTimersByTimeAsync(0);
    expect(f.runs).toEqual([]);
    expect(f.service.nextRunAt({ routineId: 'r' })?.getTime()).toBe(winner);
    f.service.stop({});
  });
  it('20 ms late timer is not catch-up', async () => {
    const f = fixture(); f.routine.nextRunAt = boot - 20;
    f.service.start({}); await f.service.whenReady({}, {});
    expect(f.handler.mock.calls[0]?.[0]).toMatchObject({ catchUp: false, slotAt: boot - 20 });
    f.service.stop({});
  });
  it("paused routine's old timer does nothing", async () => {
    const f = fixture(); f.routine.nextRunAt = boot + 1000;
    f.service.start({}); await f.service.whenReady({}, {});
    let release!: () => void;
    f.handler.mockImplementation(async () => { await new Promise<void>((r) => { release = r; }); return f.handle; });
    await vi.advanceTimersByTimeAsync(1000);
    f.routine.enabled = false; f.service.rescheduleOne({ routineId: 'r' }); release();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.persistence.claimDueSlot).not.toHaveBeenCalled(); expect(f.prepare).not.toHaveBeenCalled();
    f.service.stop({});
  });
  it('claim loser creates no conversation', async () => {
    const f = fixture(); f.routine.nextRunAt = boot;
    vi.mocked(f.persistence.claimDueSlot).mockImplementation(() => { f.routine.nextRunAt = boot + hour; return { claimed: false, reason: 'slot-moved' }; });
    f.service.start({}); await f.service.whenReady({}, {});
    expect(f.prepare).not.toHaveBeenCalled(); expect(f.start).not.toHaveBeenCalled();
    expect(f.discardUnstarted).toHaveBeenCalledTimes(1); f.service.stop({});
  });
  it('pending run across the next slot consumes it without a second run', async () => {
    const f = fixture(); f.routine.nextRunAt = boot;
    f.service.start({}); await f.service.whenReady({}, {});
    await vi.advanceTimersByTimeAsync(hour);
    expect(f.runs).toHaveLength(1); expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.routine.nextRunAt).toBe(boot + 2 * hour); f.service.stop({});
  });
  it('crash after claim records Interrupted and keeps the next slot', async () => {
    const f = fixture(); f.routine.nextRunAt = boot;
    f.service.start({}); await f.service.whenReady({}, {}); f.service.stop({});
    const next = f.routine.nextRunAt;
    const second = new RoutineService({ persistence: f.persistence }, { holderId: 'b', onInterrupted: f.onInterrupted });
    second.start({}); await second.whenReady({}, {});
    expect(f.runs[0]?.status).toBe('interrupted'); expect(f.routine.nextRunAt).toBe(next);
    expect(f.onInterrupted).toHaveBeenCalledWith({ runs: expect.arrayContaining([expect.objectContaining({ id: f.runs[0]?.id })]) }, {});
    second.stop({});
  });
  it('lease lost while handler awaits: claim returns lease-lost, prepare never called', async () => {
    const f = fixture(); f.routine.nextRunAt = boot + 1000;
    f.service.start({}); await f.service.whenReady({}, {});
    let release!: () => void;
    f.handler.mockImplementation(async () => { await new Promise<void>((r) => { release = r; }); return f.handle; });
    await vi.advanceTimersByTimeAsync(1000);
    f.persistence.releaseLease({ holderId: 'a' }, {});
    f.persistence.acquireLease({ holderId: 'b', now: Date.now(), ttlMs: 90_000 }, {});
    release(); await vi.advanceTimersByTimeAsync(0);
    expect(vi.mocked(f.persistence.claimDueSlot).mock.results[0]?.value).toEqual({ claimed: false, reason: 'lease-lost' });
    expect(f.prepare).not.toHaveBeenCalled(); expect(f.discardUnstarted).toHaveBeenCalledTimes(1); f.service.stop({});
  });
  it('heartbeat renew false stops claims and logs ROUTINES_LEASE_LOST', async () => {
    const f = fixture(); f.service.start({}); await f.service.whenReady({}, {});
    vi.mocked(f.persistence.acquireLease).mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.service.leaseState({}, {})).toBe('passive');
    expect(f.log).toHaveBeenCalledWith('ROUTINES_LEASE_LOST', expect.anything());
    await vi.advanceTimersByTimeAsync(hour); expect(f.persistence.claimDueSlot).not.toHaveBeenCalled(); f.service.stop({});
  });
  it('wake reconcile fires once; a second wake does not', async () => {
    const f = fixture(); f.service.start({}); await f.service.whenReady({}, {});
    vi.setSystemTime(boot + 3 * hour);
    await f.service.reconcile({ reason: 'wake' }, {}); await f.service.reconcile({ reason: 'wake' }, {});
    expect(f.runs).toHaveLength(1); expect(f.runs[0]).toMatchObject({ catchUp: true, slotAt: boot + hour }); f.service.stop({});
  });
  it('lost claim reloads and does not run', async () => {
    const f = fixture(); f.routine.nextRunAt = boot;
    vi.mocked(f.persistence.claimDueSlot).mockImplementation(() => { f.routine.nextRunAt = boot + 2 * hour; return { claimed: false, reason: 'slot-moved' }; });
    // Previously: whenReady covers the lease and boot interruption only; the first slot decision
    // settles a tick later. Readiness now includes the slot decision and its rearm.
    f.service.start({}); await f.service.whenReady({}, {});
    expect(f.start).not.toHaveBeenCalled(); expect(f.service.nextRunAt({ routineId: 'r' })?.getTime()).toBe(boot + 2 * hour); f.service.stop({});
  });
  it('clock set back one hour re-arms and does not refire the same slot', async () => {
    const f = fixture(); f.routine.nextRunAt = boot + 1000;
    f.service.start({}); await f.service.whenReady({}, {});
    vi.setSystemTime(boot - hour); await vi.advanceTimersByTimeAsync(1000);
    expect(f.handler).not.toHaveBeenCalled(); expect(f.routine.nextRunAt).toBe(boot + 1000); f.service.stop({});
  });
  it('late timer and wake reconcile race produce one run', async () => {
    const f = fixture(); f.routine.nextRunAt = boot + 1000;
    f.service.start({}); await f.service.whenReady({}, {});
    vi.setSystemTime(boot + 2 * hour);
    await Promise.all([f.service.reconcile({ reason: 'wake' }, {}), vi.advanceTimersByTimeAsync(1000)]);
    expect(f.runs).toHaveLength(1); expect(f.start).toHaveBeenCalledTimes(1); f.service.stop({});
  });
  it('re-enabling the assistant skips overdue slots without running', async () => {
    const f = fixture(); f.routine.nextRunAt = boot - 3 * hour;
    f.service.start({}, { reason: 'enable' }); await f.service.whenReady({}, {});
    expect(f.handler).not.toHaveBeenCalled(); expect(f.routine.nextRunAt).toBe(boot + hour); f.service.stop({});
  });
  it('passive start arms no timers and retries after leaseTtlMs', async () => {
    const f = fixture(); f.persistence.acquireLease({ holderId: 'b', now: boot, ttlMs: 90_000 }, {});
    f.service.start({}, { reason: 'enable' });
    expect(f.service.leaseState({}, {})).toBe('passive'); expect(f.service.nextRunAt({ routineId: 'r' })).toBeNull();
    await vi.advanceTimersByTimeAsync(89_999); expect(f.persistence.acquireLease).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); await f.service.whenReady({}, {});
    expect(f.service.leaseState({}, {})).toBe('owner'); f.service.stop({});
  });
  it("passive process never marks the owner's in-flight runs interrupted", async () => {
    const f = fixture(); f.persistence.acquireLease({ holderId: 'b', now: boot, ttlMs: 90_000 }, {});
    f.service.start({}); await vi.advanceTimersByTimeAsync(0);
    expect(f.persistence.markInterrupted).not.toHaveBeenCalled(); expect(f.onInterrupted).not.toHaveBeenCalled(); f.service.stop({});
  });
  it('quiesce retains the lease through the drain', async () => {
    const f = fixture(); f.routine.nextRunAt = boot; f.service.start({}); await f.service.whenReady({}, {});
    f.service.quiesce({}, {}); const draining = f.service.drainActive({}, { timeoutMs: 2000 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await draining).toEqual({ drained: false, pendingRunIds: [f.runs[0]!.id] });
    expect(f.persistence.releaseLease).not.toHaveBeenCalled(); expect(f.service.leaseState({}, {})).toBe('owner'); f.service.stop({});
  });
  it('rejected interruption hook logs and still arms', async () => {
    const f = fixture(); const error = new Error('private hook failure');
    f.onInterrupted.mockRejectedValue(error);
    f.service.start({}); await f.service.whenReady({}, {});
    expect(f.log).toHaveBeenCalledWith('ROUTINES_INTERRUPT_HOOK_FAILED', expect.anything());
    expect(f.report).toHaveBeenCalledExactlyOnceWith({ error, step: 'Notify interrupted routine runs', operation: 'routine.schedule' });
    expect(f.service.nextRunAt({ routineId: 'r' })?.getTime()).toBe(boot + hour); f.service.stop({});
  });
});

it('refuses a manual run before owning the lease and permits it after acquiring the lease', async () => {
  const f = fixture();
  try {
    await expect(f.service.runNow({ routineId: 'r' })).rejects.toMatchObject({ apiError: {
      code: 'SERVICE_UNAVAILABLE', message: 'Routine lease lost', details: { reason: 'ROUTINES_UNAVAILABLE' },
    } });
    expect(f.handler).not.toHaveBeenCalled();
    f.service.start({});
    await f.service.whenReady();
    expect(await f.service.runNow({ routineId: 'r' })).toMatchObject({ conversationId: 'c' });
    expect(f.runs).toMatchObject([{ routineId: 'r', trigger: 'manual', status: 'running' }]);
  } finally { f.service.stop({}); }
});

it('stop completes a waiting drain without leaving it blocked until the timeout', async () => {
  const f = fixture();
  f.service.start({});
  try {
    await f.service.whenReady();
    await f.service.runNow({ routineId: 'r' });
    const pendingRunIds = f.runs.map(({ id }) => id);
    expect(pendingRunIds).toEqual(['routine-run-1']);
    const drained = vi.fn();
    const drain = f.service.drainActive({}, { timeoutMs: 2000 });
    void drain.then(drained);
    await vi.advanceTimersByTimeAsync(50);
    expect(drained).not.toHaveBeenCalled();
    f.service.stop({});
    await Promise.resolve();
    expect(drained.mock.calls).toEqual([[{ drained: false, pendingRunIds }]]);
    expect(f.service.leaseState()).toBe('stopped');
  } finally { f.service.stop({}); }
});

it('leaves an exhausted slot unclaimed and rearms from storage after the retry backoff', async () => {
  const f = fixture();
  f.routine.nextRunAt = boot;
  const claim = vi.mocked(f.persistence.claimDueSlot);
  const error = new Error('temporary write failure');
  for (let attempt = 0; attempt < 6; attempt += 1) {
    claim.mockImplementationOnce(() => { throw error; });
  }
  f.service.start({});
  try {
    await f.service.whenReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(claim).toHaveBeenCalledTimes(1);
    for (const [index, delay] of [1000, 2000, 4000, 8000, 16000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(claim).toHaveBeenCalledTimes(index + 1);
      expect(f.report).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(claim).toHaveBeenCalledTimes(index + 2);
    }
    expect(f.log.mock.calls).toEqual([['ROUTINE_SLOT_PERSIST_FAILED', 'Error']]);
    expect(f.report).toHaveBeenCalledExactlyOnceWith({ error, step: 'Persist scheduled routine slot', operation: 'routine.schedule' });
    expect(f.runs).toEqual([]);
    expect(f.routine.nextRunAt).toBe(boot);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(claim).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(1001);
    expect(claim).toHaveBeenCalledTimes(7);
    expect(f.runs).toMatchObject([{ routineId: 'r', trigger: 'scheduled', slotAt: boot }]);
    expect(f.start).toHaveBeenCalledOnce();
  } finally { f.service.stop({}); }
});

it('restarts slot reconciliation after quiescing without claiming the still-owned lease again', async () => {
  const f = fixture();
  f.service.start({});
  try {
    await f.service.whenReady();
    expect(f.service.nextRunAt({ routineId: 'r' })?.getTime()).toBe(boot + hour);
    f.service.quiesce();
    expect(f.service.nextRunAt({ routineId: 'r' })).toBeNull();
    expect(f.service.leaseState()).toBe('owner');
    f.service.start({}, { reason: 'enable' });
    expect(f.service.nextRunAt({ routineId: 'r' })?.getTime()).toBe(boot + hour);
    expect(f.persistence.acquireLease).toHaveBeenCalledExactlyOnceWith({ holderId: 'a', now: boot, ttlMs: 90_000 }, {});
  } finally { f.service.stop({}); }
});

it('fences an expired owner on wake if another holder has already acquired its lease', async () => {
  const f = fixture();
  f.routine.nextRunAt = boot + 10_000;
  f.service.start({});
  try {
    await f.service.whenReady();
    vi.setSystemTime(boot + 90_001);
    expect(f.persistence.acquireLease({ holderId: 'peer', now: Date.now(), ttlMs: 90_000 }, {})).toBe(true);
    await f.service.reconcile({ reason: 'wake' });
    expect(f.service.leaseState()).toBe('passive');
    expect(f.service.nextRunAt({ routineId: 'r' })).toBeNull();
    expect(f.log.mock.calls).toEqual([['ROUTINES_LEASE_LOST', { holderId: 'a' }]]);
    expect(f.routine.nextRunAt).toBe(boot + 10_000);
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.runs).toEqual([]);
  } finally { f.service.stop({}); }
});

it('uses the persisted winner’s slot when seeding loses a compare-and-set race', async () => {
  const f = fixture();
  f.routine.nextRunAt = null;
  const winner = boot + 2 * hour;
  const setNextRunAt = vi.spyOn(f.persistence, 'setNextRunAt').mockImplementationOnce(() => {
    f.routine.nextRunAt = winner;
    return false;
  });
  f.service.start({});
  try {
    await f.service.whenReady();
    expect(setNextRunAt.mock.calls).toEqual([[{
      routineId: 'r', expected: null, nextRunAt: boot + hour, holderId: 'a', now: boot,
    }, {}]]);
    expect(f.service.nextRunAt({ routineId: 'r' })?.getTime()).toBe(winner);
    expect(f.handler).not.toHaveBeenCalled();
  } finally { f.service.stop({}); }
});

it('reports an ordinary run-handler failure without treating it as a persistence retry', async () => {
  const f = fixture();
  f.routine.nextRunAt = boot;
  const error = new TypeError('preparation failed');
  f.handler.mockRejectedValueOnce(error);
  f.service.start({});
  try {
    await f.service.whenReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.log.mock.calls).toEqual([['ROUTINE_RUN_FAILED', 'TypeError']]);
    expect(f.report).toHaveBeenCalledExactlyOnceWith({ error, step: 'Run scheduled routine', operation: 'routine.schedule' });
    expect(f.persistence.claimDueSlot).not.toHaveBeenCalled();
    expect(f.runs).toEqual([]);
    // A subsequent edit, rather than a persistence retry, may replace this slot.
    f.routine.nextRunAt = boot + hour;
    f.service.rescheduleOne({ routineId: 'r' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.handler).toHaveBeenCalledOnce();
    expect(f.service.nextRunAt({ routineId: 'r' })?.getTime()).toBe(boot + hour);
  } finally { f.service.stop({}); }
});

it('keeps a held durable slot across restart and releases it once after approval', async () => {
  let allowed = false;
  const gate = { agentWorkAllowed: async () => allowed };
  const f = fixture({ agentPauseGate: gate });
  f.routine.createdByKind = 'agent';
  f.routine.nextRunAt = boot;
  f.service.start({});
  await f.service.whenReady({});
  await vi.advanceTimersByTimeAsync(0);
  expect(f.runs).toEqual([]);
  expect(f.routine.nextRunAt).toBe(boot);
  expect(f.handler).not.toHaveBeenCalled();
  f.service.stop({});
  const restarted = new RoutineService({ persistence: f.persistence, agentPauseGate: gate }, {
    holderId: 'a', now: Date.now, log: f.log, maxArmMs: 1000,
  });
  restarted.setRunHandler({ handler: f.handler });
  restarted.start({}, { reason: 'enable' });
  try {
    await restarted.whenReady({});
    await vi.advanceTimersByTimeAsync(0);
    expect(f.routine.nextRunAt).toBe(boot);
    expect(f.handler).not.toHaveBeenCalled();
    allowed = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.handler).toHaveBeenCalledOnce();
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]?.slotAt).toBe(boot);
    expect(f.routine.nextRunAt).toBe(boot + hour);
  } finally { restarted.stop({}); }
});

it('rejects readiness and fences claims when startup cannot reconcile in-flight runs', async () => {
  const f = fixture();
  const failure = new Error('in-flight lookup unavailable');
  vi.spyOn(f.persistence, 'listInFlight').mockImplementationOnce(() => { throw failure; });
  f.service.start({});
  try {
    await expect(f.service.whenReady()).rejects.toBe(failure);
    expect(f.report).toHaveBeenCalledExactlyOnceWith({
      error: failure, step: 'Reconcile routine startup', operation: 'routine.schedule',
    });
    expect(f.persistence.claimDueSlot).not.toHaveBeenCalled();
    expect(f.service.nextRunAt({ routineId: 'r' })).toBeNull();
  } finally { f.service.stop({}); }
});

it('reports a wake lookup failure without firing the stale slot', async () => {
  const f = fixture();
  f.routine.nextRunAt = boot + 1000;
  const failure = new Error('routine lookup unavailable');
  f.service.start({});
  try {
    await f.service.whenReady();
    vi.spyOn(f.persistence, 'list').mockImplementationOnce(() => { throw failure; });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.report).toHaveBeenCalledExactlyOnceWith({
      error: failure, step: 'Wake scheduled routine', operation: 'routine.schedule',
    });
    expect(f.persistence.claimDueSlot).not.toHaveBeenCalled();
    expect(f.service.nextRunAt({ routineId: 'r' })).toBeNull();
  } finally { f.service.stop({}); }
});

it('fences the old wake after a throwing heartbeat until lease reacquisition', async () => {
  const f = fixture();
  f.routine.nextRunAt = boot + 31_000;
  const failure = new Error('lease write unavailable');
  f.service.start({});
  try {
    await f.service.whenReady();
    vi.mocked(f.persistence.acquireLease).mockImplementationOnce(() => { throw failure; });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(f.service.leaseState()).toBe('passive');
    expect(f.persistence.claimDueSlot).not.toHaveBeenCalled();
    expect(f.report).toHaveBeenCalledExactlyOnceWith({
      error: failure, step: 'Renew routine lease', operation: 'routine.schedule',
    });
    await vi.advanceTimersByTimeAsync(89_000);
    expect(f.service.leaseState()).toBe('owner');
    expect(f.persistence.claimDueSlot).toHaveBeenCalledTimes(1);
    expect(f.start).toHaveBeenCalledTimes(1);
  } finally { f.service.stop({}); }
});

it('keeps the passive acquisition cadence when a retry throws after readiness', async () => {
  const f = fixture();
  f.routine.nextRunAt = boot + 31_000;
  const acquire = vi.mocked(f.persistence.acquireLease);
  const failure = new Error('lease lookup unavailable');
  f.service.start({});
  try {
    await f.service.whenReady();
    acquire.mockReturnValueOnce(false).mockImplementationOnce(() => { throw failure; });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.service.leaseState()).toBe('passive');
    expect(f.persistence.claimDueSlot).not.toHaveBeenCalled();
    expect(f.report).toHaveBeenCalledExactlyOnceWith({ error: failure, step: 'Acquire routine lease', operation: 'routine.schedule' });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(f.service.leaseState()).toBe('owner');
    expect(f.persistence.claimDueSlot).toHaveBeenCalledTimes(1);
  } finally { f.service.stop({}); }
});

it('reports a startup reconcile failure when reacquisition cannot list in-flight runs after a post-readiness lease loss', async () => {
  const f = fixture();
  f.routine.nextRunAt = boot + 31_000;
  const failure = new Error('in-flight lookup unavailable');
  f.service.start({});
  try {
    await f.service.whenReady();
    vi.mocked(f.persistence.acquireLease).mockReturnValueOnce(false);
    vi.spyOn(f.persistence, 'listInFlight').mockImplementationOnce(() => { throw failure; });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.service.leaseState()).toBe('passive');
    expect(f.persistence.claimDueSlot).not.toHaveBeenCalled();
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.report).toHaveBeenCalledExactlyOnceWith({ error: failure, step: 'Reconcile routine startup', operation: 'routine.schedule' });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(f.service.leaseState()).toBe('owner');
    expect(f.persistence.claimDueSlot).toHaveBeenCalledTimes(1);
    expect(f.handler).toHaveBeenCalledTimes(1);
  } finally { f.service.stop({}); }
});

it('reports a lease-renewal rearm failure after a successful refresh and recovers the canceled slot', async () => {
  const failure = new Error('heartbeat timer unavailable');
  let heartbeatArms = 0;
  const base = createTimeoutScheduler({}, {});
  const timers: SchedulerPort = {
    schedule: ({ delayMs, callback }) => {
      if (delayMs === 30_000 && ++heartbeatArms === 2) throw failure;
      return base.schedule({ delayMs, callback });
    },
  };
  const f = fixture({ timers });
  f.routine.nextRunAt = boot + 31_000;
  f.service.start({});
  try {
    await f.service.whenReady();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.service.leaseState()).toBe('passive');
    expect(f.report).toHaveBeenCalledExactlyOnceWith({ error: failure, step: 'Schedule routine lease renewal', operation: 'routine.schedule' });
    expect(f.persistence.acquireLease).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.service.leaseState()).toBe('passive');
    expect(f.persistence.claimDueSlot).not.toHaveBeenCalled();
    expect(f.handler).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(89_000);
    expect(f.service.leaseState()).toBe('owner');
    expect(f.persistence.claimDueSlot).toHaveBeenCalledTimes(1);
    expect(f.handler).toHaveBeenCalledTimes(1);
    expect(f.report).toHaveBeenCalledTimes(1);
  } finally { f.service.stop({}); }
});

it('reports and rethrows a list failure from a direct reconcile while keeping the future slot intact', async () => {
  const f = fixture();
  f.routine.nextRunAt = boot + 10_000;
  const failure = new Error('routine list unavailable');
  f.service.start({});
  try {
    await f.service.whenReady();
    vi.spyOn(f.persistence, 'list').mockImplementationOnce(() => { throw failure; });
    await expect(f.service.reconcile({ reason: 'edit' })).rejects.toBe(failure);
    expect(f.report).toHaveBeenCalledExactlyOnceWith({ error: failure, step: 'Reconcile routine schedule', operation: 'routine.schedule' });
    expect(f.service.leaseState()).toBe('owner');
    expect(f.persistence.claimDueSlot).not.toHaveBeenCalled();
    expect(f.handler).not.toHaveBeenCalled();
    await expect(f.service.reconcile({ reason: 'edit' })).resolves.toBeUndefined();
    expect(f.report).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.persistence.claimDueSlot).toHaveBeenCalledTimes(1);
    expect(f.handler).toHaveBeenCalledTimes(1);
    expect(f.report).toHaveBeenCalledTimes(1);
  } finally { f.service.stop({}); }
});
