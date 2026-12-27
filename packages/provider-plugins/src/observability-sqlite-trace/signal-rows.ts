/**
 * @file One observability signal as the statements that store it. Required values are checked here,
 * before anything is queued: a row SQLite refuses would roll back the whole batch it is in.
 */
import type {
  AiRunRetrySignal, AiRunTimingSignal, AppStartupStepSignal, FreezeSignal, JobRunSignal, ObservabilitySignal,
  PagePaintSignal, ResourceSampleSignal, RunawayWarningSignal,
} from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceTags, SqlValue } from './contract.js';
import { label } from './launch.js';
import { mask, maskErrorText } from './redaction.js';
import { createSignalTable, type SignalTableName } from './signal-tables.js';
import { upsert, type Statement } from './statements.js';

export interface SignalSettings {
  readonly tags: SqliteTraceTags;
  readonly secrets: readonly string[];
  readonly homeDir?: string | undefined;
  /** This process's launch, or `null` when the store records none. */
  readonly launchId: string | null;
  readonly now?: () => number;
}

class InvalidSignalError extends TypeError {
  readonly code = 'sqlite_trace_invalid_signal' as const;

  constructor(field: string) {
    super(`Observability signal field ${field} is missing or not a value this store can keep.`);
  }
}

/** Durations, sizes and times: whole and not negative, or unknown. Zero is a value, not unknown. */
function whole(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function fraction(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function needed<T>(value: T | null, field: string): T {
  if (value === null) throw new InvalidSignalError(field);
  return value;
}

function textOf({ secrets, homeDir }: SignalSettings) {
  return (value: unknown): string | null => (typeof value === 'string'
    ? label(maskErrorText({ text: value, secrets, homeDir }), 256) : null);
}

/** A route pattern only: no scheme, host, query or fragment. Home folder hiding is left out here,
 * because a route such as `/users/:id` looks like one. */
function pageOf(value: unknown, { secrets }: SignalSettings): string | null {
  if (typeof value !== 'string') return null;
  const path = value.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0] ?? '';
  return label(mask({ text: path === '' ? '/' : path, secrets }), 256);
}

function known<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return allowed.find(candidate => candidate === value) ?? null;
}

function insert(table: SignalTableName, row: Readonly<Record<string, SqlValue>>): Statement {
  const columns = Object.keys(row);
  return {
    sql: `INSERT INTO ${table} (${columns.map(column => `"${column}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    params: columns.map(column => row[column] as SqlValue),
  };
}

function put(table: SignalTableName, row: Readonly<Record<string, SqlValue>>, key: readonly string[], updateWhere?: string): Statement {
  return upsert({ table, conflictOn: ['app', 'scenario', 'commit', ...key], row, ...(updateWhere === undefined ? {} : { updateWhere }) });
}

type Build<Signal> = (signal: Signal, settings: SignalSettings) => readonly Statement[];

const JOB_STATES = ['queued', 'running', 'succeeded', 'failed', 'canceled', 'interrupted'] as const;

const jobRun: Build<JobRunSignal> = (signal, settings) => {
  const text = textOf(settings);
  return [...createSignalTable('job_runs'), put('job_runs', {
    ...settings.tags, launch_id: settings.launchId,
    job_id: signal.jobId, attempt: needed(whole(signal.attempt), 'attempt'), name: needed(text(signal.name), 'name'),
    queue: text(signal.queue), state: needed(known(signal.state, JOB_STATES), 'state'),
    max_attempts: whole(signal.maxAttempts), enqueued_at: whole(signal.enqueuedAt), started_at: whole(signal.startedAt),
    ended_at: whole(signal.endedAt), error_code: text(signal.errorCode), trace_id: signal.traceId ?? null,
    at: needed(whole(signal.at), 'at'),
  // Reports can arrive out of order; an earlier state never replaces a later one.
  }, ['job_id', 'attempt'], 'excluded.at >= job_runs.at')];
};

const startupStep: Build<AppStartupStepSignal> = (signal, settings) => {
  const text = textOf(settings);
  return [...createSignalTable('startup_steps'), put('startup_steps', {
    ...settings.tags, launch_id: settings.launchId,
    step: needed(text(signal.step), 'step'), name: needed(text(signal.name), 'name'), role: needed(text(signal.role), 'role'),
    started_at: needed(whole(signal.startedAt), 'startedAt'), duration_ms: needed(whole(signal.durationMs), 'durationMs'),
    outcome: needed(known(signal.outcome, ['ready', 'failed', 'skipped'] as const), 'outcome'), error_code: text(signal.errorCode),
  }, ['step', 'name', 'role', 'started_at'])];
};

const freeze: Build<FreezeSignal> = (signal, settings) => {
  const text = textOf(settings);
  return [...createSignalTable('freezes'), insert('freezes', {
    ...settings.tags, launch_id: settings.launchId,
    at: needed(whole(signal.at), 'at'), role: needed(text(signal.role), 'role'), operation: text(signal.operation),
    duration_ms: needed(whole(signal.durationMs), 'durationMs'),
  })];
};

