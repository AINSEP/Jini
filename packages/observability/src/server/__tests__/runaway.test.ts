import { describe, expect, it, vi } from 'vitest';
import { isNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import type {
  ObservabilitySignal, ObservabilityStore, RunawaySettings, RunawayWarning, RunawayWarningRow, RunawayWarningSink,
} from '@jini-ai/core/contracts/observability-module';
import { deliverBatch } from '../../routes/browser-deliver.js';
import { createObservabilityServer, type ObservabilityServerOptions, type ProcessWatchHost } from '../index.js';

const MINUTE = 60_000;
const app = { appName: 'app', dataDir: '/data' };
/** One loud minute is enough to show a repeat. */
const QUICK: Partial<RunawaySettings> = { repeatMinutes: 1, repeatPerSecond: 1, repeatTimesUsual: 0 };

function fakeHost() {
  const works: (() => void)[] = [];
  const cancel = vi.fn();
  const state = { at: 0, rss: 4, broken: false };
  const host: Partial<ProcessWatchHost> = {
    pid: 7,
    now: () => 1_000 + state.at,
    monotonicNow: () => {
      if (state.broken) throw new Error('clock');
      return state.at;
    },
    memoryUsage: () => ({ rss: state.rss, heapUsed: 3, external: 2, arrayBuffers: 1 }),
    cpuUsage: () => ({ user: 0, system: 0 }),
    every: ({ work }) => { works.push(work); return cancel; },
  };
  return { host, works, state, cancel };
}

/** A server with warnings on. Its first timer is the watch's tick. */
function watched(
  { store, sink }: { store?: ObservabilityStore; sink?: RunawayWarningSink } = {},
  { settings = {}, options = {} }: { settings?: Partial<RunawaySettings>; options?: ObservabilityServerOptions } = {},
) {
  const shown: RunawayWarning[] = [];
  const fake = fakeHost();
  const server = createObservabilityServer({ ...app, openStore: () => store }, {
    ...options,
    host: fake.host,
    warnings: {
      sink: sink ?? { show: ({ warning }) => { shown.push(warning); }, interrupt: () => {}, end: () => {} },
      settings: { ...QUICK, ...settings },
    },
  });
  const minute = (): void => { fake.state.at += MINUTE; fake.works[0]!(); };
  return { ...fake, server, shown, minute };
}

const request = { method: 'GET', path: '/private/path' };
const times = (count: number, work: () => void): void => { for (let i = 0; i < count; i++) work(); };

/** A store that says what reached it. */
function seenStore() {
  const end = vi.fn();
  const recordFinished = vi.fn();
  const store = {
    observability: { trackOperation: () => ({ end }), recordFinished },
    aiTraceSink: { record: () => {} }, close: async () => {},
  } as unknown as ObservabilityStore;
  return { store, end, recordFinished };
}

describe('createObservabilityServer warnings', () => {
  it('counts a folded record once, as many calls as it stands for', () => {
    const { server, shown, minute } = watched();
    server.recorder.observability.recordFinished!({
      kind: 'db.query', name: 'db', startedAt: 0, durationMs: 1, outcome: 'success', failed: false,
      attributes: { 'db.operation': 'insert', 'db.table': 'runs', 'repeat.count': 120 },
    });
    minute();
    expect(shown.map(warning => [warning.cause, 'name' in warning ? warning.name : '', warning.value]))
      .toEqual([['repeat', 'insert runs', 2]]);
  });

  it('counts each kind under the saved name, and a request with no route by its method alone', () => {
    const { server, shown, minute } = watched();
    const { observability, aiTraceSink } = server.recorder;
    times(60, () => {
      observability.trackRequest(request).end({ statusCode: 404, routePattern: 'unmatched' });
      observability.trackOutboundCall({ method: 'POST', url: 'https://api.example.com/v1/items?key=1' }).end({ statusCode: 200 });
      observability.trackDbQuery({ system: 'sqlite' }).end({ operation: 'SELECT', table: 'runs' });
      observability.trackOperation({ name: 'load' }).end({ outcome: 'success', failed: false });
      aiTraceSink.record({ kind: 'tool_call', name: 'search' } as never);
      server.recorder.record({ kind: 'job_run', name: 'rebuild', state: 'running' } as never);
    });
    minute();
    expect(shown.map(warning => (warning.cause === 'repeat' ? `${warning.kind} ${warning.name}` : warning.cause)).sort())
      .toEqual(['job_run rebuild', 'operation load', 'outbound POST api.example.com', 'request GET', 'tool_call search']);
  });

  it('counts nothing a browser page reports, and still saves it', async () => {
    const { store, end, recordFinished } = seenStore();
    const { server, shown, minute } = watched({ store });
    const untimed = {
      type: 'operation', input: { name: 'load', attributes: {} }, outcome: { outcome: 'success', failed: false, attributes: {} },
    } as const;
    const timed = { ...untimed, timing: { startedAt: 1, durationMs: 1 } };
    const events = Array.from({ length: 60 }, () => [untimed, timed]).flat();
    await deliverBatch({ observability: server.recorder.observability, errorOrigin: 'browser', now: () => 0 }, events);
    minute();
    expect(shown).toEqual([]);
    expect(end).toHaveBeenCalledTimes(60);
    expect(recordFinished).toHaveBeenCalledTimes(60);
  });

  it('counts a call ended twice once, and passes both ends on', () => {
    const { store, end } = seenStore();
    const { server, shown, minute } = watched({ store });
    times(30, () => {
      const tracker = server.recorder.observability.trackOperation({ name: 'load' });
      times(2, () => tracker.end({ outcome: 'success', failed: false }));
    });
    minute();
    expect(shown).toEqual([]);
    expect(end).toHaveBeenCalledTimes(60);
  });

  it('counts freezes when the store has nowhere to save them', () => {
    const store = { observability: {}, aiTraceSink: { record: () => {} }, close: async () => {} } as unknown as ObservabilityStore;
    const { works, state, shown, minute } = watched({ store }, { settings: { freezesPerHour: 1 } });
    state.at = 2_000;
    works[1]!();
    minute();
    expect(shown.map(warning => [warning.cause, warning.value])).toEqual([['freezes', 1]]);
  });

  it('says which figure a memory warning carries, and keeps its history when a limit changes', () => {
    const { server, state, shown, minute } = watched();
    state.rss = 200_000_000;
    times(16, minute);
    expect(shown).toEqual([]);
    server.applyWarningSettings!({ memoryLimitMb: 100 });
    minute();
    expect(shown).toMatchObject([{ cause: 'memory', memoryValue: 'in_use', value: 200_000_000, limit: 100_000_000 }]);
  });

  it('leaves work unchanged when the sink or the counting throws, and reports a broken counter once', () => {
    const onFailure = vi.fn();
    const show = vi.fn(() => { throw new Error('sink'); });
    const { server, state, minute } = watched({ sink: { show, interrupt: () => {}, end: () => {} } }, { options: { store: { onFailure } } });
    const { observability } = server.recorder;
    times(60, () => observability.trackOperation({ name: 'load' }).end({ outcome: 'success', failed: false }));
    expect(minute).not.toThrow();
    expect(show).toHaveBeenCalledTimes(1);
    const trackers = [observability.trackRequest(request), observability.trackRequest(request)];
    state.broken = true;
    for (const tracker of trackers) expect(() => tracker.end({ statusCode: 200, routePattern: '/a' })).not.toThrow();
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('starts no timer and wraps nothing without the option', async () => {
    const { host, works } = fakeHost();
    const server = createObservabilityServer({ ...app, openStore: () => undefined }, { host });
    expect(works).toEqual([]);
    expect(isNoopObservabilityPort(server.recorder.observability)).toBe(true);
    expect(server.applyWarningSettings).toBeUndefined();
    await server.close();
  });

  it('is on by default with a store that keeps warnings, saves them and does not raise one again after a restart', async () => {
    const saved: ObservabilitySignal[] = [];
    let rows: RunawayWarningRow[] = [];
    const store = {
      observability: { trackOperation: () => ({ end: () => {} }) }, aiTraceSink: { record: () => {} }, close: async () => {},
      signals: { record: (signal: ObservabilitySignal) => { saved.push(signal); } },
      timings: { readWarnings: async () => ({ rows, truncated: false }) },
    } as unknown as ObservabilityStore;
    const run = async (): Promise<void> => {
      const { host, works, state } = fakeHost();
      const server = createObservabilityServer({ ...app, openStore: () => store }, { host, sampling: false, freezes: false });
      await new Promise(resolve => setTimeout(resolve, 0));
      for (let minute = 0; minute < 15; minute++) {
        times(700, () => server.recorder.observability.trackOperation({ name: 'load' }).end({ outcome: 'success', failed: false }));
        state.at += MINUTE;
        works[0]!();
      }
      await server.close();
    };

    await run();
    expect(saved[0]).toMatchObject({ kind: 'runaway_warning', state: 'shown', cause: 'repeat', callKind: 'operation', name: 'load' });

    rows = [{
      role: 'main', cause: 'repeat', callKind: 'operation', name: 'load', at: 1_000, state: 'ongoing', interrupted: true,
      since: 1_000, value: 11, limit: 5, memoryValue: null,
    }];
    saved.length = 0;
    await run();
    expect(saved).toEqual([]);
  });

  it('ends a warning left going on days ago once it does not hold again', async () => {
    const saved: ObservabilitySignal[] = [];
    const old: RunawayWarningRow = {
      role: 'main', cause: 'cpu', callKind: null, name: null, at: -3 * 86_400_000, state: 'ongoing', interrupted: false,
      since: -3 * 86_400_000, value: 2, limit: 1, memoryValue: null,
    };
    const store = {
      observability: {}, aiTraceSink: { record: () => {} }, close: async () => {},
      signals: { record: (signal: ObservabilitySignal) => { saved.push(signal); } },
      timings: { readWarnings: async () => ({ rows: [old], truncated: false }) },
    } as unknown as ObservabilityStore;
    const { host, works, state } = fakeHost();
    const server = createObservabilityServer({ ...app, openStore: () => store }, { host, sampling: false, freezes: false });
    await new Promise(resolve => setTimeout(resolve, 0));
    times(60, () => { state.at += MINUTE; works[0]!(); });
    expect(saved).toMatchObject([{ kind: 'runaway_warning', state: 'ended', cause: 'cpu' }]);
    await server.close();
  });

  it('saves under its role and leaves the warnings of another process alone', async () => {
    const saved: ObservabilitySignal[] = [];
    const other: RunawayWarningRow = {
      role: 'site-server', cause: 'cpu', callKind: null, name: null, at: 500, state: 'ongoing', interrupted: false,
      since: 500, value: 2, limit: 1, memoryValue: null,
    };
    const store = {
      observability: { trackOperation: () => ({ end: () => {} }) }, aiTraceSink: { record: () => {} }, close: async () => {},
      signals: { record: (signal: ObservabilitySignal) => { if (signal.kind === 'runaway_warning') saved.push(signal); } },
      timings: { readWarnings: async () => ({ rows: [other], truncated: false }) },
    } as unknown as ObservabilityStore;
    const { host, works, state } = fakeHost();
    const server = createObservabilityServer({ ...app, openStore: () => store }, {
      host, role: 'daemon', sampling: false, freezes: false, warnings: { settings: QUICK },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const minute = (): void => { state.at += MINUTE; works[0]!(); };
    times(60, minute);
    // Nothing of the other process is ended here.
    expect(saved).toEqual([]);
    times(60, () => server.recorder.observability.trackOperation({ name: 'load' }).end({ outcome: 'success', failed: false }));
    minute();
    expect(saved).toMatchObject([{ role: 'daemon', state: 'shown', name: 'load' }]);
    await server.close();
  });

  it('saves what holds again after its end, and tells the app nothing more', () => {
    const states: string[] = [];
    const store = {
      observability: { trackOperation: () => ({ end: () => {} }) }, aiTraceSink: { record: () => {} }, close: async () => {},
      signals: { record: (signal: ObservabilitySignal) => { if (signal.kind === 'runaway_warning') states.push(signal.state); } },
    } as unknown as ObservabilityStore;
    const sink = { show: vi.fn(), interrupt: vi.fn(), end: vi.fn() };
    const { server, minute } = watched({ store, sink });
    const busy = (): void => {
      times(60, () => server.recorder.observability.trackOperation({ name: 'load' }).end({ outcome: 'success', failed: false }));
      minute();
    };

    busy();
    times(5, minute);
    busy();
    expect(states).toEqual(['shown', 'ended', 'shown']);
    times(5, minute);
    expect(states).toEqual(['shown', 'ended', 'shown', 'ended']);
    expect([sink.show.mock.calls.length, sink.end.mock.calls.length]).toEqual([1, 1]);
  });

  it('stays off when turned off, whatever the store keeps', () => {
    const { host, works } = fakeHost();
    const store = {
      observability: {}, aiTraceSink: { record: () => {} }, close: async () => {},
      signals: { record: () => {} }, timings: { readWarnings: async () => ({ rows: [], truncated: false }) },
    } as unknown as ObservabilityStore;
    createObservabilityServer({ ...app, openStore: () => store }, { host, warnings: false, sampling: false, freezes: false });
    expect(works).toEqual([]);
  });

  it('stops the tick on close', async () => {
    const { server, cancel } = watched();
    await server.close();
    // The tick and the freeze check.
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});
