import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, readdir, readlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as SqliteModule from '@jini-ai/daemon/store/event-log/sqlite';
import * as AgentRuntime from '@jini-ai/agent-runtime';
import { createAgentRuntimeBindings } from '@jini-ai/agent-runtime';

import { createJiniKernelBase } from '../kernel-base.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';

/**
 * Acquisition/cleanup tests for the kernel base itself. `compose-jini-kernel.test.ts` covers the
 * happy path through the composition; this file exists for the failure paths *between* two opened
 * handles, which cannot be reached from there without controlling exactly which `createSqliteEventLog`
 * call fails.
 *
 * `createSqliteEventLog` is spied on (not replaced) for the same reason the daemon suite gives:
 * reopening the same sqlite file afterward succeeds regardless of whether the original handle was
 * released (`better-sqlite3` in WAL mode permits two concurrently open handles on one file within
 * a single process), so only observing `close()` proves anything.
 */

const tempDirs: string[] = [];
function makeTempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jini-kernel-base-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    try {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    } catch {
      /* best-effort temp cleanup */
    }
  }
});

/**
 * Wraps the real factory so every log it hands back reports its own `close()`, and makes the log
 * for `failingFile` throw at open time — the "corrupt file, or a directory where a database was
 * expected" case.
 */
function spyOnEventLogs(failingFile: string | null) {
  const original = SqliteModule.openSqliteEventLog;
  const closes = new Map<string, ReturnType<typeof vi.fn>>();
  const spy = vi
    .spyOn(SqliteModule, 'openSqliteEventLog')
    .mockImplementation((...args: Parameters<typeof original>) => {
      const [{ file: dbPath }] = args;
      if (failingFile !== null && dbPath.endsWith(failingFile)) {
        throw new Error(`SqliteError: unable to open database file (${dbPath})`);
      }
      const real = original(...args);
      const close = vi.fn(real.close);
      closes.set(dbPath.endsWith('journal.db') ? 'journal.db' : 'events.db', close);
      return { ...real, close };
    });
  return { spy, closes };
}

describe('createJiniKernelBase — one acquisition block, one cleanup path', () => {
  it("closes the already-open events.db log when the journal.db log fails to open", async () => {
    const dataDir = makeTempDataDir();
    const { spy, closes } = spyOnEventLogs('journal.db');
    try {
      await expect(createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir } })).rejects.toThrow(
        /unable to open database file/,
      );

      // `events.db` opened successfully a moment earlier. If its handle is not released here the
      // process keeps a sqlite file handle for a kernel that never came into existence.
      expect(closes.get('events.db')).toBeDefined();
      expect(closes.get('events.db')).toHaveBeenCalledTimes(1);
      expect(closes.has('journal.db')).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('closes both logs when the very first one fails, leaving nothing open', async () => {
    const dataDir = makeTempDataDir();
    const { spy, closes } = spyOnEventLogs('events.db');
    try {
      await expect(createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir } })).rejects.toThrow(
        /unable to open database file/,
      );
      expect(closes.size).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('opens both logs and the borrowed connection on the happy path, and closes all three exactly once', async () => {
    const dataDir = makeTempDataDir();
    const { spy, closes } = spyOnEventLogs(null);
    try {
      const base = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir } });
      expect(base.sqlite).not.toBeNull();
      expect(base.sqlite!.connection.open).toBe(true);

      await base.close();
      await base.close();

      expect(closes.get('events.db')).toHaveBeenCalledTimes(1);
      expect(closes.get('journal.db')).toHaveBeenCalledTimes(1);
      expect(base.sqlite!.connection.open).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('opens no sqlite handle at all under memory storage', async () => {
    const { spy } = spyOnEventLogs(null);
    try {
      const base = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' } });
      expect(base.sqlite).toBeNull();
      expect(spy).not.toHaveBeenCalled();
      await base.close();
    } finally {
      spy.mockRestore();
    }
  });
});

/** Every durable fixture uses the external host's installed SQLite driver. */
function openSqlite(file: string, settings: Database.Options = {}) { return new Database(file, settings); }