const pagePaint: Build<PagePaintSignal> = (signal, settings) => [...createSignalTable('page_paints'), insert('page_paints', {
  ...settings.tags, launch_id: settings.launchId,
  at: needed(whole(signal.at), 'at'), page: needed(pageOf(signal.page, settings), 'page'),
  first_content_ms: whole(signal.firstContentMs), largest_content_ms: whole(signal.largestContentMs),
  navigation: known(signal.navigation, ['first_load', 'in_app'] as const), first_byte_ms: whole(signal.firstByteMs),
  interaction_delay_ms: whole(signal.interactionDelayMs), layout_shift: fraction(signal.layoutShift),
})];

const resourceSample: Build<ResourceSampleSignal> = (signal, settings) => [
  ...createSignalTable('process_samples'), insert('process_samples', {
    ...settings.tags, launch_id: settings.launchId,
    at: needed(whole(signal.at), 'at'), role: needed(textOf(settings)(signal.role), 'role'), pid: whole(signal.pid),
    rss: whole(signal.rss), heap_used: whole(signal.heapUsed), external: whole(signal.external),
    array_buffers: whole(signal.arrayBuffers), cpu_cores: fraction(signal.cpuCores), machine_load_1: fraction(signal.machineLoad1),
  }),
];

/** Sent again as more is known, so a value not yet known never erases one already stored. */
const runTiming: Build<AiRunTimingSignal> = (signal, settings) => {
  const upsertTiming = insert('run_timings', {
    ...settings.tags, launch_id: settings.launchId, trace_id: signal.traceId, run_id: signal.runId,
    waited_ms: whole(signal.waitedMs), first_reply_ms: whole(signal.firstReplyMs),
    approval_wait_ms: whole(signal.approvalWaitMs), at: (settings.now ?? Date.now)(),
  });
  const keep = ['waited_ms', 'first_reply_ms', 'approval_wait_ms']
    .map(column => `${column} = coalesce(excluded.${column}, run_timings.${column})`).join(', ');
  return [...createSignalTable('run_timings'), {
    sql: `${upsertTiming.sql} ON CONFLICT (app, scenario, "commit", trace_id) DO UPDATE SET ${keep}, at = excluded.at`,
    params: upsertTiming.params,
  }];
};

const runRetry: Build<AiRunRetrySignal> = (signal, settings) => [...createSignalTable('run_retries'), put('run_retries', {
  ...settings.tags, launch_id: settings.launchId, trace_id: signal.traceId, run_id: signal.runId,
  attempt: needed(whole(signal.attempt), 'attempt'), at: needed(whole(signal.at), 'at'),
  error_code: textOf(settings)(signal.errorCode), delay_ms: whole(signal.delayMs),
}, ['trace_id', 'attempt'])];

const runawayWarning: Build<RunawayWarningSignal> = (signal, settings) => {
  // Names are the app's own. No home folder hiding: a route such as `/users/:id` looks like one, and a
  // changed name would not match the warning after a restart.
  const name = (value: unknown): string | null => (typeof value === 'string'
    ? label(mask({ text: value, secrets: settings.secrets }), 256) : null);
  return [...createSignalTable('runaway_warnings'), insert('runaway_warnings', {
    ...settings.tags, launch_id: settings.launchId, at: needed(whole(signal.at), 'at'),
    role: needed(textOf(settings)(signal.role), 'role'),
    state: needed(known(signal.state, ['shown', 'interrupted', 'ended'] as const), 'state'),
    cause: needed(known(signal.cause, ['repeat', 'cpu', 'freezes', 'memory', 'growth'] as const), 'cause'),
    call_kind: name(signal.callKind), name: name(signal.name), since: whole(signal.since),
    value: fraction(signal.value), limit_value: fraction(signal.limit),
    memory_value: known(signal.memoryValue, ['in_use', 'added', 'heap_added'] as const),
  })];
};

/** A crash has its own path (`crashes`), and a kind from a newer sender is not this version's to store. */
type StoredSignal = Exclude<ObservabilitySignal, { kind: 'process_crash' }>;

const BUILDERS: { readonly [Kind in StoredSignal['kind']]: Build<Extract<StoredSignal, { kind: Kind }>> } = {
  job_run: jobRun, startup_step: startupStep, freeze, page_paint: pagePaint, resource_sample: resourceSample,
  ai_run_timing: runTiming, ai_run_retry: runRetry, runaway_warning: runawayWarning,
};

/** Empty for a kind this store does not keep. Throws when a required value is missing. */
export function signalStatements(signal: ObservabilitySignal, settings: SignalSettings): readonly Statement[] {
  if (!Object.hasOwn(BUILDERS, signal.kind)) return [];
  const build = BUILDERS[signal.kind as StoredSignal['kind']] as Build<ObservabilitySignal>;
  return build(signal, settings);
}
