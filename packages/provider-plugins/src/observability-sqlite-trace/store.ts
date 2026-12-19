/**
 * @file The trace file: schema, `PRAGMA user_version` migrations, one serialized write queue and
 * the row mappers both ports share. The plugin owns this file; it is never the application database.
 */
import { orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { appendSerialTask } from '@jini-ai/core/primitives';
import { serializeTraceAccess } from './contract.js';
import type { AiContentCapture, AiTraceEvent, AiTracePayloadSizes } from '@jini-ai/core/contracts/ai-trace';
import type { OpenSqliteTraceDatabase, ResourceSampleRecord, SqliteTraceDatabase, SqliteTraceTags, SpanEnd, SpanStart, TraceErrorRecord } from './contract.js';
import { aiTraceStatement, failureStatement, fillRunModel, turnPayloadStatement } from './ai-trace-rows.js';
import { errorStatement, resourceSampleStatement, spanEndStatement, spanStartStatement } from './observability-rows.js';
import { createResourceSampler, type ResourceSampler, type ResourceSamplerOptions } from './resource-sampler.js';
import { migrate } from './schema.js';
import type { Statement } from './statements.js';

export interface SqliteTraceStore {
  readonly capture: AiContentCapture;
  readonly tags: SqliteTraceTags;
  recordAiTrace(required: { readonly event: AiTraceEvent }): void;
  turnStarted(required: { readonly traceId: string; readonly turnId: string }): void;
  recordSpan(required: SpanStart): void;
  finishSpan(required: SpanEnd): void;
  recordError(required: TraceErrorRecord): void;
  recordResourceSample(required: ResourceSampleRecord): void;
  recordTurnPayload(required: AiTracePayloadSizes): void;
  flush(required: Record<string, never>): Promise<void>;
  close(required: Record<string, never>): Promise<void>;
}

interface DatabaseOptions { open: OpenSqliteTraceDatabase; path: string }
type FailureReporter = (required: { readonly error: unknown }) => void;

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
  return orFallback({ work: () => serializeTraceAccess(db, () => db.close({})), fallback: undefined, step: 'sqlite-trace.close' }, { observe: report });
}

async function openDatabase({ options, report }: { options: DatabaseOptions; report: FailureReporter }): Promise<SqliteTraceDatabase> {
  const db = await options.open({ path: options.path });
  try {
    await serializeTraceAccess(db, () => migrate({ db }));
    return db;
  } catch (error) {
    await closeDatabase({ db, report });
    throw error;
  }
}

function scheduleOpen({ options, report }: { options: DatabaseOptions; report: FailureReporter }): Promise<SqliteTraceDatabase> {
  const chain = migrationChain({ open: options.open });
  const next = chain.pending.then(() => openDatabase({ options, report }));
  chain.pending = next.then(() => undefined, () => undefined);
  return next;
}

function createWriteQueue({ options, report }: { options: DatabaseOptions; report: FailureReporter }) {
  let db: SqliteTraceDatabase | undefined;
  let tail = Promise.resolve();
  let closing: Promise<void> | undefined;
  return {
    write({ create }: { create: () => Statement }): void {
      if (closing) return;
      tail = appendSerialTask({ previous: tail, onError: error => report({ error }), task: async () => {
        const statement = create();
        db ??= await scheduleOpen({ options, report });
        const connection = db;
        await serializeTraceAccess(connection, () => connection.run(statement));
      } });
    },
    flush(_required: Record<string, never>): Promise<void> {
      return tail;
    },
    close(_required: Record<string, never>): Promise<void> {
      closing ??= tail.then(async () => {
        if (db) await closeDatabase({ db, report });
        db = undefined;
      });
      return closing;
    },
  };
}

/** Opens on first use, writes in order through one queue, and closes once. A failed write is reported
 * through `onFailure` and never rejects into a run.
 */
export function createSqliteTraceStore(required: DatabaseOptions & {
  tags: SqliteTraceTags; capture?: AiContentCapture; exactSecrets?: readonly string[];
}, optional: { onFailure?: FailureReporter; resourceSampling?: ResourceSamplerOptions } = {}): SqliteTraceStore {
  const capture = required.capture ?? 'full';
  const secrets = [...(required.exactSecrets ?? [])];
  const settings = { tags: { ...required.tags }, capture, secrets };
  // Diagnostics cannot fail the run.
  const report: FailureReporter = ({ error }) => { orFallbackSync({
    work: () => optional.onFailure?.({ error }), fallback: undefined, step: 'sqlite-trace.onFailure',
  }); };
  const queue = createWriteQueue({ options: required, report });
  const sampler: ResourceSampler | undefined = optional.resourceSampling === undefined ? undefined
    : createResourceSampler({
      ...optional.resourceSampling,
      record: sample => queue.write({ create: () => resourceSampleStatement({ input: sample, settings }) }),
      ...(optional.resourceSampling.onFailure === undefined && optional.onFailure === undefined
        ? {} : { onFailure: optional.resourceSampling.onFailure ?? optional.onFailure }),
    });
  return {
    capture,
    tags: settings.tags,
    recordAiTrace({ event }) {
      queue.write({ create: () => aiTraceStatement({ event, settings }) });
      if (event.kind === 'run_finished' && event.outcome === 'failed' && settings.capture === 'full') {
        const failure = event.error?.failure;
        if (failure) queue.write({ create: () => failureStatement({ event, failure, settings }) });
      }
      if (event.kind === 'model_turn' && typeof event.model === 'string' && event.model.trim()) {
        queue.write({ create: () => fillRunModel({ event, settings }) });
      }
      if (event.kind === 'run_started') sampler?.runStarted({ traceId: event.traceId, runId: event.runId });
      else if (event.kind === 'model_turn') sampler?.turnEnded({ traceId: event.traceId, turnId: event.turnId });
      else if (event.kind === 'run_finished') sampler?.runEnded({ traceId: event.traceId });
    },
    turnStarted: input => sampler?.turnStarted(input),
    recordSpan: input => queue.write({ create: () => spanStartStatement({ input, settings }) }),
    finishSpan: input => queue.write({ create: () => spanEndStatement({ input, settings }) }),
    recordError: input => queue.write({ create: () => errorStatement({ input, settings }) }),
    recordResourceSample: input => queue.write({ create: () => resourceSampleStatement({ input, settings }) }),
    recordTurnPayload: input => queue.write({ create: () => turnPayloadStatement({ payload: input, settings }) }),
    flush: queue.flush,
    close: (required) => { sampler?.stop(); return queue.close(required); },
  };
}