it('executes a tool registered after the standalone kernel was constructed', async () => {
  const base = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' } });
  try {
    const { run } = await base.lifecycle.start({ contextRef: 'chat' });
    base.registry.register({
      descriptor: { id: 'echo' }, policy: { authorize: () => 'allow' },
      handler: async ({ input }) => ({ echoed: input }),
    });
    await expect(base.toolExecutor.execute({ principal: { id: 'owner' }, run, toolId: 'echo', input: 'hello' }))
      .resolves.toMatchObject({ status: 'completed', output: { echoed: 'hello' } });
    await base.lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
  } finally {
    await base.close();
  }
});

it('closes the acquired runtime and all three SQLite handles without masking executor construction failure', async () => {
  const handles: Database.Database[] = [];
  const bootError = new Error('executor could not read host environment names');
  const dispose = vi.fn(async (_required: Record<string, never>) => {});
  try {
    await expect(createJiniKernelBase({
      osPorts: nodeOsPorts,
      storage: { kind: 'sqlite', dataDir: makeTempDataDir(), open: (file, settings) => {
        const db = openSqlite(file, settings);
        handles.push(db);
        if (handles.length === 3) {
          const close = db.close.bind(db);
          vi.spyOn(db, 'close').mockImplementationOnce(() => { close(); throw new Error('connection cleanup failure'); });
        }
        return db;
      } },
      agentExecutor: { bindAgentRuntime: ({ runtime }) => {
        const realDispose = runtime.dispose;
        dispose.mockImplementationOnce(async required => { await realDispose(required); throw new Error('runtime cleanup failure'); });
        vi.spyOn(runtime, 'dispose').mockImplementation(dispose);
        const bound = createAgentRuntimeBindings({ runtime });
        return { ...bound, launch: { ...bound.launch, hostEnvNames: () => { throw bootError; } } };
      } },
    })).rejects.toBe(bootError);
    expect(dispose).toHaveBeenCalledExactlyOnceWith({});
    expect(handles.map(handle => handle.open)).toEqual([false, false, false]);
  } finally {
    for (const handle of handles) if (handle.open) handle.close();
  }
});

it('a runtime disposal failure still closes every owned SQLite handle and retains the same close result', async () => {
  const dataDir = makeTempDataDir();
  const { spy, closes } = spyOnEventLogs(null);
  const base = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir } });
  const failure = new Error('runtime disposal failed');
  const dispose = vi.spyOn(base.agentRuntime, 'dispose').mockRejectedValueOnce(failure);
  try {
    const closing = base.close();
    expect(base.close()).toBe(closing);
    await expect(closing).rejects.toBe(failure);
    expect(base.sqlite!.connection.open).toBe(false);
    expect(closes.get('events.db')).toHaveBeenCalledOnce();
    expect(closes.get('journal.db')).toHaveBeenCalledOnce();
  } finally {
    dispose.mockRestore();
    await base.agentRuntime.dispose({});
    spy.mockRestore();
  }
});


