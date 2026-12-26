import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createRoutineApprovalObserver } from '../approval-observer.js';
import { drainRoutineHost, openRoutineSidecar } from '../host-lifecycle.js';
import { createInMemoryRoutineStore } from '../routine-store.js';
import { installRoutineWakeReceiver } from '../wake-receiver.js';
import type { RoutineDurablePersistence } from '../types.js';

it('closes a failed sidecar migration before it can lend its handle', async () => {
  const handle = {};
  const close = vi.fn();
  const bind = vi.fn();
  const log = vi.fn(() => { throw new Error('logging failed'); });
  const error = new Error('migration failed');
  expect(await openRoutineSidecar({
    filePath: '/workspace/routines.db', open: () => handle, migrate: async () => { throw error; }, bind, close,
  }, { log })).toEqual({ ok: false });
  expect(bind).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledWith({ handle });
  expect(log).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith({ event: 'routine-sidecar-open-failed', error: 'Error' });
});

it('migrates before lending a sidecar and leaves closing to the caller', async () => {
  const store = createInMemoryRoutineStore({});
  const persistence = {} as RoutineDurablePersistence;
  const handle = {};
  let migrated = false;
  const close = vi.fn();
  const opened = await openRoutineSidecar({
    filePath: '/workspace/routines.db', open: () => handle,
    migrate: async ({ handle: borrowed }) => { expect(borrowed).toBe(handle); migrated = true; },
    bind: ({ handle: borrowed }) => {
      expect(borrowed).toBe(handle);
      expect(migrated).toBe(true);
      return { store, persistence };
    },
    close,
  });
  expect(opened).toMatchObject({ ok: true, store, persistence });
  expect(close).not.toHaveBeenCalled();
  if (opened.ok) opened.close();
  expect(close).toHaveBeenCalledOnce();
});

it('bounds draining, interrupts only owned runs and releases the lease', async () => {
  const calls: unknown[] = [];
  const service = {
    quiesce: vi.fn(() => { calls.push('quiesce'); }),
    drainActive: vi.fn(() => new Promise<never>(() => { calls.push('drain'); })),
    stop: vi.fn(() => { calls.push('stop'); }),
  };
  const persistence = {
    listInFlight: vi.fn(() => [{ id: 'mine', holderId: 'holder' }, { id: 'other', holderId: 'peer' }] as ReturnType<RoutineDurablePersistence['listInFlight']>),
    markInterrupted: vi.fn((input: unknown) => { calls.push(input); }),
  };
  await drainRoutineHost({ service, persistence, holderId: 'holder', now: () => 42 }, {
    timers: { schedule: ({ delayMs, callback }) => {
      expect(delayMs).toBe(2_000);
      queueMicrotask(callback);
      return () => {};
    } },
  });
  expect(calls).toEqual(['quiesce', 'drain', { runIds: ['mine'], holderId: 'holder', now: 42 }, 'stop']);
  expect(service.stop).toHaveBeenCalledWith({}, { releaseLease: true });
});

it('reconciles only matching wake messages and removes the handler on disposal', async () => {
  const channel = new EventEmitter();
  const error = new Error('wake failed');
  const reconcile = vi.fn(async () => { throw error; });
  const onError = vi.fn();
  const dispose = installRoutineWakeReceiver({ channel, reconcile, eligible: true, matches: ({ value }) => value === 'wake' }, { onError });
  channel.emit('message', 'noise');
  channel.emit('message', 'wake');
  await vi.waitFor(() => expect(onError).toHaveBeenCalledWith({ error }));
  dispose();
  channel.emit('message', 'wake');
  expect(reconcile.mock.calls).toEqual([[{ reason: 'wake' }, {}]]);
});

const run = { routineRunId: 'routine', agentRunId: 'attempt', principalId: 'owner', workspaceId: 'workspace', messageId: 'message' };
const input = { runId: run.agentRunId, principalId: run.principalId, workspaceId: run.workspaceId, messageId: run.messageId };
const open = (exchangeId: string) => ({ kind: 'open', exchangeId });
const answer = (exchangeId: string) => ({ kind: 'answered', exchangeId, confirmed: true });

it('projects only bound receipts and deduplicates without clearing a newer waiting exchange', async () => {
  const setApproval = vi.fn(async () => {});
  const observer = createRoutineApprovalObserver({ persistence: { setApproval }, now: () => 42, policy: { workspaceId: 'workspace' } });
  observer.track(run);
  expect(await observer.observe({ ...input, principalId: 'other', events: [open('foreign')] })).toEqual({ cursor: 1 });
  expect(setApproval).not.toHaveBeenCalled();
  expect(await observer.observe({ ...input, cursor: 3, events: [open('old'), open('old'), open('new'), answer('old'), answer('old')] })).toEqual({ cursor: 8 });
  await observer.untrack({ agentRunId: run.agentRunId });
  expect(setApproval.mock.calls).toEqual([
    [{ runId: 'routine', state: 'waiting' }, { ref: 'old', since: 42 }],
    [{ runId: 'routine', state: 'waiting' }, { ref: 'new', since: 42 }],
    [{ runId: 'routine', state: 'approved' }, { expectedRef: 'old' }],
    [{ runId: 'routine', state: 'expired' }, { expectedRef: 'new' }],
  ]);
});

it('continues projecting after a persistence failure and a failing reporter', async () => {
  const setApproval = vi.fn(async () => {});
  setApproval.mockRejectedValueOnce(new Error('offline'));
  const log = vi.fn(() => { throw new Error('reporter failed'); });
  const observer = createRoutineApprovalObserver({ persistence: { setApproval }, now: () => 42, policy: { workspaceId: 'workspace' } }, { log });
  observer.track(run);
  await observer.observe({ ...input, events: [open('retry'), open('retry'), answer('retry')] });
  expect(log).toHaveBeenCalledOnce();
  expect(setApproval.mock.calls).toEqual([
    [{ runId: 'routine', state: 'waiting' }, { ref: 'retry', since: 42 }],
    [{ runId: 'routine', state: 'waiting' }, { ref: 'retry', since: 42 }],
    [{ runId: 'routine', state: 'approved' }, { expectedRef: 'retry' }],
  ]);
});
