/** @file The bounded queue between the app's work and the outside service. Recording a signal only
 * adds to an array; sending happens later, one batch at a time, and no failure reaches the app. */
import type { FailureReason } from '@jini-ai/core/contracts/observability';
import type {
  AiExportFields, ExportedRecord, ExportedRecordBase, ObservabilityExportAttempt, ObservabilityExporter,
  ObservabilityExporterFactory, ObservabilityExportSettings, ObservabilityExportStatus, ObservabilityProcessRole,
} from '@jini-ai/core/contracts/observability-module';
import { describeTelemetryFailure } from '../../delivery.js';
import { maskRecordText } from './record-text.js';
import { requireSafeTarget } from './target.js';
import { exponentialBackoffMs } from '@jini-ai/core/primitives';

const QUEUE_LIMIT = 1000;
const BATCH_SIZE = 100;
const SEND_AFTER_MS = 5000;
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 1000;
const SEND_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 2000;
const CLOSED_BEFORE_DELIVERY = 'Export closed before the records could be sent.';

export interface ExportPipelineDependencies {
  readonly exporter: ObservabilityExporterFactory;
  readonly resolveCredential: (ref: string) => Promise<string | undefined>;
  readonly appVersion: string | null;
  readonly role: ObservabilityProcessRole | null;
  readonly exactSecrets?: readonly string[] | undefined;
}

/** What the record builders need from the pipeline. */
export interface ExportSink {
  /** `undefined` while export is off, so that nothing is built. */
  allowed(): AiExportFields | undefined;
  base(at?: number): ExportedRecordBase;
  offer(record: ExportedRecord | undefined, incident?: QueuedIncident, exactSecrets?: readonly string[]): void;
}

export interface ExportPipeline extends ExportSink {
  /** Throws, and changes nothing, when the target or the factory refuses the settings. */
  apply(settings: ObservabilityExportSettings): void;
  status(): readonly ObservabilityExportStatus[];
  /** Keeps why the start-up settings were refused until settings are accepted. */
  refused(reason: string): void;
  close(storeClosing?: Promise<void>): Promise<void>;
}

interface Active {
  readonly exporter: ObservabilityExporter;
  readonly host: string;
  readonly kinds: ReadonlySet<ExportedRecord['kind']>;
  readonly aiFields: AiExportFields;
}

interface QueuedIncident { readonly id: string; readonly synthetic: boolean }
interface QueuedRecord { readonly record: ExportedRecord; readonly incident: QueuedIncident | undefined }

interface State {
  active: Active | undefined;
  providerId: string | undefined;
  queue: QueuedRecord[];
  lastExport: ObservabilityExportAttempt | null;
  dropped: number;
  lastDropAt: number | undefined;
  stillDropping: boolean;
  readonly dropReasons: Map<string, FailureReason>;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The batch now with the service, so that closing can wait for it and count it if it is lost. */
  sending: { readonly done: Promise<void>; readonly outgoing: Outgoing } | undefined;
  retry: { outgoing: Outgoing; readyAt: number } | undefined;
  closing: boolean;
  refusal: string | undefined;
}

interface Outgoing {
  readonly records: readonly ExportedRecord[];
  /** Set once it is in `dropped`: closing and the failed send can both find it lost. */
  counted: boolean;
  retries: number;
}

function countDropped(state: State, count: number, text: string): void {
  if (count === 0) return;
  const lastAt = Date.now();
  state.dropped += count;
  state.lastDropAt = lastAt;
  state.stillDropping = true;
  state.dropReasons.set(text, { text, count: count + (state.dropReasons.get(text)?.count ?? 0), lastAt });
}

function countLost(state: State, outgoing: Outgoing, reason: string): void {
  if (outgoing.counted) return;
  outgoing.counted = true;
  countDropped(state, outgoing.records.length, reason);
}

function failedDeliveryReason({ errorClass, statusCode }: Pick<ObservabilityExportAttempt, 'errorClass' | 'statusCode'>): string {
  if (statusCode !== undefined) return `The collector refused the batch (HTTP ${statusCode}).`;
  if (errorClass === 'TimeoutError') return 'The collector did not accept the batch in time.';
  return 'The batch could not be delivered to the collector.';
}