describe('L039a runtime option pins', () => {
  it('binds the persistent Codex store under the host data directory by default', async () => {
    const spy = vi.spyOn(AgentRuntime, 'createAgentRuntimeBindings');
    const dataDir = makeTempDataDir();
    const native = makeTempDataDir();
    await mkdir(join(native, 'sessions'));
    await writeFile(join(native, 'sessions', 'operator.jsonl'), 'operator only');
    await writeFile(join(native, 'auth.json'), 'host login');
    const base = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'sqlite', open: openSqlite, dataDir },
      agentExecutor: { hostEnv: { CODEX_HOME: native } } });
    try {
      const bound = spy.mock.results[0]?.value as ReturnType<typeof createAgentRuntimeBindings>;
      const def = bound.defs.get({ id: 'codex' })!;
      const store = join(dataDir, 'codex-state');
      const sqlite = `sqlite_home=${JSON.stringify(join(store, 'sqlite'))}`;
      const slot = bound.strategies.for({ def }).mcpHome!;
      const paths: string[] = [];
      for (const runtimeContext of [{}, { resumeSessionId: '019642f1-c500-7000-8000-000000000001' }]) {
        const argv = def.buildArgs({ prompt: 'turn', imagePaths: [] }, { runtimeContext });
        expect(argv.slice(argv.indexOf(sqlite) - 1, argv.indexOf(sqlite) + 1)).toEqual(['-c', sqlite]);
        const staged = await slot.stageWithoutBridge!({ runId: 'turn', hostEnv: {}, nativeToolAccess: false, io: {
          readFile: ({ path }) => readFile(path, 'utf8'), writeFile: ({ path, content }) => writeFile(path, content),
        } });
        if (staged.kind !== 'staged') throw new Error('Expected a staged home');
        paths.push(staged.home.path);
        expect(await readlink(join(staged.home.path, 'sessions'))).toBe(join(store, 'sessions'));
        expect(await readdir(join(staged.home.path, 'sessions'))).toEqual([]);
        expect(await readFile(join(staged.home.path, 'auth.json'), 'utf8')).toBe('host login');
        await staged.home.cleanup();
      }
      expect(new Set(paths).size).toBe(2);
      expect(await readdir(join(native, 'sessions'))).toEqual(['operator.jsonl']);
    } finally {
      await base.close();
      spy.mockRestore();
    }
  });
  it.each([undefined, false, true])('keeps explicit runtime policy values (%s)', async (codexDisablePlugins) => {
    const hostEnv = { PATH: '/pin/bin' };
    const base = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' }, agentExecutor: {
      hostEnv, piGracefulShutdownMs: 0, ...(codexDisablePlugins === undefined ? {} : { codexDisablePlugins }),
    } });
    try {
      expect(base.agentRuntime.hostEnv).toEqual(hostEnv);
      expect(base.agentRuntime.pi.gracefulShutdownMs).toBe(0);
      expect(base.agentRuntime.codex.disablePlugins).toBe(codexDisablePlugins ?? false);
    } finally { await base.close(); }
  });
  it('passes the explicit native store override to a runtime binding decorator', async () => {
    const codexSessionStoreDir = makeTempDataDir();
    const received: Array<Parameters<typeof createAgentRuntimeBindings>[1]> = [];
    const base = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' }, agentExecutor: {
      codexSessionStoreDir,
      bindAgentRuntime: ({ runtime }, options) => {
        received.push(options);
        return createAgentRuntimeBindings({ runtime }, options);
      },
    } });
    try {
      expect(received).toEqual([{ codexSessionStoreDir }]);
      expect(base.agentRuntime.codex.sessionStoreDirectory).toBe(codexSessionStoreDir);
    } finally { await base.close(); }
  });
  it('shares a supplied runtime state and disposes it only once', async () => {
    const first = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' } });
    const base = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' }, agentExecutor: {
      runtimeState: first.agentRuntime.state,
    } });
    const dispose = vi.spyOn(base.agentRuntime, 'dispose');
    try {
      expect(base.agentRuntime.state).toBe(first.agentRuntime.state);
      await Promise.all([base.close(), base.close()]);
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally { await base.close(); await first.close(); }
  });
});

