/** Default copy for failure logs, the `now` clock form, post-quit inertness, and the Node/Electron adapters. */
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createAutoUpdateController, createElectronUpdaterAdapter, createNodeUpdateTimers } from '../index.js';
import type { ElectronUpdater } from '../index.js';

function nativeUpdater(check: () => Promise<null> = async () => null) {
  const emitter = new EventEmitter();
  const installs: Array<[boolean | undefined, boolean | undefined]> = [];
  const updater: ElectronUpdater = {
    autoDownload: false, autoInstallOnAppQuit: true, autoRunAppAfterInstall: true,
    checkForUpdates: check,
    quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean) { installs.push([isSilent, isForceRunAfter]); },
    on: emitter.on.bind(emitter),
  };
  return { updater, installs, emitter };
}

function host(updater: ElectronUpdater, overrides: {
  write?: () => void;
  prompt?: () => Promise<boolean>;
  describeErrorForLog?: (args: { error: unknown }) => string;
} = {}) {
  const logs: string[] = [];
  const events: string[] = [];
  const records: unknown[] = [];
  const controller = createAutoUpdateController({
    updater, platform: 'darwin', pid: 1, now: () => 5,
    presence: {
      readLive: () => [{ pid: 1, startedAt: 0, heartbeatAt: 5 }],
      write: overrides.write ?? (({ record }) => { records.push(record); }),
      remove: ({ pid }) => { events.push(`remove ${pid}`); },
    },
    promptUpdateReady: overrides.prompt ?? (async () => true),
    explainOthersOpen: ({ count }) => { events.push(`others ${count}`); }, quit: () => { events.push('quit'); },
    log: ({ message }) => { logs.push(message); },
  }, {
    timers: { setTimeout: () => ({}), setInterval: () => ({}), clear: () => {} },
    ...(overrides.describeErrorForLog ? { describeErrorForLog: overrides.describeErrorForLog } : {}),
  });
  return { controller, logs, events, records };
}

it('stamps presence from a plain `now` function when no clock object is given', () => {
  const h = host(nativeUpdater().updater);
  h.controller.start();
  expect(h.records).toEqual([{ pid: 1, startedAt: 5, heartbeatAt: 5 }]);
});

it('logs a failed prompt, a failed check and a failed presence write with the default copy', async () => {
  const native = nativeUpdater(() => { throw new Error('offline'); });
  const h = host(native.updater, { write: () => { throw new Error('disk full'); }, prompt: () => Promise.reject('dismissed') });
  h.controller.tick();
  native.emitter.emit('update-downloaded', { version: '9.0.0' });
  await new Promise(resolve => setImmediate(resolve));
  expect(h.logs).toEqual([
    'auto-update: presence write failed: Error',
    'auto-update: check failed: Error',
    'auto-update: 9.0.0 downloaded',
    'auto-update: prompt failed: string',
  ]);
});

it('logs only the error class for a failed check, never its message or stack', () => {
  const native = nativeUpdater(() => { throw new Error('boom api_key=SECRETSECRETSECRETSECRET'); });
  const h = host(native.updater);
  h.controller.tick();
  expect(h.logs).toEqual(['auto-update: check failed: Error']);
  for (const text of ['boom', 'SECRETSECRET', 'controller-paths']) expect(h.logs.join('\n')).not.toContain(text);
});

it('logs a safe host diagnostic for the original updater failure', async () => {
  const failure = new Error('Update feed request timed out. api_key=SECRETSECRETSECRETSECRET');
  failure.stack = 'private stack marker';
  const native = nativeUpdater(async () => { throw failure; });
  const describeErrorForLog = vi.fn(({ error }: { error: unknown }) =>
    error instanceof Error && error.message.startsWith('Update feed request timed out.')
      ? 'Update feed request timed out.' : 'Unexpected updater failure.');
  const h = host(native.updater, { describeErrorForLog });
  h.controller.tick();
  await new Promise(resolve => setImmediate(resolve));

  expect(describeErrorForLog).toHaveBeenCalledExactlyOnceWith({ error: failure });
  expect(describeErrorForLog.mock.calls[0]?.[0].error).toBe(failure);
  expect(h.logs).toEqual(['auto-update: check failed: Update feed request timed out.']);
  expect(h.logs.join('\n')).not.toMatch(/SECRETSECRET|private stack marker/);
});

