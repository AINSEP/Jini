/**
 * @file Recording fakes of the reporter's ports, for tests in any package: a fake of an interface,
 * never a mock of another package's internals.
 */
import { createAiTraceRecorder, type AiTraceSink } from '../contracts/ai-trace/index.js';
import type { Tracker } from '../contracts/site/diagnostics-observability.js';
import { recordFallback } from '../contracts/observability-module/outcome.js';

import type { IdGenerator } from '../primitives/ids.js';
import type { ErrorReport, ObservabilityPort } from '../contracts/observability.js';
import type { LogDiagnosticRecord, Logger } from '../primitives/logger.js';
import type { Clock } from '../primitives/time.js';
import { createErrorCatalog, type ErrorCatalog } from './catalog.js';
import { createErrorReporter, type ErrorReporter, type ErrorReporterOptions } from './reporter.js';

/** A logger that keeps every call exactly as made, original error objects included. */
export function createRecordingLogger(): { readonly logger: Logger; readonly entries: LogDiagnosticRecord[] } {
  const entries: LogDiagnosticRecord[] = [];
  const write = (level: LogDiagnosticRecord['level']) => (required: { message: string }, optional: { meta?: Record<string, unknown>; error?: unknown } = {}): void => {
    entries.push({ level, message: required.message, ...optional });
  };
  return { logger: { info: write('info'), warn: write('warn'), error: write('error') }, entries };
}

/** A tracker that keeps every report. */
export function createRecordingObservability(): { readonly observability: Pick<ObservabilityPort, 'reportError' | 'trackOperation'>; readonly reports: ErrorReport[] } {
  const reports: ErrorReport[] = [];
  return { observability: {
    reportError: report => { reports.push(report); },
    trackOperation: () => ({ run: fn => fn(), end() {}, traceIds: () => ({ traceId: 'test-trace', spanId: 'test-span' }) }),
  }, reports };
}

/** Hands out the given IDs in order; throws when a test asks for more than it listed. */
export function createSequenceIds(required: { ids: readonly string[] }): IdGenerator {
  let next = 0;
  return {
    newId: () => {
      const id = required.ids[next];
      if (id === undefined) throw new RangeError(`createSequenceIds: the test asked for ID ${next + 1} but listed ${required.ids.length}.`);
      next += 1;
      return id;
    },
  };
}

/** A clock fixed at one instant. */
export function createFixedClock(required: { iso: string }): Clock {
  return { nowMs: () => Date.parse(required.iso) };
}

/** Options of {@link createRecordingReporter}. */
export interface RecordingReporterOptions extends ErrorReporterOptions {
  readonly catalog?: ErrorCatalog;
  readonly versions?: { readonly app: string; readonly jini: string };
}

/**
 * A real reporter over recording ports, for a test that needs to see what an incident wrote.
 * @example const { reporter, entries, reports } = createRecordingReporter({ ids: ['ERR-0000-0000-0000-0001'], iso: '2026-01-01T00:00:00.000Z' });
 */
export function createRecordingReporter(required: { ids: readonly string[]; iso: string }, optional: RecordingReporterOptions = {}): {
  readonly reporter: ErrorReporter; readonly entries: LogDiagnosticRecord[]; readonly reports: ErrorReport[];
} {
  const { logger, entries } = createRecordingLogger();
  const { observability, reports } = createRecordingObservability();
  const { catalog = createErrorCatalog({ sentences: [], scopes: [] }), versions = { app: '0.0.0-test', jini: '0.0.0-test' }, ...reporterOptions } = optional;
  const reporter = createErrorReporter({ ids: createSequenceIds({ ids: required.ids }), clock: createFixedClock({ iso: required.iso }), logger, observability, catalog, versions }, reporterOptions);
  return { reporter, entries, reports };
}

interface FaultTestApp {
  observability: ObservabilityPort;
  aiTraceSink: AiTraceSink;
  tracker(port: ObservabilityPort): Pick<Tracker, 'trace'>;
  /** Run through the host's actual storage, process and request adapters. */
  failQuery(): void | Promise<void>;
  killChild(secret: string): Promise<void>;
  refuseRequest(): Promise<number>;
  fillQueue(): void;
  /** Drain pending writes and return one object per saved record, including raw attributes. */
  read(): Promise<{ records: readonly Record<string, unknown>[]; dropped: number }>;
}