function within(work: Promise<void>, ms: number, message = 'timed out'): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error(message), { name: 'TimeoutError' })), ms);
    timer.unref?.();
    work.then(
      () => { clearTimeout(timer); resolve(); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

/** Bounds the wait without abandoning the store's own cleanup when it eventually finishes. */
export function waitForStoreClose(work: Promise<void>): Promise<void> {
  return within(work, CLOSE_TIMEOUT_MS, 'The observability store did not finish closing in time.');
}

function retryable(statusCode: number | undefined): boolean {
  return statusCode === undefined || statusCode === 408 || statusCode === 429 || statusCode >= 500;
}

function failedBatch(state: State, active: Active, outgoing: Outgoing, failure: Pick<ObservabilityExportAttempt, 'errorClass' | 'statusCode'>): void {
  // The original destination and consent must still apply when a retry is scheduled.
  if (state.active !== active || state.closing || outgoing.retries >= MAX_RETRIES || !retryable(failure.statusCode)) {
    countLost(state, outgoing, failedDeliveryReason(failure));
    return;
  }
  const readyAt = Date.now() + exponentialBackoffMs({ baseMs: RETRY_DELAY_MS, step: outgoing.retries });
  outgoing.retries++;
  state.retry = { outgoing, readyAt };
}

async function sendBatch(
  state: State, active: Active, outgoing: Outgoing, timeoutMs: number,
): Promise<void> {
  const attempt = { at: new Date().toISOString(), host: active.host };
  try {
    await within((async () => active.exporter.export(outgoing.records))(), timeoutMs);
    if (state.active !== active) return;
    state.lastExport = { outcome: 'ok', ...attempt };
    state.stillDropping = false;
  } catch (error) {
    const failure = describeTelemetryFailure({ error });
    failedBatch(state, active, outgoing, failure);
    // An old transport cannot change the new destination's status.
    if (state.active === active) state.lastExport = { outcome: 'failed', ...attempt, ...failure };
  }
}

function queuedBatch(state: State): Outgoing {
  const retry = state.retry;
  state.retry = undefined;
  return retry?.outgoing ?? {
    records: state.queue.splice(0, BATCH_SIZE).map(entry => entry.record), counted: false, retries: 0,
  };
}

async function sendNext(state: State, active: Active, timeoutMs: number): Promise<void> {
  const outgoing = queuedBatch(state);
  const sending = { done: sendBatch(state, active, outgoing, timeoutMs), outgoing };
  state.sending = sending;
  await sending.done;
  state.sending = undefined;
}

function hasPending(state: State): boolean {
  return state.retry !== undefined || state.queue.length > 0;
}

async function send(state: State): Promise<void> {
  state.timer = undefined;
  const { active } = state;
  if (state.sending !== undefined || active === undefined || !hasPending(state)) return;
  await sendNext(state, active, SEND_TIMEOUT_MS);
  schedule(state);
}

function schedule(state: State): void {
  if (state.closing || state.sending !== undefined || !hasPending(state)) return;
  const full = state.queue.length >= BATCH_SIZE;
  // A full queue can advance a normal flush, but it cannot bypass retry backoff.
  if (state.timer !== undefined && (state.retry !== undefined || !full)) return;
  clearTimeout(state.timer);
  const delay = state.retry === undefined ? (full ? 0 : SEND_AFTER_MS) : Math.max(0, state.retry.readyAt - Date.now());
  state.timer = setTimeout(() => { void send(state); }, delay);
  state.timer.unref?.();
}

/** A real report can replace its summary while the batch is still local. A summary without a
 * replacement goes out on the normal schedule. The incident receipt stays inside this queue. */
function reconcile(queue: QueuedRecord[], entry: QueuedRecord): boolean {
  const incident = entry.incident;
  if (incident === undefined) return false;
  const index = queue.findIndex(queued => queued.incident?.id === incident.id
    && (queued.incident.synthetic || incident.synthetic));
  if (index === -1) return false;
  if (!incident.synthetic) queue[index] = entry;
  return true;
}

function offer(state: State, record: ExportedRecord | undefined, incident: QueuedIncident | undefined,
  exactSecrets: readonly string[],
): void {
  if (record === undefined || !state.active?.kinds.has(record.kind)) return;
  const entry = { record: maskRecordText(record, exactSecrets), incident };
  if (reconcile(state.queue, entry)) return;
  if (state.queue.length >= QUEUE_LIMIT) {
    countDropped(state, 1, 'The export queue was full.');
    return;
  }
  state.queue.push(entry);
  schedule(state);
}

function retire(active: Active | undefined): Promise<void> {
  if (active === undefined) return Promise.resolve();
  return within((async () => active.exporter.shutdown())(), CLOSE_TIMEOUT_MS).catch(() => {});
}

function activate(required: ExportPipelineDependencies, settings: ObservabilityExportSettings): Active | undefined {
  if (!settings.enabled) return undefined;
  const host = requireSafeTarget(settings.target);
  const exporter = required.exporter({ target: settings.target, resolveCredential: required.resolveCredential });
  const { model, toolNames, tokens } = settings.aiFields;
  return { exporter, host, kinds: new Set(settings.kinds), aiFields: { model, toolNames, tokens } };
}

/** Queued records were allowed by the old settings, so a change drops them, and counts them. */
function apply(required: ExportPipelineDependencies, state: State, settings: ObservabilityExportSettings): void {
  const next = activate(required, settings);
  state.refusal = undefined;
  const previous = state.active;
  state.active = next;
  state.providerId = next?.exporter.providerId ?? state.providerId;
  const reason = 'Export settings changed before delivery.';
  countDropped(state, state.queue.length, reason);
  discardRetry(state, reason);
  state.queue = [];
  clearTimeout(state.timer);
  state.timer = undefined;
  void retire(previous);
}

function discardRetry(state: State, reason: string): void {
  if (state.retry === undefined) return;
  countLost(state, state.retry.outgoing, reason);
  state.retry = undefined;
}

/** Waits for the batch already sent, then sends the rest, all inside one time limit. What does not
 * get there is counted as dropped. */
async function flush(state: State, active: Active, deadline: number): Promise<void> {
  const inFlight = state.sending;
  if (inFlight !== undefined) {
    await within(inFlight.done, Math.max(0, deadline - Date.now())).catch(() => { countLost(state, inFlight.outgoing, CLOSED_BEFORE_DELIVERY); });
  }
  while (state.sending === undefined && hasPending(state) && Date.now() < deadline) {
    await sendNext(state, active, deadline - Date.now());
  }
  discardRetry(state, CLOSED_BEFORE_DELIVERY);
  countDropped(state, state.queue.length, CLOSED_BEFORE_DELIVERY);
}

async function close(state: State, storeClosing: Promise<void> | undefined): Promise<void> {
  const { active } = state;
  state.closing = true;
  clearTimeout(state.timer);
  const deadline = Date.now() + CLOSE_TIMEOUT_MS;
  try {
    // Startup and the store's queued writes can still offer committed crash records.
    if (storeClosing !== undefined) await waitForStoreClose(storeClosing);
  } finally {
    if (active !== undefined) await flush(state, active, deadline);
    state.active = undefined;
    state.queue = [];
    await retire(active);
  }
}

function dropFailureOf({ lastDropAt, stillDropping, dropReasons }: State): ObservabilityExportStatus['dropFailure'] {
  if (lastDropAt === undefined) return undefined;
  const reasons = [...dropReasons.values()].sort((left, right) => right.count - left.count || right.lastAt - left.lastAt).slice(0, 3);
  return { lastFailedAt: lastDropAt, stillFailing: stillDropping, reasons };
}

function statusOf(state: State): readonly ObservabilityExportStatus[] {
  const { providerId, active, lastExport, dropped, refusal } = state;
  // Refused settings made no exporter to name, and the status must still say what was wrong.
  if (providerId === undefined && refusal === undefined) return [];
  const dropFailure = dropFailureOf(state);
  return [{
    providerId: providerId ?? 'export', enabled: active !== undefined, lastExport, dropped,
    ...(refusal === undefined ? {} : { refused: refusal }),
    ...(dropFailure === undefined ? {} : { dropFailure }),
  }];
}

/** Starts off. `apply` turns it on. */
export function createExportPipeline(required: ExportPipelineDependencies): ExportPipeline {
  const state: State = {
    active: undefined, providerId: undefined, queue: [], lastExport: null, dropped: 0, timer: undefined, sending: undefined,
    closing: false, retry: undefined, refusal: undefined, lastDropAt: undefined, stillDropping: false, dropReasons: new Map(),
  };
  return {
    allowed: () => state.active?.aiFields,
    base: (at = Date.now()) => ({ at, appVersion: required.appVersion, role: required.role }),
    offer: (record, incident, exactSecrets) => offer(state, record, incident,
      exactSecrets === undefined ? required.exactSecrets ?? [] : [...(required.exactSecrets ?? []), ...exactSecrets]),
    apply: settings => apply(required, state, settings),
    status: () => statusOf(state),
    refused: reason => { state.refusal = reason; },
    close: storeClosing => close(state, storeClosing),
  };
}
