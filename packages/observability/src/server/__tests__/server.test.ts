import { describe, expect, it, vi } from 'vitest';
import type {
  ObservabilitySignal, ObservabilityStore, ObservabilityStoreOptions,
} from '@jini-ai/core/contracts/observability-module';
import { createObservabilityServer, ObservabilityErrorTextMismatch, type ProcessWatchHost } from '../index.js';

function fakeStore(overrides: Partial<ObservabilityStore> = {}) {
  const signals: ObservabilitySignal[] = [];
  const close = vi.fn(async () => {});
  const store = {
    observability: {}, aiTraceSink: { record: () => {} }, errorText: 'redacted',
    signals: { record: (signal: ObservabilitySignal) => { signals.push(signal); } },
    close, ...overrides,
  } as unknown as ObservabilityStore;
  return { store, signals, close };
}

function fakeHost() {
  const works: (() => void)[] = [];
  const cancel = vi.fn();
  const clock = { at: 0, cpu: 0 };
  const host: Partial<ProcessWatchHost> = {
    pid: 7, now: () => 1_000 + clock.at, monotonicNow: () => clock.at,
    memoryUsage: () => ({ rss: 4, heapUsed: 3, external: 2, arrayBuffers: 1 }),
    cpuUsage: () => ({ user: clock.cpu, system: 0 }),
    every: ({ work }) => { works.push(work); return cancel; },
  };
  return { host, works, clock, cancel };
}

const app = { appName: 'app', dataDir: '/data' };