it('uses the kernel error reporter for an executor start refusal', async () => {
  const requestId = 'ERR-AAAA-BBBB-CCCC-0001';
  const { reporter } = createRecordingReporter({ ids: [requestId], iso: '2026-01-01T00:00:00.000Z' });
  const record = vi.spyOn(reporter, 'record');
  const base = await createJiniKernelBase({
    osPorts: nodeOsPorts, storage: { kind: 'memory' },
    errors: { reporter, observability: createNoopObservabilityPort({}) },
  });
  try {
    const { run } = await base.lifecycle.start({ contextRef: 'start-refusal' });
    await expect(base.agentExecutor.run({ runId: run.id, agentId: 'missing-fixture', prompt: 'test', cwd: process.cwd() }))
      .rejects.toMatchObject({ code: 'AGENT_NOT_FOUND', requestId });
    expect(record).toHaveBeenCalledExactlyOnceWith({
      error: expect.objectContaining({ code: 'AGENT_NOT_FOUND' }), step: 'Start agent process', operation: 'agent-executor.start',
    });
    expect((await base.lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  } finally { await base.close(); }
});

it.each([false, true])('preserves a feature-connection boot error while closing both logs (close throws: %s)', async (closeThrows) => {
  const dataDir = makeTempDataDir();
  const { spy, closes } = spyOnEventLogs(null);
  const bootError = new Error('feature pragma failure');
  let opens = 0;
  let featureClose: ReturnType<typeof vi.fn> | undefined;
  try {
    await expect(createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'sqlite', dataDir,
      open: (file, settings) => {
        const db = new Database(file, settings);
        opens += 1;
        if (opens === 3) {
          vi.spyOn(db, 'pragma').mockImplementation(() => { throw bootError; });
          const realClose = db.close.bind(db);
          featureClose = vi.fn(() => {
            realClose();
            if (closeThrows) throw new Error('close failure');
          });
          vi.spyOn(db, 'close').mockImplementation(() => { featureClose!(); return db; });
        }
        return db;
      },
    } })).rejects.toBe(bootError);
    expect(featureClose).toHaveBeenCalledTimes(1);
    expect(closes.get('events.db')).toHaveBeenCalledTimes(1);
    expect(closes.get('journal.db')).toHaveBeenCalledTimes(1);
  } finally { spy.mockRestore(); vi.restoreAllMocks(); }
});

describe('createJiniKernelBase aiTrace option', () => {
  it('traces runs through the kernel lifecycle when a sink is configured, and leaves it unwrapped otherwise', async () => {
    const { createRecordingAiTraceSink } = await import('@jini-ai/core/contracts/ai-trace');
    const sink = createRecordingAiTraceSink();
    const traced = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' }, aiTrace: { sink, capture: 'off' } });
    const plain = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' } });
    try {
      const { run } = await traced.lifecycle.start({ contextRef: 'chat-1' }, { agentId: 'codex' });
      await traced.lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'usage', usage: { input_tokens: 3 } } as never } });
      await traced.lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
      expect(sink.events.map((e) => e.kind)).toEqual(['run_started', 'model_turn', 'run_finished']);
      expect('noteRunInput' in plain.lifecycle).toBe(false);
    } finally {
      await traced.close();
      await plain.close();
    }
  });

  it('releases an active run trace when the kernel closes without inventing a terminal outcome', async () => {
    const { createRecordingAiTraceSink } = await import('@jini-ai/core/contracts/ai-trace');
    const sink = createRecordingAiTraceSink();
    const base = await createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' }, aiTrace: {
      sink, capture: 'off', now: () => 1234,
    } });
    try {
      const { run } = await base.lifecycle.start({ contextRef: 'active-chat' }, { agentId: 'codex' });
      expect(sink.events.map(event => event.kind)).toEqual(['run_started']);
      await base.close();
      // A retained in-memory lifecycle can still receive a terminal event; its closed owner must not trace it.
      await base.lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
      expect(sink.events.map(event => event.kind)).toEqual(['run_started']);
    } finally { await base.close(); }
  });
});

describe('createJiniKernelBase osPorts (K5: the host binds every OS-facing port)', () => {
  it('stamps durable events with the injected clock and builds the command shell from the resolved host env', async () => {
    const dataDir = makeTempDataDir();
    const hostEnv = { PATH: '/injected/bin', ComSpec: 'C:\\injected\\cmd.exe' };
    const commandShell = vi.fn(({ env }: { readonly env: Readonly<Record<string, string | undefined>> }) => ({ platform: 'linux' as const, fallbackComSpec: env.ComSpec }));
    const base = await createJiniKernelBase({
      storage: { kind: 'sqlite', dataDir, open: (file, settings) => new Database(file, settings) },
      osPorts: { ...nodeOsPorts, commandShell, clock: { nowMs: () => 4242 } },
      agentExecutor: { hostEnv },
    });
    try {
      const entry = await base.eventLog.append({ runId: 'r-clock', event: 'probe', data: 1 });
      expect(entry.recordedAt).toBe(4242);
      expect(commandShell).toHaveBeenCalledTimes(1);
      expect(commandShell.mock.calls[0]![0].env).toMatchObject(hostEnv);
    } finally {
      await base.close();
    }
  });
});
