/**
 * @module kernel-base
 *
 * The infrastructure every composition owns regardless of which features it activates: the durable
 * (or in-memory) event log, the run lifecycle, the byte journal, the agent executor, the one shared
 * `ToolRegistry`/`ToolExecutor` pair, and — for sqlite storage — the raw database connection.
 *
 * **The database connection belongs here, not to a feature.** It is borrowed by the readiness probe
 * (`health`), by the raw db-operations tools (`daemonDb`), and by the durable tool catalog
 * (`toolCatalog`) — three independently-selectable features. Had any one of them owned it, disabling
 * that feature would have silently broken the others: turning off `daemonDb` would leave `health`'s
 * readiness probe with nothing to check, which is a much worse failure than the one it was meant to
 * simplify, because a readiness probe that stops probing still answers `200`. Ownership by the base,
 * borrowing by features, is what makes the feature set genuinely independent.
 */
import type { PersonalCliToolsSettings, SqliteDurabilitySettings } from '@jini-ai/daemon/chat-settings';
import { createPersonalCliToolsSetting } from './personal-cli-tools.js';
import { createSqliteDurabilitySetting } from './sqlite-durability.js';
import { createDispatchedRuns } from './shutdown/dispatched-runs.js';
import { createSqlitePeerTurnStore } from '@jini-ai/daemon/live-chat/node';
import { openSqliteConnection } from '@jini-ai/db/sqlite';
import { observeNativeSqlite, type NativeSqliteObservability, type SqliteClient, type SqliteDb, type SqliteSyncOpener } from '@jini-ai/core/contracts/storage';
import { join } from 'node:path';
import {
  createAgentRuntimeBindings, createHostedAgentRuntime, type CapabilityProbeFailure, type HostedAgentRuntimeOptions, type NativeAgentRuntime,
} from '@jini-ai/agent-runtime';
import type { AgentRuntimePort } from '@jini-ai/daemon/ports/agent-runtime';
import { type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';

import type { AgentRunTrackingOutcome, ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { observed, orFallback, runInTracker, settleTracker, startTrackedLifecycle } from '@jini-ai/core/errors/idioms';
import type { RouteErrorPorts } from '@jini-ai/core/contracts/server';
import type { ToolRegistry } from '@jini-ai/core';
import {
  createDaemonRunServices,
  createInMemoryEventLog,
  createRunByteJournal,
  createRunLifecycle,
  resumableFromProcessExit,
  withAiTracing,
  type AiTracingOptions,
  type createAgentExecutor,
  type DaemonRunServices,
  type AgentExecutor,
  type EventLog,
  type RunLifecycle,
  type RunRetrySideEffectState,
  type ToolExecutor,
  type ToolResultMediaStoreOptions,
} from '@jini-ai/daemon';
import { createStartupStepRecorder } from '@jini-ai/observability/server';
import { openSqliteEventLog } from '@jini-ai/daemon/store/event-log/sqlite';
import { createConsoleLogger, type Clock, type Logger } from '@jini-ai/core/primitives';
import { redactSecrets } from '@jini-ai/core/redaction';
import type { AgentExecutorRuntimePorts } from '@jini-ai/daemon/ports/runtime';

/** Where a composition's durable state lives. */
export type JiniKernelStorage =
  /** No files touched. Runs and their events vanish with the process — right for tests and for an
   * embedded host that treats runs as ephemeral. Features needing a real database file
   * (`daemonDb`, `toolCatalog`) cannot be activated against it. */
  | { readonly kind: 'memory' }
  /** `<dataDir>/events.db` + `<dataDir>/journal.db`. The directory must already exist. */
  | { readonly kind: 'sqlite'; readonly dataDir: string; readonly open: SqliteSyncOpener;
      /** Starting `PRAGMA synchronous` level, default `full`; a level the user has stored wins. */
      readonly synchronous?: 'full' | 'normal' };

/** The raw sqlite handle and its path, borrowed by `health`/`daemonDb`/`toolCatalog`. */
export interface KernelSqliteAccess {
  readonly connection: SqliteDb;
  readonly eventsDbPath: string;
  readonly dataDir: string;
}

/**
 * An `EventLog` that may or may not hold an OS resource. `@jini-ai/daemon/store/event-log/sqlite`'s `SqliteEventLog` adds
 * `close({})`; `@jini-ai/daemon`'s in-memory reference adapter has nothing to release and so declares
 * none. Modelling `close` as optional lets the base treat both storage kinds uniformly instead of
 * branching on which one it happens to hold.
 */
export type ClosableEventLog = EventLog & { close?: (requiredArgs: Record<string, never>) => Promise<void> };

export interface JiniKernelBase {
  readonly eventLog: ClosableEventLog;
  readonly lifecycle: RunLifecycle;
  readonly agentExecutor: AgentExecutor;
  /** One runtime shared by this kernel's discovery and executor paths. */
  readonly agentRuntime: NativeAgentRuntime;
  /** The single registry every active feature's tools land in, and the only one `toolExecutor` reads. */
  readonly registry: ToolRegistry;
  readonly toolExecutor: ToolExecutor;
  readonly personalCliTools?: PersonalCliToolsSettings;
  /** The stored database durability level; absent under memory storage. */
  readonly sqliteDurability?: SqliteDurabilitySettings;
  /** The store `options.lifecycle.toolResultMedia` saves screenshots to, so the runs feature serves the same objects. */
  readonly toolResultMedia?: ToolResultMediaStoreOptions;
  /** `null` under memory storage. Owned here; features borrow and must never close it. */
  readonly sqlite: KernelSqliteAccess | null;
  /** Closes every handle this base opened, in the same order the standalone daemon always has. */
  close(): Promise<void>;
  /** Stops the runs handed to `agentExecutor` and waits for them until `signal` aborts. Call before {@link JiniKernelBase.close}. */
  endDispatchedRuns?(input: { signal: AbortSignal }): Promise<void>;
}

/** The preset delegates native policies to the runtime adapter and passes the executor a bound port. */
export interface KernelAgentRuntimeOptions extends HostedAgentRuntimeOptions {
  /** Binds the preset's native runtime to the executor's port; default `createAgentRuntimeBindings`. A host decorating the port (or a test scripting one member) wraps the default binding it is handed. */
  readonly bindAgentRuntime?: (required: { runtime: NativeAgentRuntime; binding?: AgentRuntimePort }, optional?: Parameters<typeof createAgentRuntimeBindings>[1]) => AgentRuntimePort;
}

/**
 * The OS-facing ports whose implementations live in another package (spawn, process control, file
 * lock, atomic writer, command shell, wall clock). The kernel binds none of them itself: a Node host
 * builds them with `@jini-ai/node-adapters`' builders over `@jini-ai/platform`'s functions and passes them in.
 */
export type KernelOsPorts = Pick<AgentExecutorRuntimePorts, 'spawn' | 'processes' | 'fileLock' | 'writer'> & {
  /** Builds the command-shell inputs from the env the kernel resolved (`agentExecutor.hostEnv`, else the process env); a Node host passes `nodeCommandShell`. */
  readonly commandShell: (required: { readonly env: Readonly<Record<string, string | undefined>> }) => AgentExecutorRuntimePorts['commandShell'];
  /** Stamps durable event-log entries under sqlite storage; a Node host passes `createSystemClock()`. */
  readonly clock: Clock;
};

export interface CreateJiniKernelBaseOptions {
  readonly storage: JiniKernelStorage;
  /** Host-bound process control, file lock and atomic writer (see {@link KernelOsPorts}). */
  readonly osPorts: KernelOsPorts;
  /** Extra `createAgentExecutor` options (e.g. `mcpJsonInjection`). `lifecycle`/`journal`/`classifyFailure` are kernel-owned. */
  readonly agentExecutor?: Omit<NonNullable<Parameters<typeof createAgentExecutor>[1]>, 'journal' | 'classifyFailure'>
    & Partial<Pick<Parameters<typeof createAgentExecutor>[0], 'hostEnv' | 'runtime'>> & KernelAgentRuntimeOptions;
  readonly errors?: RouteErrorPorts;
  /** Lifecycle retention policy for this kernel's event log. */
  readonly lifecycle?: Omit<NonNullable<Parameters<typeof createRunLifecycle>[1]>, 'onInternalError'>;
  /** Optional AI-run tracing: every run's normalized agent events are also recorded to `sink`. Absent = no tracing, no cost. */
  readonly aiTrace?: AiTracingOptions & { readonly sink: AiTraceSink };
}

/**
 * The zero-config retry classifier every composition gets. Delegates entirely to `@jini-ai/daemon`'s
 * `resumableFromProcessExit` — see that function's own doc for the classification policy.
 */
export function classifyRunFailureForRetry(context: {
  code: number | null;
  signal: string | null;
  sideEffects?: Pick<RunRetrySideEffectState, 'userVisibleOutputSeen' | 'toolCallSeen'>;
}): boolean {
  return resumableFromProcessExit({ code: context.code, signal: context.signal },
    context.sideEffects === undefined ? {} : { sideEffects: context.sideEffects });
}

function tracedIfConfigured(
  { lifecycle, aiTrace, errors }: { lifecycle: RunLifecycle; aiTrace: CreateJiniKernelBaseOptions['aiTrace']; errors: CreateJiniKernelBaseOptions['errors'] },
): { lifecycle: RunLifecycle; disposeTracing: () => void } {
  if (!aiTrace) return { lifecycle, disposeTracing: () => {} };
  const { sink, ...options } = aiTrace;
  const traced = withAiTracing({ lifecycle, sink }, { ...options, observability: options.observability ?? errors?.observability });
  return { lifecycle: traced, disposeTracing: traced.dispose };
}

async function initializeKernelLifecycle(input: Parameters<typeof tracedIfConfigured>[0]) {
  const result = tracedIfConfigured(input);
  try {
    await result.lifecycle.rehydrate({}, { reporter: input.errors?.reporter });
    return result;
  } catch (error) {
    try { result.disposeTracing(); } catch { /* Keep the boot failure. */ }
    throw error;
  }
}

async function closeFailedAcquisition(
  { featureConnection, opened }: { featureConnection: SqliteDb | undefined; opened: readonly ClosableEventLog[] },
  { agentRuntime, disposeTracing }: { agentRuntime?: NativeAgentRuntime | undefined; disposeTracing?: () => void } = {},
): Promise<void> {
  // Every acquired handle is attempted even if another closer fails. Preserve the boot error.
  try { await agentRuntime?.dispose({}); } catch { /* Keep the boot failure. */ }
  try { disposeTracing?.(); } catch { /* Keep the boot failure. */ }
  try { featureConnection?.close(); } catch { /* Keep the boot failure. */ }
  await Promise.allSettled(opened.map(async (log) => log.close?.({})));
}

/** Say why a CLI's optional flags are off, through the logger the agent executor also uses. */
function capabilityProbeWarning({ logger = createConsoleLogger({ prefix: '[agent-executor]' }) }: { logger?: Pick<Logger, 'warn'> | undefined }) {
  return ({ agentId, reason, exitCode, detail }: CapabilityProbeFailure): void => {
    const why = exitCode === undefined ? reason : `${reason} ${exitCode}`;
    logger.warn({
      message: redactSecrets({
        input: `${agentId}: the --help capability probe failed (${why}: ${detail}). Its optional flags are unknown; the next run probes again.`,
      }),
    });
  };
}

function createKernelAgentRuntime(
  { options }: { options: CreateJiniKernelBaseOptions },
  _optional: Record<string, never> = {},
) {
  const hostOptions = options.agentExecutor ?? {};
  const port = options.errors?.observability;
  return createHostedAgentRuntime({ env: hostOptions.hostEnv ?? process.env, hostOptions }, {
    onCapabilityProbeFailure: capabilityProbeWarning(hostOptions),
    observability: port && { reportError: report => port.reportError?.(report),
      activeTraceparent: () => port.activeTraceparent?.(), recordFinished: row => port.recordFinished?.(row) },
    // Memory-only composition has no persistent directory to delegate unless the host supplies one.
    appDataDir: options.storage.kind === 'sqlite' ? options.storage.dataDir : undefined,
  });
}

/** The OS-facing ports one agent executor needs, all host-injected; only the command shell is bound here, to the resolved env. */
function hostAgentExecutorRuntime({ hostEnv, osPorts }: { hostEnv: NodeJS.ProcessEnv; osPorts: KernelOsPorts }, _optional: Record<string, never> = {}): AgentExecutorRuntimePorts {
  const { spawn, processes, fileLock, writer } = osPorts;
  return { spawn, processes, fileLock, writer, commandShell: osPorts.commandShell({ env: hostEnv }) };
}

interface KernelStorageHandles {
  eventLog: ClosableEventLog;
  journalEventLog: ClosableEventLog;
  lifecycle: RunLifecycle;
  disposeTracing: () => void;
  journal: ReturnType<typeof createRunByteJournal>;
  sqlite: KernelSqliteAccess | null;
  sqliteDurability: SqliteDurabilitySettings | undefined;
}

function createKernelLifecycle(
  { eventLog, options }: { eventLog: EventLog; options: CreateJiniKernelBaseOptions },
  _optional: Record<string, never> = {},
): RunLifecycle {
  const reporter = options.errors?.reporter;
  return createRunLifecycle({ eventLog }, {
    ...options.lifecycle,
    ...(reporter ? { onInternalError: ({ error, runId, source }) => {
      // The lifecycle owns terminal state and cleanup. Report its fixed job label and run reference.
      reporter.record({ error, step: source, operation: `daemon.lifecycle.${source}` }, { attributes: { runId } });
    } } : {}),
  });
}

function eventLogOpener(
  { options, sqliteStorage, opened, connections }: {
    options: CreateJiniKernelBaseOptions; sqliteStorage: Extract<JiniKernelStorage, { kind: 'sqlite' }> | null;
    opened: ClosableEventLog[]; connections: SqliteDb[];
  },
  { observability }: { observability?: NativeSqliteObservability | undefined } = {},
): (path: string | null) => ClosableEventLog {
  return path => {
    const log = path === null || !sqliteStorage ? createInMemoryEventLog({}) : openSqliteEventLog({
      file: path, clock: options.osPorts.clock,
      open: (file, settings) => {
        const db = sqliteStorage.open(file, settings);
        connections.push(db);
        return observeNativeSqlite({ db, tables: ['jini_event_log_runs', 'jini_event_log_entries'] }, { observability });
      },
    });
    opened.push(log);
    return log;
  };
}

function kernelSqliteObservability({ errors }: Pick<CreateJiniKernelBaseOptions, 'errors'>): NativeSqliteObservability | undefined {
  const observability = errors?.observability;
  const trackDbQuery = observability?.trackDbQuery?.bind(observability);
  return trackDbQuery ? { trackDbQuery } : undefined;
}

/** Open the event logs, byte journal and run lifecycle; a failure after any handle opened closes them all first. */
async function openKernelStorage({ options }: { options: CreateJiniKernelBaseOptions }): Promise<KernelStorageHandles> {
  const sqliteStorage = options.storage.kind === 'sqlite' ? options.storage : null;
  const dataDir = sqliteStorage?.dataDir ?? null;
  const eventsDbPath = dataDir === null ? null : join(dataDir, 'events.db');
  // One acquisition block, one cleanup path — and **every** acquisition is inside it. Opening even
  // the first event log outside the block would reintroduce exactly the leak this shape exists to
  // prevent: `events.db` opens, `journal.db` fails (corrupt file, or a directory sitting where a
  // database was expected), and the first handle stays open for the lifetime of a process that has
  // no kernel. The second sqlite connection and the rehydration are grouped here for the same
  // reason: all four can fail after handles are already open, and two try/catch blocks with
  // near-identical cleanup is how one of them eventually drifts and starts leaking.
  const opened: ClosableEventLog[] = [];
  const sqliteObservability = kernelSqliteObservability(options);
  const connections: SqliteDb[] = [];
  const openEventLog = eventLogOpener({ options, sqliteStorage, opened, connections }, { observability: sqliteObservability });
  let sqlite: KernelSqliteAccess | null = null;
  let featureConnection: SqliteDb | undefined;
  let sqliteDurability: SqliteDurabilitySettings | undefined;
  try {
    const eventLog = openEventLog(eventsDbPath);
    // Gap 1's byte journal gets its own store, deliberately separate from `eventLog`: that log
    // replays every entry it holds to SSE subscribers as a `RunProtocolEvent`, and a journal entry
    // has no corresponding protocol-event kind.
    const journalEventLog = openEventLog(dataDir === null ? null : join(dataDir, 'journal.db'));

    if (sqliteStorage && eventsDbPath !== null && dataDir !== null) {
      // A *second* connection to the same `events.db` the log above owns — safe: both run in WAL
      // mode, which permits multiple concurrently open handles on one file within a single process.
      // Take ownership only after setup succeeds; openSqliteConnection closes on pragma failure.
      featureConnection = openSqliteConnection({ filePath: eventsDbPath, open({ filePath }, settings) {
        return sqliteStorage.open(filePath, settings);
      } });
      const connection = observeNativeSqlite({
        db: featureConnection, tables: ['jini_event_log_runs', 'jini_event_log_entries', 'tool_catalog'],
      }, { observability: sqliteObservability });
      sqlite = { connection, eventsDbPath, dataDir };
      connections.push(featureConnection);
      sqliteDurability = createSqliteDurabilitySetting({ sqlite: featureConnection, connections }, { initial: sqliteStorage.synchronous });
    }

    const journal = createRunByteJournal({ eventLog: journalEventLog });
    const { lifecycle, disposeTracing } = await initializeKernelLifecycle({
      lifecycle: createKernelLifecycle({ eventLog, options }), aiTrace: options.aiTrace, errors: options.errors,
    });
    return { eventLog, journalEventLog, lifecycle, disposeTracing, journal, sqlite, sqliteDurability };
  } catch (error) {
    await closeFailedAcquisition({ featureConnection, opened });
    throw error;
  }
}

function kernelStartupSink({ observability }: { observability: RouteErrorPorts['observability'] | undefined }) {
  // Some route trackers only support active operations and cannot record completed startup steps.
  return observability?.recordFinished ? createStartupStepRecorder({ port: observability, now: Date.now }) : undefined;
}

function bindKernelExecutor(
  { osPorts, hostedRuntime, services, journal, cliIsolation, errors }: {
    osPorts: KernelOsPorts; hostedRuntime: ReturnType<typeof createKernelAgentRuntime>;
    services: DaemonRunServices; journal: KernelStorageHandles['journal'];
    cliIsolation: NonNullable<Parameters<typeof createAgentExecutor>[1]>['cliIsolation'];
    errors: RouteErrorPorts | undefined;
  },
  _optional: Record<string, never> = {},
): AgentExecutor {
  const { runtime: agentRuntime, executorOptions: configured, bindingOptions } = hostedRuntime;
  // The preset binds the host's injected OS ports unless the caller supplies a whole runtime.
  const {
    runtime = hostAgentExecutorRuntime({ hostEnv: agentRuntime.hostEnv, osPorts }),
    bindAgentRuntime, startupSpanSink, ...executorOptions
  } = configured;
  const binding: AgentRuntimePort = createAgentRuntimeBindings({ runtime: agentRuntime });
  const decorated = bindAgentRuntime?.({ runtime: agentRuntime, binding }, bindingOptions);
  const { reporter, observability } = errors ?? {};
  const startup = startupSpanSink ?? kernelStartupSink({ observability });
  return services.bindAgentExecutor({ runtime, hostEnv: agentRuntime.hostEnv, agentRuntime: decorated ?? binding }, {
    processRecorder: observability,
    ...(startup === undefined ? {} : { startupSpanSink: startup }),
    ...(reporter === undefined ? {} : { reporter }),
    ...executorOptions, ...(cliIsolation === undefined ? {} : { cliIsolation }), journal, classifyFailure: classifyRunFailureForRetry,
  });
}

function watchAgentOutcome(
  { lifecycle, runId, signal, end }: {
    lifecycle: RunLifecycle; runId: string; signal: AbortSignal; end: (outcome: AgentRunTrackingOutcome) => void;
  },
): void {
  const finish = (outcome: AgentRunTrackingOutcome) => settleTracker({ end: () => end(outcome) });
  const work = Promise.resolve().then(() => lifecycle.waitForTerminal({ runId }, { signal })).then(
    ({ state }) => finish({ status: state === 'cancelled' ? 'canceled' : state === 'succeeded' || state === 'failed' ? state : 'abandoned' }),
    () => finish({ status: 'abandoned' }),
  );
  observed({ promise: work });
}

function instrumentAgentExecutor(
  { executor, lifecycle, signal }: { executor: AgentExecutor; lifecycle: RunLifecycle; signal: AbortSignal },
  { trackAgentRun }: { trackAgentRun?: ObservabilityPort['trackAgentRun'] | undefined } = {},
): AgentExecutor {
  if (!trackAgentRun) return executor;
  return {
    ...executor,
    async run(required, optional = {}): Promise<void> {
      const { runId } = required;
      const runState = await orFallback({
        work: () => lifecycle.get({ runId }), step: 'Read accepted run for telemetry', fallback: undefined,
      });
      if (runState?.state !== 'running' || signal.aborted) return executor.run(required, optional);
      // Dispatch validates agent selection after entry, so the span uses the admitted run reference only.
      const tracker = startTrackedLifecycle({ start: () => trackAgentRun({ runId }) });
      if (!tracker) return executor.run(required, optional);
      // Subscribe before dispatch so a fast child exit and an explicit cancellation settle the same observation.
      watchAgentOutcome({ lifecycle, runId, signal, end: outcome => tracker.end(outcome) });
      return runInTracker({ tracker, work: () => executor.run(required, optional) });
    },
  };
}

function kernelCloser(
  { agentRuntime, storage, tracking, agentExecutor }: { agentExecutor: AgentExecutor; agentRuntime: NativeAgentRuntime; storage: KernelStorageHandles; tracking: AbortController },
  _optional: Record<string, never> = {},
): JiniKernelBase['close'] {
  const { eventLog, journalEventLog, disposeTracing, sqlite } = storage;
  let closed: Promise<void> | null = null;
  return () => {
    closed ??= (async () => {
      try {
        try { await agentExecutor.closeLiveChats?.({ shutdown: true }); }
        finally { await agentRuntime.dispose({}); }
      } finally {
        // Stop the runtime first so traces can finish with the real outcome.
        tracking.abort();
        disposeTracing();
        try { sqlite?.connection.close(); } finally {
          await Promise.all([eventLog.close?.({}), journalEventLog.close?.({})]);
        }
      }
    })();
    return closed;
  };
}

function kernelPeerTurns({ options, sqlite }: {
  options: CreateJiniKernelBaseOptions; sqlite: KernelSqliteAccess | null;
}) {
  const policy = options.agentExecutor?.liveChats;
  // The mailbox only needs the base, non-generic prepare contract.
  const mailboxDb: SqliteClient | undefined = sqlite?.connection;
  return mailboxDb && !policy?.peerTurns && !policy?.multiPrincipal && policy?.allow !== false
    ? { peerTurns: createSqlitePeerTurnStore({ db: mailboxDb }) } : {};
}

function kernelRunServiceOptions({ options, sqlite }: {
  options: CreateJiniKernelBaseOptions; sqlite: KernelSqliteAccess | null;
}) {
  const reporter = options.errors?.reporter;
  return { ...(reporter ? { toolFailureReporter: reporter } : {}), ...kernelPeerTurns({ options, sqlite }) };
}

function bindPersonalCliTools({ options, hostedRuntime, services, journal, sqlite }: {
  options: CreateJiniKernelBaseOptions;
  hostedRuntime: ReturnType<typeof createKernelAgentRuntime>;
  services: DaemonRunServices;
  journal: KernelStorageHandles['journal'];
  sqlite: KernelSqliteAccess | null;
}) {
  const configured = options.agentExecutor?.cliIsolation;
  // An explicitly provided reader belongs to the host, along with its settings surface.
  const personalCliTools = typeof configured === 'function' ? undefined : createPersonalCliToolsSetting({
    sqlite,
    initial: configured,
    closeLiveChats: async input => { await executor.closeLiveChats?.(input); },
  });
  const executor = bindKernelExecutor({
    osPorts: options.osPorts, hostedRuntime, services, journal, errors: options.errors,
    cliIsolation: personalCliTools ? () => personalCliTools.get().enabled ? 'inherit-user' : 'app' : configured,
  });
  return { executor, personalCliTools };
}

/**
 * Opens every kernel-owned resource and rehydrates durable run history.
 *
 * @throws The original boot failure, after attempting to release every acquired handle.
 */
export async function createJiniKernelBase(options: CreateJiniKernelBaseOptions): Promise<JiniKernelBase> {
  const storage = await openKernelStorage({ options });
  const { eventLog, journalEventLog, lifecycle, disposeTracing, journal, sqlite, sqliteDurability } = storage;
  let agentRuntime: NativeAgentRuntime | undefined;
  try {
    const hostedRuntime = createKernelAgentRuntime({ options });
    agentRuntime = hostedRuntime.runtime;
    const dispatched = createDispatchedRuns({ lifecycle });
    const services = createDaemonRunServices({ lifecycle: dispatched.lifecycle }, kernelRunServiceOptions({ options, sqlite }));
    const { executor, personalCliTools } = bindPersonalCliTools({ options, hostedRuntime, services, journal, sqlite });
    const tracking = new AbortController();
    const observability = options.errors?.observability;
    const agentExecutor = dispatched.track({ executor: instrumentAgentExecutor({ executor, lifecycle, signal: tracking.signal }, {
      trackAgentRun: observability?.trackAgentRun?.bind(observability),
    }) });
    const toolResultMedia = options.lifecycle?.toolResultMedia;
    return {
      eventLog, lifecycle, agentExecutor, agentRuntime, sqlite,
      ...(personalCliTools ? { personalCliTools } : {}),
      ...(sqliteDurability ? { sqliteDurability } : {}),
      registry: services.registry,
      toolExecutor: services.toolExecutor,
      ...(toolResultMedia === undefined ? {} : { toolResultMedia }),
      close: kernelCloser({ agentRuntime, storage, tracking, agentExecutor }),
      endDispatchedRuns: input => dispatched.end(input),
    };
  } catch (error) {
    await closeFailedAcquisition({ featureConnection: sqlite?.connection, opened: [eventLog, journalEventLog] }, { agentRuntime, disposeTracing });
    throw error;
  }
}