describe('createObservabilityServer', () => {
  it('asks for metadata capture unless told otherwise', () => {
    const seen: (ObservabilityStoreOptions | undefined)[] = [];
    const openStore = (_: unknown, options?: ObservabilityStoreOptions) => { seen.push(options); return undefined; };
    createObservabilityServer({ ...app, openStore });
    createObservabilityServer({ ...app, openStore }, { store: { capture: 'full' } });
    expect(seen.map(options => options?.capture)).toEqual(['metadata', 'full']);
  });

  it('closes and refuses a store that applies another error text, or does not say', () => {
    for (const errorText of ['type', undefined] as const) {
      const { store, close } = fakeStore({ errorText } as Partial<ObservabilityStore>);
      expect(() => createObservabilityServer({ ...app, openStore: () => store }, { store: { errorText: 'redacted' } }))
        .toThrow(ObservabilityErrorTextMismatch);
      expect(close).toHaveBeenCalledTimes(1);
    }
  });

  it('records nothing and reads as empty when the store cannot open', async () => {
    const server = createObservabilityServer({ ...app, openStore: () => undefined });
    expect(server.recording).toBe(false);
    expect(server.fatal).toBeUndefined();
    expect(server.clear).toBeUndefined();
    expect(server.recorder.measure({ operation: 'load', work: () => 5 })).toBe(5);
    await expect(server.reader.readTimings()).resolves.toEqual({ rows: [], truncated: false, recording: false });
    await server.close();
  });

  it('opens the store at start and is recording only once it has opened', async () => {
    let reached = false;
    const open = vi.fn(async () => {});
    const { store } = fakeStore({ open, opened: () => reached });
    const server = createObservabilityServer({ ...app, openStore: () => store }, { host: fakeHost().host });
    expect(open).toHaveBeenCalledTimes(1);
    expect(server.recording).toBe(false);
    reached = true;
    expect(server.recording).toBe(true);
    await server.close();
  });

  it('saves memory, processor use, machine load and freezes, and stops on close', async () => {
    const { store, signals, close } = fakeStore();
    const { host, works, clock, cancel } = fakeHost();
    const server = createObservabilityServer({ ...app, openStore: () => store }, { host: { ...host, machineLoad1: () => 2.25 }, role: 'daemon' });
    const [sample, freezeCheck] = works;
    clock.at = 2_000;
    clock.cpu = 1_000_000;
    sample!();
    freezeCheck!();
    expect(signals).toEqual([
      {
        kind: 'resource_sample', at: 3_000, role: 'daemon', pid: 7,
        rss: 4, heapUsed: 3, external: 2, arrayBuffers: 1, cpuCores: 0.5, machineLoad1: 2.25,
      },
      { kind: 'freeze', at: 3_000, role: 'daemon', operation: 'event_loop', durationMs: 1_000 },
    ]);
    await server.close();
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('gives the losses written in the store beside this run\'s, and says when they cannot be read', async () => {
    const { store } = fakeStore({ droppedWrites: () => 2, storedLosses: async () => 7 });
    const server = createObservabilityServer({ ...app, openStore: () => store }, { host: fakeHost().host });
    await expect(server.readLosses()).resolves.toMatchObject({ notSaved: 2, inStore: 7 });
    await server.close();

    const broken = fakeStore({ storedLosses: async () => { throw new Error('closed'); } });
    const unread = createObservabilityServer({ ...app, openStore: () => broken.store }, { host: fakeHost().host });
    const losses = await unread.readLosses();
    expect(losses.inStore).toBeUndefined();
    expect(losses.note).toContain('could not be read');
    expect(losses.inStoreUnread).toBe(true);
    await unread.close();
  });

  it('takes no samples of its own when the store samples by itself', async () => {
    const { store } = fakeStore({ samplesResources: true });
    const { host, works } = fakeHost();
    const server = createObservabilityServer({ ...app, openStore: () => store }, { host, freezes: false, sampling: {} });
    expect(works).toEqual([]);
    await server.close();
  });
});

it('counts and reports a store signal failure without throwing into the caller', async () => {
  const error = new Error('recording unavailable');
  const onFailure = vi.fn();
  const { store } = fakeStore({ signals: { record: () => { throw error; } } });
  const server = createObservabilityServer({ ...app, openStore: () => store },
    { sampling: false, freezes: false, store: { onFailure } });
  expect(() => server.recorder.record({ kind: 'freeze', at: 100, role: 'main', durationMs: 10, operation: 'event_loop' }))
    .not.toThrow();
  expect(onFailure).toHaveBeenCalledWith({ error });
  await expect(server.readLosses()).resolves.toMatchObject({ notSaved: 1 });
  await server.close();
});

it('counts and reports a failing AI sink when there is no exporter', async () => {
  const error = new Error('recording unavailable');
  const onFailure = vi.fn();
  const { store } = fakeStore({ aiTraceSink: { record: () => { throw error; } } });
  const server = createObservabilityServer({ ...app, openStore: () => store },
    { sampling: false, freezes: false, store: { onFailure } });
  expect(() => server.recorder.aiTraceSink.record({
    kind: 'run_started', traceId: 'trace', runId: 'run', at: 1,
    agentId: 'agent', provider: null, model: null, sessionId: null, input: null, tags: [],
  })).not.toThrow();
  expect(onFailure).toHaveBeenCalledOnce();
  expect(onFailure).toHaveBeenCalledWith({ error });
  await expect(server.readLosses()).resolves.toMatchObject({ notSaved: 1 });
  await server.close();
});

it('hands losses to the store and reads them only once', async () => {
  let lost = 0;
  const { store } = fakeStore({
    droppedWrites: () => lost, storedLosses: async () => lost,
    signals: { record: () => {}, countLost: ({ count }) => { lost += count; } },
  });
  const server = createObservabilityServer({ ...app, openStore: () => store }, { sampling: false, freezes: false });
  server.recorder.countLost?.({ count: 2 });
  await expect(server.readLosses()).resolves.toMatchObject({ notSaved: 2, inStore: 2 });
  await server.close();
});

it('stops reporting recording as active as soon as closing begins', async () => {
  const { store, close } = fakeStore();
  const server = createObservabilityServer({ ...app, openStore: () => store }, { sampling: false, freezes: false });
  expect(server.recording).toBe(true);
  const done = server.close();
  expect(server.recording).toBe(false);
  await done;
  await server.close();
  expect(server.recording).toBe(false);
  expect(close).toHaveBeenCalledTimes(1);
});

it('exposes recorder connections, loss categories and last committed write', async () => {
  const stats = { dropped: 2, refused: 1, failedToSave: 4, cutShort: 3, lastSavedAt: 500 };
  const { store } = fakeStore({ recordingStats: () => stats, droppedWrites: () => 7 });
  const server = createObservabilityServer({ ...app, openStore: () => store }, { sampling: false, freezes: false });
  server.recorder.countLost?.({ count: 3, source: 'browser' });
  expect(await server.readLosses()).toMatchObject({ ...stats, browserDropped: 3, notSaved: 10,
    recorders: { local: 'connected', ai: 'connected', signals: 'connected', export: 'not configured' } });
  await server.close();
  expect(await server.readLosses()).toMatchObject({ recorders: { local: 'closed' } });
});

it('still reports available losses when optional recorder statistics fail', async () => {
  const { store } = fakeStore({ recordingStats: () => { throw new Error('closed'); }, droppedWrites: () => 2 });
  const server = createObservabilityServer({ ...app, openStore: () => store }, { sampling: false, freezes: false });
  expect(await server.readLosses()).toMatchObject({ notSaved: 2, note: expect.stringContaining('statistics unavailable') });
  await server.close();
});