async function original(work: () => Promise<unknown>, expected: unknown) {
  try { await work(); } catch (error) {
    if (Object.is(error, expected)) return;
    throw new Error('Recording replaced the original failure');
  }
  throw new Error('Recording lost a rejection');
}

async function brokenRecorder(app: FaultTestApp) {
  const failure = new Error('application failure');
  let calls = 0;
  const fail = () => { calls++; throw new Error('recorder unavailable'); };
  const tracker = app.tracker({ ...app.observability, trackOperation: fail, reportError: fail });
  const result = await tracker.trace({ name: 'seed.success', run: () => 42 });
  await original(() => tracker.trace({ name: 'seed.failure', run: () => { throw failure; } }), failure);
  if (!calls || result !== 42) throw new Error('Recorder isolation failed');
}

function attempts(aiTraceSink: AiTraceSink) {
  const run = createAiTraceRecorder({ sink: aiTraceSink, agentId: 'seed', runId: 'seed-run' });
  run.start({});
  run.observe({ type: 'error', message: 'busy', failure: { code: 'SEED_BUSY' } });
  run.observe({ type: 'text_delta', delta: 'resumed' });
  run.observe({ type: 'error', message: 'offline', failure: { code: 'SEED_OFFLINE' } });
  run.finish({ outcome: 'failed' });
}

function check(records: readonly Record<string, unknown>[], secret: string) {
  const missing: string[] = [];
  const requireRow = (name: string, fields: Record<string, unknown>, ...details: string[]) => {
    const found = records.some(row => {
      if (!Object.entries(fields).every(([key, value]) => row[key] === value)) return false;
      const text = JSON.stringify(row).replaceAll('\\"', '"');
      return details.every(detail => text.includes(detail));
    });
    if (!found) missing.push(name);
  };
  requireRow('linked cause', { operation: 'seed.throw' }, 'SEED_IO', 'RangeError');
  requireRow('rejection detail', { operation: 'seed.reject' }, 'undefined');
  requireRow('undefined rejection', { name: 'seed.reject', failed: 1, outcome: 'error' });
  requireRow('fast query', { kind: 'db.query', failed: 1 }, 'seed_table', 'sqlite', 'db.sqlite.error_code');
  requireRow('killed child', { kind: 'process', name: 'helper', failed: 1 }, 'signal', 'SIG');
  requireRow('refused request', { kind: 'http.request', outcome: '403', failed: 1 }, '/seed-refusal');
  const attempt = { name: 'provider.attempt', trace_id: 'seed-run' };
  requireRow('recovered attempt', attempt, '"attempt":1', 'SEED_BUSY', '"recovered":1');
  requireRow('last attempt', attempt, '"attempt":2', 'SEED_OFFLINE', '"recovered":0');
  requireRow('terminal cause', { run_id: 'seed-run', error_code: 'SEED_OFFLINE', outcome: 'failed' });
  requireRow('fallback', { operation: 'fallback' }, 'seed.primary', 'seed.backup', 'SEED_UNAVAILABLE', 'SEED_IO');
  if (records.some(row => JSON.stringify(row).includes(secret))) missing.push('secret masking');
  if (missing.length) throw new Error('Observability check failed for ' + missing.join(', '));
}

/** Exercise an isolated app instance. Includes a deliberate queue flood. Never run against production.
 * The reader can project another backend onto the local trace column names. */
export async function verifyObservability(app: FaultTestApp): Promise<void> {
  const secret = 'sk-proj-' + 'seededPrivateValue'.repeat(3);
  const cause = Object.assign(new RangeError('unavailable Authorization: Bearer ' + secret), { code: 'SEED_IO' });
  const error = new Error('seed failure', { cause });
  const tracker = app.tracker(app.observability);
  await original(() => tracker.trace({ name: 'seed.throw', run: () => { throw error; } }), error);
  await original(() => tracker.trace({ name: 'seed.reject', run: () => Promise.reject(undefined) }), undefined);
  await app.failQuery();
  await app.killChild(secret);
  if (await app.refuseRequest() !== 403) throw new Error('Refusal changed');
  attempts(app.aiTraceSink);
  recordFallback({ port: app.observability, wanted: 'seed.primary', used: 'seed.backup', reasonCode: 'SEED_UNAVAILABLE', error });
  await brokenRecorder(app);
  const before = await app.read();
  app.fillQueue();
  const after = await app.read();
  if (after.dropped <= before.dropped) throw new Error('Missing queue loss');
  check([...before.records, ...after.records], secret);
}