it('falls back to class-only diagnostics if the host formatter throws during installation', () => {
  const native = nativeUpdater();
  const describeErrorForLog = vi.fn(() => { throw new Error('private formatter failure'); });
  const h = host(native.updater, { describeErrorForLog });
  const failure = new TypeError('private update failure');
  native.emitter.emit('update-downloaded', { version: '9.0.0' });
  expect(h.controller.beforeFinalQuit()).toBe(true);
  native.emitter.emit('error', failure);

  expect(describeErrorForLog).toHaveBeenCalledExactlyOnceWith({ error: failure });
  expect(h.logs.at(-1)).toBe('auto-update: TypeError');
  expect(h.logs).toContain('Describe automatic update failure failed: Error');
  expect(h.events).toEqual(['quit']);
});

it('logs the install handoff and the fallback quit, so an update that never installed says so', () => {
  const native = nativeUpdater();
  const logs: string[] = [];
  const events: string[] = [];
  const scheduled: Array<() => void> = [];
  const controller = createAutoUpdateController({
    updater: native.updater, platform: 'darwin', pid: 1, now: () => 5,
    presence: { readLive: () => [], write: () => {}, remove: () => {} },
    promptUpdateReady: async () => false, explainOthersOpen: () => {}, quit: () => { events.push('quit'); },
    log: ({ message }) => { logs.push(message); },
  }, {
    timers: { setTimeout: ({ callback }) => { scheduled.push(callback); return {}; }, setInterval: () => ({}), clear: () => {} },
    timing: { stageTimeoutMs: 23 },
  });
  native.emitter.emit('update-downloaded', { version: '9.0.0' });
  expect(controller.beforeFinalQuit()).toBe(true);
  scheduled[0]!();
  expect(logs).toEqual([
    'auto-update: 9.0.0 downloaded',
    'auto-update: installing 9.0.0',
    'auto-update: 9.0.0 did not install within 23ms; quitting without it',
  ]);
  expect(events).toEqual(['quit']);
});

it('ignores downloads, errors, restart clicks and a second quit once it has quit', () => {
  const native = nativeUpdater();
  const h = host(native.updater);
  h.controller.willQuit();
  h.controller.willQuit();
  native.emitter.emit('update-downloaded', { version: '9.0.0' });
  native.emitter.emit('error', new Error('late'));
  h.controller.requestRestart();
  expect(h.controller.beforeFinalQuit()).toBe(false);
  expect(h.logs).toEqual([]);
  expect(h.events).toEqual(['remove 1']);
  expect(native.installs).toEqual([]);
});

it('the Node timers adapter ignores a handle it did not create and keeps its own timers running', async () => {
  const timers = createNodeUpdateTimers();
  let fired = 0;
  timers.setTimeout({ callback: () => { fired++; }, ms: 1 });
  timers.clear({ timer: {} });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(fired).toBe(1);
});

it('the Electron adapter forwards every mutable flag both ways and error listeners with their payload', () => {
  const native = nativeUpdater();
  const adapted = createElectronUpdaterAdapter({ updater: native.updater });
  native.updater.autoDownload = true;
  expect(adapted.autoDownload).toBe(true);
  adapted.autoInstallOnAppQuit = false;
  expect(native.updater.autoInstallOnAppQuit).toBe(false);
  native.updater.autoInstallOnAppQuit = true;
  expect(adapted.autoInstallOnAppQuit).toBe(true);
  adapted.autoRunAppAfterInstall = false;
  expect(native.updater.autoRunAppAfterInstall).toBe(false);
  const errors: string[] = [];
  adapted.on('error', error => { errors.push(error.message); });
  native.emitter.emit('error', new Error('signature mismatch'));
  expect(errors).toEqual(['signature mismatch']);
});

it('ignores a restart answer after a newer download replaces the prompted version', async () => {
  const native = nativeUpdater();
  let resolveFirst!: (restart: boolean) => void;
  const first = new Promise<boolean>(resolve => { resolveFirst = resolve; });
  const prompt = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(false);
  const h = host(native.updater, { prompt });
  h.controller.start();
  native.emitter.emit('update-downloaded', { version: '2.0.0' });
  await Promise.resolve();
  native.emitter.emit('update-downloaded', { version: '3.0.0' });
  await new Promise(resolve => setImmediate(resolve));
  expect(prompt).toHaveBeenCalledTimes(2);
  resolveFirst(true);
  await new Promise(resolve => setImmediate(resolve));
  expect(h.events).not.toContain('quit');
  h.controller.requestRestart();
  expect(h.events).toEqual(['quit']);
  h.controller.willQuit();
});
