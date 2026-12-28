import { setImmediate } from 'node:timers/promises';
import type { RecordKind } from '@jini-ai/core/contracts/observability-module';
import { defaultTraceRetention } from './configuration.js';
import { applyRecordBudget, installRecords } from './record-storage.js';
import { prepareRecordKinds, recordWriter } from './record-writer.js';
/**
 * @file The trace file: schema, `PRAGMA user_version` migrations, one serialized write queue and
 * the row mappers both ports share. The plugin owns this file; it is never the application database.
 */
import { saveReleaseBaseline } from './version-comparison.js';
import type { TraceObservabilitySource } from './observability-read-context.js';
import type { VersionBaselineRequest } from '@jini-ai/core/contracts/observability-module';
import { randomBytes } from 'node:crypto';
import { loadavg, platform } from 'node:os';
import { orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { serializeTraceAccess } from './contract.js';
import type { AiContentCapture, AiTraceEvent, AiTracePayloadSizes } from '@jini-ai/core/contracts/ai-trace';
import type { TraceClearRequest, TraceClearResult } from '@jini-ai/core/contracts/observability';
import type { ErrorOrigin, FatalCrashReporter, ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import type { OpenSqliteTraceDatabase, ResourceSampleRecord, SqliteTraceDatabase, SqliteTraceTags, SpanEnd, SpanStart, TraceErrorRecord } from './contract.js';
import { aiTraceStatement, fillRunInput, fillRunModel, turnPayloadStatement, type AiTraceRowSettings } from './ai-trace-rows.js';
import { toolFailureStatements } from './tool-failure-rows.js';
import { incidentIdOf, runFailureStatements } from './run-failure-rows.js';
import { resourceSampleStatement, spanDiscardStatement, spanEndStatement, spanStartStatement } from './observability-rows.js';
import { createResourceSampler, type ResourceSampler, type ResourceSamplerOptions } from './resource-sampler.js';
import { createRetentionMaintenance, type TraceRetention } from './retention.js';
import { clearTrace } from './clear.js';
import { crashDirectory, removeCrashFiles } from './crash-files.js';
import { importCrashes, removeCrashRows, type CrashImported } from './crash-import.js';
import { createFatalCrashReporter } from './fatal.js';
import { combineRules, createEvidenceMasking, traceOf, writeEvidence, type TraceOwners } from './withheld-evidence.js';
import { rewriteError, rewriteSpan } from './stored-evidence.js';
import { SAME_TAGS, scopeValues } from './scope.js';
import { errorRecorder } from './error-facts.js';
import { createLocalProductAnalytics } from './product-events.js';
import { createSignalSink } from './signal-sink.js';
import { noticeUnexpectedEnds } from './unexpected-end.js';
import { createLaunchRecorder, currentLaunchId, label, pruneLaunches, type LaunchOptions, type LaunchRecorder } from './launch.js';
import { assertTraceFile, migrate } from './schema.js';
import { createWriteQueue, readStoredLosses } from './write-queue.js';
import { closeHeldSpans, linkingHeldTraces, writeHeldSpans } from './repeat-folding.js';
import type { TraceErrorText } from '@jini-ai/core/errors/group';
import { createTraceIdentifiers } from './identifiers.js';
import { createFailureDiagnostics, SqliteTraceFailure, type SqliteTraceDiagnostic, type SqliteTraceFailureObservability } from './failures.js';

export interface SqliteTraceStore {
  readonly capture: AiContentCapture;
  /** What a saved error keeps: its type and code locations, or also its masked message. */
  readonly errorText: TraceErrorText;
  readonly tags: SqliteTraceTags;
  /** Saves one crash before returning, for a crash handler. Absent for a trace held only in memory. */
  readonly fatal?: FatalCrashReporter;
  /** Takes job runs, start-up steps, freezes, page paints, samples and run timing. */
  readonly signals?: ObservabilitySignalSink;
  readonly productAnalytics: ReturnType<typeof createLocalProductAnalytics>;
  recordAiTrace(required: { readonly event: AiTraceEvent }): void;
  turnStarted(required: { readonly traceId: string; readonly turnId: string }): void;
  recordSpan(required: SpanStart): void;
  finishSpan(required: SpanEnd): void;
  /** Removes a span written at the start of work that turned out to need no record. */
  discardSpan(required: { readonly spanId: string }): void;
  /** Whether the error was admitted to the local queue. */
  recordError(required: TraceErrorRecord): boolean;
  recordResourceSample(required: ResourceSampleRecord): void;
  recordTurnPayload(required: AiTracePayloadSizes): void;
  droppedWrites(required: Record<string, never>): number;
  /** Counts one record lost before it could be offered to the store. */
  countLost(required: { error?: unknown }): void;
  /** The losses written in the file, so those of earlier runs are included. */
  storedLosses(required: Record<string, never>): Promise<number>;
  flush(required: Record<string, never>): Promise<void>;
  /** Removes rows, all or those from before a time, and makes their space reusable. Writes may continue.
   * Rejects when the file cannot be opened or written, or the store is closed. */
  clear(required: TraceClearRequest): Promise<TraceClearResult>;
  close(required: Record<string, never>): Promise<void>;
}

interface DatabaseOptions { open: OpenSqliteTraceDatabase; path: string; retention?: TraceRetention; recordingSettings?: (() => TraceRetention & { captureUntil: number }) | undefined }
type FailureReporter = (required: SqliteTraceDiagnostic) => void;

// A synchronous driver can wait for locks while another connection's migration awaits a microtask.
// The serializer is owned by the host-supplied `open` driver, not by the module: the ai_trace and
// observability providers of one host share one driver and one trace file, so they must share one
// chain, while two hosts with their own drivers never wait on each other. A WeakMap lets a driver
// that is dropped take its chain with it.
const migrationChains = new WeakMap<OpenSqliteTraceDatabase, { pending: Promise<void> }>();

function migrationChain({ open }: { open: OpenSqliteTraceDatabase }): { pending: Promise<void> } {
  let chain = migrationChains.get(open);
  if (!chain) { chain = { pending: Promise.resolve() }; migrationChains.set(open, chain); }
  return chain;
}

function closeDatabase({ db, report }: { db: SqliteTraceDatabase; report: FailureReporter }): Promise<void> {
  return orFallback({ work: () => serializeTraceAccess(db, () => db.close({})), fallback: undefined, step: 'sqlite-trace.close' }, { observe: ({ error }) => report({ error: new SqliteTraceFailure('close', error) }) });
}

/** A launch that cannot be recorded leaves tracing itself working. */
async function attachLaunch(db: SqliteTraceDatabase, launch: LaunchRecorder, report: FailureReporter): Promise<void> {
  try {
    await launch.attach(db);
  } catch (error) {
    report({ error: new SqliteTraceFailure('launch', error) });
  }
}

/** A crash that cannot be imported keeps its file and leaves tracing itself working. */
async function importWaiting(db: SqliteTraceDatabase, { path, report, imported, countLost }: {
  path: string; report: FailureReporter; imported: CrashImported | undefined; countLost: () => void;
}): Promise<void> {
  const directory = crashDirectory(path);
  if (directory === undefined) return;
  try {
    await importCrashes({
      db, directory, imported,
      report: ({ error }) => report({ error: new SqliteTraceFailure('crash', error) }),
      damaged: ({ error }) => { countLost(); report({ error }); },
    });
  } catch (error) {
    report({ error: new SqliteTraceFailure('crash', error) });
  }
}

/** Clears the crashes still waiting beside the file, then the rows. */
function clearEverything(db: SqliteTraceDatabase, { request, path, report, keepGoing }: {
  request: TraceClearRequest; path: string; report: FailureReporter; keepGoing: () => boolean;
}): Promise<TraceClearResult> {
  const directory = crashDirectory(path);
  return clearTrace(db, request, report, () => {
    if (directory === undefined) return;
    removeCrashFiles(directory, request.before, ({ error }) => report({ error: new SqliteTraceFailure('clear', error) }));
  }, keepGoing);
}

/** What retention removes by age besides the recorded rows. */
async function agePrune(db: SqliteTraceDatabase, required: { before: number; keepGoing: () => boolean }): Promise<number> {
  // Signal tables already participate in the main age and space pass.
  const crashes = await removeCrashRows(db, required.before, required.keepGoing);
  return crashes + await pruneLaunches(db, required);
}

/** The launch a crash is filed under when its report names none. */
function crashLaunch(launch: LaunchOptions | undefined) {
  return launch === undefined ? undefined : { launchId: currentLaunchId(), appVersion: label(launch.appVersion, 64) };
}

/** A notice that fails is tried again at the next open and leaves tracing itself working. */
async function noticeEnds(db: SqliteTraceDatabase, { tags, report, imported }: {
  tags: SqliteTraceTags; report: FailureReporter; imported: CrashImported | undefined;
}): Promise<void> {
  const failed = ({ error }: { error: unknown }) => report({ error: new SqliteTraceFailure('crash', error) });
  try {
    await noticeUnexpectedEnds({ db, tags, imported, report: failed });
  } catch (error) {
    failed({ error });
  }
}

async function openDatabase({ options, report, launch, imported, countLost, kinds, refused }: {
  options: DatabaseOptions; report: FailureReporter; launch: LaunchRecorder | undefined; imported: CrashImported | undefined;
  countLost: () => void;
  kinds: readonly RecordKind[];
  refused: Set<string>;
}): Promise<SqliteTraceDatabase> {
  const db = await connectDatabase(options);
  try {
    await serializeTraceAccess(db, async () => {
      // A host may have named its application database. Refuse it before the first write.
      await assertTraceFile({ db });
      // SQLite can enable incremental page reclamation before the first table is written.
      if (options.retention !== undefined) await db.exec({ sql: 'PRAGMA auto_vacuum = INCREMENTAL' });
      await migrate({ db, retentionAge: options.retention?.maxAgeMs });
      if (kinds.length > 0) {
        const maxBytes = recordBudget(options);
        // A kind whose stored meaning differs stops alone; recording and the other kinds carry on.
        for (const [name, error] of await installRecords(db, kinds, maxBytes)) {
          refused.add(name);
          report({ error });
        }
        await applyRecordBudget(db, maxBytes, setImmediate);
      }
      if (launch !== undefined) await attachLaunch(db, launch, report);
      // Before the first batch, so a crash is visible as soon as anything else is.
      await importWaiting(db, { path: options.path, report, imported, countLost });
      // After the import, so a launch that did save its crash is not counted again.
      if (launch !== undefined) await noticeEnds(db, { tags: launch.tags, report, imported });
    });
    return db;
  } catch (error) {
    await closeDatabase({ db, report });
    throw new SqliteTraceFailure('migration', error, true);
  }
}

async function connectDatabase(options: DatabaseOptions): Promise<SqliteTraceDatabase> {
  try {
    return await options.open({ path: options.path });
  } catch (error) {
    throw new SqliteTraceFailure('open', error, true);
  }
}

function schedule<T>(open: OpenSqliteTraceDatabase, work: () => Promise<T>): Promise<T> {
  const chain = migrationChain({ open });
  const next = chain.pending.then(work);
  chain.pending = next.then(() => undefined, () => undefined);
  return next;
}

const PAYLOAD_COUNTERS = ['rawFrames', 'rawBytes', 'eventsJsonBytes'] as const;

class InvalidTracePayloadSize extends RangeError {
  readonly code = 'INVALID_TRACE_PAYLOAD_SIZE';
}

function hasPayloadMeasurements(input: AiTracePayloadSizes, report: FailureReporter): boolean {
  let measured = false;
  for (const field of PAYLOAD_COUNTERS) {
    const value = input[field];
    // Omitted counters preserve stored values, while an explicit null clears them.
    if (value === undefined) continue;
    if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
      // Reject the whole report before it can roll back neighboring writes in SQLite.
      report({ error: new InvalidTracePayloadSize(field + ' must be a non-negative safe integer or null') });
      return false;
    }
    measured = true;
  }
  return measured;
}

/** A row that arrives with the "no ID" value gets one of its own, so it does not replace the last such row. */
function ownErrorId(input: TraceErrorRecord): TraceErrorRecord {
  if (input.errorId !== UNAVAILABLE_ERROR_ID) return input;
  return { ...input, errorId: mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') }) };
}

function admitIdentifiers(report: FailureReporter, countLost: () => void) {
  return <Input, Result>(normalize: (input: Input) => Input, write: (input: Input) => Result) => (input: Input) => {
    // Validate before batching so an invalid identity cannot roll back unrelated records.
    const normalized = orFallbackSync({
      work: () => normalize(input), fallback: undefined, step: 'sqlite-trace.identifiers',
    }, { observe: ({ error }) => { countLost(); report({ error }); } });
    if (normalized !== undefined) return write(normalized);
  };
}

/** No sampler unless the host asks for one; its failures go to the store's reporter unless it has its own. */
function openSampler(sampling: ResourceSamplerOptions | undefined, { record, onFailure }: {
  record: Parameters<typeof createResourceSampler>[0]['record']; onFailure: FailureReporter | undefined;
}): ResourceSampler | undefined {
  if (sampling === undefined) return undefined;
  const reporter = sampling.onFailure ?? onFailure;
  return createResourceSampler({
    ...sampling, record,
    readMachineLoad1: sampling.readMachineLoad1 ?? (() => platform() === 'win32' ? undefined : loadavg()[0]),
    ...(reporter === undefined ? {} : { onFailure: reporter }),
  });
}

interface AiRecording {
  queue: ReturnType<typeof createWriteQueue>; settings: AiTraceRowSettings & { launchId: string | null }; sampler: ResourceSampler | undefined;
  evidence: ReturnType<typeof createEvidenceMasking>;
}

async function saveRunFailure(db: SqliteTraceDatabase, cache: TraceOwners, input: {
  event: Extract<AiTraceEvent, { kind: 'run_finished' }>; settings: AiRecording['settings']; evidence: AiRecording['evidence'];
}) {
  const { event, settings, evidence } = input;
  const id = incidentIdOf(event);
  const [prior] = id === undefined ? [] : await db.query({
    sql: `SELECT rowid, * FROM errors WHERE ${SAME_TAGS} AND error_id = ? AND synthetic = 0 AND provisional IS NOT 1`,
    params: [...scopeValues(settings.tags), id],
  });
  const destination = await evidence.rule(db, cache, event.traceId);
  const oldTrace = traceOf(prior);
  const previous = oldTrace === event.traceId ? undefined : await evidence.rule(db, cache, oldTrace);
  const rule = combineRules(destination, previous);
  // Relinking an incident also moves text written under its former trace's policy.
  if (prior && oldTrace !== event.traceId && rule !== undefined) await rewriteError(db, prior, rule);
  await writeEvidence(db, runFailureStatements({ event, settings, rule }), rule);
}

/** Writes one AI event's rows, then tells the sampler about the run boundary it marks. */
function aiEventRecorder({ queue, settings: defaults, sampler, evidence }: AiRecording) {
  return (event: AiTraceEvent): void => {
    const admittedCapture = defaults.capture;
    queue.writeRecord(async (db, cache) => {
      // A queued event may outlive its capture window. Both admission and commit must allow text.
      const settings = { ...defaults, capture: admittedCapture === 'full' ? defaults.capture : admittedCapture };
      const rule = await evidence.rule(db, cache, event.traceId);
      const row = aiTraceStatement({ event, settings });
      // A model turn and its inferred run metadata must be admitted and committed together.
      const statements = [row];
      if (event.kind === 'model_turn') {
        if (typeof event.model === 'string' && event.model.trim()) statements.push(fillRunModel({ event, settings }));
        if (event.input !== null) statements.push(fillRunInput({ event, settings }));
      }
      const toolIncident = event.kind === 'tool_call' ? toolFailureStatements({ event, settings }) : [];
      await writeEvidence(db, [...statements, ...toolIncident], rule);
      // A failed run is also an error, listed beside the ones hosts report.
      if (event.kind === 'run_finished' && event.outcome === 'failed') {
        await saveRunFailure(db, cache, { event, settings, evidence });
      }
    });
    // Sampler context is already normalized by admission and is passed directly to its row writer.
    if (event.kind === 'run_started') sampler?.runStarted({ traceId: event.traceId, runId: event.runId });
    else if (event.kind === 'model_turn') sampler?.turnEnded({ traceId: event.traceId, turnId: event.turnId });
    else if (event.kind === 'run_finished') sampler?.runEnded({ traceId: event.traceId });
  };
}

async function protectedSpanStart(db: SqliteTraceDatabase, cache: TraceOwners, input: SpanStart,
  settings: Parameters<typeof spanStartStatement>[0]['settings'], evidence: ReturnType<typeof createEvidenceMasking>,
) {
  // A completed external span can only insert, so evidence on an existing row must stay untouched.
  if (input.completion !== undefined) {
    return writeEvidence(db, [spanStartStatement({ input, settings })], await evidence.rule(db, cache, input.traceId));
  }
  const [prior] = await db.query({
    sql: `SELECT rowid, trace_id FROM spans WHERE ${SAME_TAGS} AND span_id = ?`,
    params: [...scopeValues(settings.tags), input.spanId],
  });
  const oldTrace = traceOf(prior);
  const requested = await evidence.rule(db, cache, input.traceId);
  const previous = oldTrace === input.traceId ? undefined : await evidence.rule(db, cache, oldTrace);
  const rule = combineRules(requested, previous);
  // A span upsert can change traces but leaves the text from its end in place.
  if (prior && oldTrace !== input.traceId && rule !== undefined) await rewriteSpan(db, prior, rule);
  await writeEvidence(db, [spanStartStatement({ input, settings })], rule);
}

/** The store's span half: the start of a span, its end, and taking back one not worth keeping. */
function spanPorts({ queue, settings, ids, admit, evidence }: {
  queue: ReturnType<typeof createWriteQueue>; settings: Parameters<typeof spanStartStatement>[0]['settings'];
  ids: ReturnType<typeof createTraceIdentifiers>; admit: ReturnType<typeof admitIdentifiers>;
  evidence: ReturnType<typeof createEvidenceMasking>;
}): Pick<SqliteTraceStore, 'recordSpan' | 'finishSpan' | 'discardSpan'> {
  return {
    recordSpan: admit(ids.span, input => queue.writeRecord((db, cache) =>
      protectedSpanStart(db, cache, input, settings, evidence))),
    finishSpan: admit(ids.spanEnd, input => queue.writeRecord(async (db, cache) => {
      // Span ends name only the span. Read its trace after earlier writes in this batch have landed.
      const [span] = await db.query({
        sql: `SELECT trace_id FROM spans WHERE ${SAME_TAGS} AND span_id = ?`,
        params: [...scopeValues(settings.tags), input.spanId],
      });
      const rule = await evidence.rule(db, cache, traceOf(span));
      await writeEvidence(db, [spanEndStatement({ input, settings })], rule);
    })),
    discardSpan: admit(ids.spanRef, input => queue.write(() => spanDiscardStatement({ input, settings }))),
  };
}

/** The store's AI-run half: events, turn starts and the payload sizes reported for a turn. */
function aiRecordingPorts({ queue, settings, sampler, ids, admit, report, evidence }: AiRecording & {
  ids: ReturnType<typeof createTraceIdentifiers>; admit: ReturnType<typeof admitIdentifiers>; report: FailureReporter;
}): Pick<LocalTraceStore, 'recordAiTrace' | 'recordAiFailure' | 'turnStarted' | 'recordTurnPayload'> {
  const recordEvent = admit(ids.event, aiEventRecorder({ queue, settings, sampler, evidence }));
  return {
    recordAiTrace: ({ event }) => recordEvent(event),
    recordAiFailure: admit(ids.event, event => {
      if (event.kind === 'run_finished' && event.outcome === 'failed') {
        queue.writeRecord((db, cache) => saveRunFailure(db, cache, { event, settings, evidence }), true);
      }
    }),
    turnStarted: admit(ids.turn<{ traceId: string; turnId: string }>, input => sampler?.turnStarted(input)),
    recordTurnPayload: admit(ids.turn<AiTracePayloadSizes>, input => {
      // An IDs-only report has no SQL assignments to enqueue.
      if (hasPayloadMeasurements(input, report)) queue.writeRecord(async (db, cache) => {
        const rule = await evidence.rule(db, cache, input.traceId);
        await writeEvidence(db, [turnPayloadStatement({ payload: input, settings })], rule);
      });
    }),
  };
}

function sampleRecorder({ queue, settings, evidence }: Pick<AiRecording, 'queue' | 'evidence'> & {
  settings: Parameters<typeof resourceSampleStatement>[0]['settings'];
}) {
  return (input: ResourceSampleRecord) => queue.writeRecord(async (db, cache) => {
    const rule = await evidence.rule(db, cache, input.traceId);
    await writeEvidence(db, [resourceSampleStatement({ input, settings })], rule);
  });
}

/** A saved error has to say what went wrong, so a host that chooses nothing keeps the masked message.
 * `capture` decides about prompts and replies only. */
function appliedErrorText({ errorText }: { errorText: TraceErrorText | undefined }): TraceErrorText {
  return errorText ?? 'redacted';
}

type StoreExtras = {
  onFailure?: FailureReporter;
  resourceSampling?: ResourceSamplerOptions;
  failureObservability?: SqliteTraceFailureObservability;
  /** Records this process start and stamps each new row with it. Opens the file straight away. */
  launch?: LaunchOptions | undefined;
  /** Told once for each crash brought in from its waiting file. */
  onCrashImported?: CrashImported | undefined;
};

type LocalTraceStore = SqliteTraceStore & {
  readonly records?: ReturnType<typeof recordWriter>;
  /** Saves just the error and its grouping evidence, without a trace row. */
  recordAiFailure(event: Extract<AiTraceEvent, { kind: 'run_finished' }>): void;
  readonly signals: ObservabilitySignalSink; readonly samplesResources?: true;
  /** Opens the file now rather than with the first write; rejects when it cannot. */
  open(): Promise<void>;
  /** Whether the file has been opened. */
  opened(): boolean;
  saveVersionBaseline(source: TraceObservabilitySource, request: VersionBaselineRequest): Promise<{ savedAt: number }>;
};

function lostRecord(queue: ReturnType<typeof createWriteQueue>, report: FailureReporter): SqliteTraceStore['countLost'] {
  return ({ error }) => {
    queue.countLost();
    if (error === undefined) return;
    const failure = orFallbackSync({
      work: () => new SqliteTraceFailure('record', error, true),
      fallback: undefined, step: 'sqlite-trace.record',
    });
    report({ error: failure ?? new SqliteTraceFailure('record', undefined, true) });
  };
}

/** The store's clear and close. Both first write what a port still holds in memory, so a clear treats
 * those rows like any other and a close does not lose them. */
function endingPorts({ queue, sampler, launch, path, report, recordDrops }: Pick<AiRecording, 'queue' | 'sampler'> & {
  launch: LaunchRecorder | undefined; path: string; report: FailureReporter; recordDrops: ReturnType<typeof recordWriter>['drops'] | undefined;
}): Pick<SqliteTraceStore, 'clear' | 'close'> {
  let closing = false;
  const close = (): Promise<void> => {
    closing = true;
    sampler?.stop();
    closeHeldSpans({ close });
    // Queued before the queue closes, so the drain writes it last.
    launch?.stop(queue.write);
    return queue.close();
  };
  return {
    clear: request => {
      writeHeldSpans({ close });
      return queue.use(async db => {
        const result = await clearEverything(db, { request, path, report, keepGoing: () => !closing });
        // Only a full clear resets diagnostics, as with the built-in drop counter.
        if (request.before === undefined) recordDrops?.clear();
        return result;
      }, request.before === undefined);
    },
    close,
  };
}

/** Opens on first use, writes in order through one queue, and closes once. A failed write is reported
 * through `onFailure` and never rejects into a run.
 */
function recordBudget(options: DatabaseOptions): number {
  return options.recordingSettings?.().maxBytes ?? options.retention?.maxBytes ?? defaultTraceRetention.maxBytes;
}

function activeCapture(required: Pick<DatabaseOptions, 'recordingSettings'> & { capture?: AiContentCapture }): AiContentCapture {
  // A configured window wins over a static setting and expires on wall time without a timer.
  if (required.recordingSettings) return required.recordingSettings().captureUntil > Date.now() ? 'full' : 'metadata';
  return required.capture ?? 'metadata';
}

function localWriteQueue(required: DatabaseOptions & { tags: SqliteTraceTags }, {
  optional, report, shutdown, launch, kinds, refused,
}: {
  optional: StoreExtras; report: FailureReporter; shutdown: () => void; launch: LaunchRecorder | undefined; kinds: readonly RecordKind[];
  refused: Set<string>;
}) {
  const maintenance = required.retention === undefined ? undefined : createRetentionMaintenance({
    tags: required.tags, retention: required.recordingSettings ?? (() => required.retention!),
    // A write only makes room for itself, so a size limit lowered while running is finished here.
    pruneFirst: kinds.length === 0 ? undefined
      : (db, { keepGoing }) => applyRecordBudget(db, recordBudget(required), setImmediate, keepGoing),
    alsoPrune: agePrune,
    serialize: work => schedule(required.open, work), report,
  });
  const queue = createWriteQueue({
    connect: (): Promise<SqliteTraceDatabase> => schedule(required.open, () => openDatabase({
      options: required, report, launch, imported: optional.onCrashImported, countLost: queue.countLost, kinds, refused,
    })),
    serialize: work => schedule(required.open, work),
    afterCommit: db => maintenance?.start(db),
    close: async db => {
      await maintenance?.stop();
      await closeDatabase({ db, report });
    },
    report,
    shutdown,
  });
  return { queue, maintenance };
}

type StoreOptions = DatabaseOptions & {
  tags: SqliteTraceTags; capture?: AiContentCapture; exactSecrets?: readonly string[];
  recordAiCost?: boolean | undefined;
  recordKinds?: readonly RecordKind[] | undefined;
  /** What a saved error keeps, whatever `capture` is. Absent is `'redacted'`: the masked message and
   * stack. `'type'` keeps the type, code and location only. */
  errorText?: TraceErrorText | undefined;
  /** The user's home folder, hidden in stored error messages and stacks. */
  homeDir?: string | undefined;
  /** The application's own folder. A saved crash keeps code locations relative to it, and only file
   * names for code outside it. */
  appRoot?: string | undefined;
  /** Errors from these origins arrive with no usable code locations, so they group by operation. */
  minifiedOrigins?: readonly ErrorOrigin[] | undefined;
};

function recordingMetadata(required: StoreOptions, launchOptions: StoreExtras['launch']) {
  const capture = () => activeCapture(required);
  const secrets = [...(required.exactSecrets ?? [])];
  const errorText = appliedErrorText({ errorText: required.errorText });
  const settings = { tags: { ...required.tags }, capture: capture(), errorText, secrets,
    homeDir: required.homeDir, recordAiCost: required.recordAiCost === true };
  const launch = launchOptions === undefined ? undefined : createLaunchRecorder({ tags: settings.tags }, launchOptions);
  const launchId = launchOptions === undefined ? null : currentLaunchId();
  const signalSettings = { ...settings, launchId, get capture() { return capture(); } };
  const factSettings = { ...signalSettings, appRoot: required.appRoot, minifiedOrigins: required.minifiedOrigins };
  return { settings, signalSettings, factSettings, launch, launchId, version: launchOptions?.appVersion ?? null };
}

/** Opens on first use and serializes writes through one queue. Recording failures stay in diagnostics. */
export function createSqliteTraceStore(required: StoreOptions, optional: StoreExtras = {}): LocalTraceStore {
  const kinds = prepareRecordKinds(required.recordKinds ?? []);
  const { settings, signalSettings, factSettings, launch, launchId, version } = recordingMetadata(required, optional.launch);
  const { report, shutdown } = createFailureDiagnostics(optional.onFailure, optional.failureObservability);
  const ids = createTraceIdentifiers(settings);
  const evidence = createEvidenceMasking(settings.tags);
  const refused = new Set<string>();
  const { queue, maintenance } = localWriteQueue(required, { optional, report, shutdown, launch, kinds, refused });
  const admit = admitIdentifiers(report, queue.countLost);
  const recordSample = sampleRecorder({ queue, settings, evidence });
  const sampler = openSampler(optional.resourceSampling, {
    record: recordSample, onFailure: optional.onFailure,
  });
  const writeError = admit((input: TraceErrorRecord) => ids.error(ownErrorId(input)),
    errorRecorder({ queue, settings, factSettings, evidence }));
  launch?.start(queue.write);
  const fatal = createFatalCrashReporter({
    ...settings, path: required.path, appRoot: required.appRoot, launch: crashLaunch(optional.launch),
  });
  const signals = createSignalSink({
    queue, settings: signalSettings, normalize: ids.signal, evidence, report, imported: optional.onCrashImported,
    crash: { ...settings, appRoot: required.appRoot, launch: crashLaunch(optional.launch) },
  });
  const records = kinds.length ? recordWriter({ queue, evidence, tags: settings.tags, secrets: settings.secrets, launchId,
    version, kinds, refused, maxBytes: () => recordBudget(required) }) : undefined;
  const local: LocalTraceStore = {
    ...(records === undefined ? {} : { records }),
    ...(fatal === undefined ? {} : { fatal }),
    signals,
    productAnalytics: createLocalProductAnalytics({ queue, tags: settings.tags, launchId }),
    ...(sampler === undefined ? {} : { samplesResources: true as const }),
    get capture() { return signalSettings.capture; },
    errorText: settings.errorText,
    tags: settings.tags,
    ...aiRecordingPorts({ queue, settings: signalSettings, sampler, ids, admit, report, evidence }),
    ...spanPorts({ queue, settings, ids, admit, evidence }),
    recordError: input => writeError(input) ?? false,
    recordResourceSample: admit(ids.sample, recordSample),
    flush: queue.flush,
    droppedWrites: queue.droppedWrites,
    countLost: lostRecord(queue, report),
    storedLosses: () => queue.use(readStoredLosses),
    // A quiet store still needs to age out its history. Start maintenance outside the queue's
    // serialization scope because maintenance acquires that same scope.
    open: async () => {
      const db = await queue.use(async db => db);
      await maintenance?.start(db);
    },
    opened: queue.opened,
    saveVersionBaseline: (source, request) => saveReleaseBaseline(source, request, queue.use),
    ...endingPorts({ queue, sampler, launch, path: required.path, report, recordDrops: records?.drops }),
  };
  return linkingHeldTraces({ store: local, open: required.open });
}
