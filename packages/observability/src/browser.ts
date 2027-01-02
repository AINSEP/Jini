import { readTrackerValue } from '@jini-ai/core/errors/idioms';
import { isLoopbackHostname } from '@jini-ai/core/net';
import type { FinishedOperation, ObservabilityPort, OperationAttributes, OperationTrackingInput, OperationTrackingOutcome, ErrorReport, MetricInput, MetricOptions, RequestTrackingInput, RequestTrackingOutcome, RequestTrackingOptions, AgentRunTrackingInput, AgentRunTrackingOptions, AgentRunTrackingOutcome, DbQueryTrackingInput, DbQueryTrackingOutcome, OutboundCallTrackingInput, OutboundCallTrackingOutcome } from '@jini-ai/core/contracts/observability';
import type { PagePaintSignal } from '@jini-ai/core/contracts/observability-module';
import { errorChain, redactSecrets } from '@jini-ai/core/redaction';
import type { BrowserActivity, BrowserActivityStep } from './browser-activity.js';
import { browserAttributes } from './browser-attributes.js';
import { browserErrorOf, type BrowserError } from './browser-error.js';
import { errorProperty } from './local-error.js';
import { errorType, redactLabel } from './otel.js';

import { browserObservabilityBatchBytes, browserObservabilityBatchSize } from '@jini-ai/core/contracts/observability';

export { browserObservabilityBatchBytes, browserObservabilityBatchSize };
const queueCapacity = browserObservabilityBatchSize * 4;
type Payload = { json: string; bytes: number };
type QueuedEvent = { priority: boolean; errorKey?: string; payload?: Payload; ready?: Promise<void> };

/** The part of the page the port watches, so queued events leave before the page goes away. */
export interface BrowserPage {
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
  document?: { visibilityState: string };
}

/** When the work ran and how long it took, measured in the page: `startedAt` is epoch milliseconds,
 * `durationMs` comes from the monotonic clock. */
export type BrowserTiming = { startedAt: number; durationMs: number };

export type BrowserObservabilityEvent =
  | { type: 'operation'; input: OperationTrackingInput; outcome: OperationTrackingOutcome; timing: BrowserTiming }
  | { type: 'request'; input: RequestTrackingInput; outcome: RequestTrackingOutcome; requestId?: string; timing: BrowserTiming }
  | { type: 'db'; input: DbQueryTrackingInput; outcome: Omit<DbQueryTrackingOutcome, 'error'> & { error?: string }; timing: BrowserTiming }
  | { type: 'outbound'; input: OutboundCallTrackingInput; spanContext?: string; outcome: Omit<OutboundCallTrackingOutcome, 'error'> & { error?: string; reason?: string }; timing: BrowserTiming }
  | { type: 'agent'; input: AgentRunTrackingInput; options: Pick<AgentRunTrackingOptions, 'traceparent' | 'agentName'>; outcome: Omit<AgentRunTrackingOutcome, 'error'> & { error?: string }; timing: BrowserTiming }
  | { type: 'finished'; input: Pick<FinishedOperation, 'kind' | 'name' | 'attributes' | 'traceparent'>; outcome: Pick<FinishedOperation, 'outcome' | 'failed'>; timing: BrowserTiming }
  | { type: 'error'; error: BrowserError; activity?: readonly BrowserActivityStep[]; context: Omit<ErrorReport['context'], 'exactSecrets'> }
  | { type: 'metric'; input: MetricInput; options: MetricOptions }
  | { type: 'page_paint'; paint: Omit<PagePaintSignal, 'kind' | 'at'> };

function outboundFailed({ statusCode, error }: { statusCode?: number | undefined; error?: string }): boolean {
  return error !== undefined || (statusCode ?? 0) >= 400;
}

function priorityEvent(event: BrowserObservabilityEvent): boolean {
  switch (event.type) {
    case 'error': return event.context.level !== 'warning';
    case 'finished':
    case 'operation': return event.outcome.failed;
    case 'agent': return ['failed', 'interrupted'].includes(event.outcome.status);
    case 'request': return event.outcome.failed ?? event.outcome.statusCode >= 500;
    case 'db': return event.outcome.error !== undefined;
    case 'outbound': return outboundFailed(event.outcome);
    default: return false;
  }
}

/** Prefer losing a repeat to losing the only report of a different failure. */
function evictionIndex(queue: QueuedEvent[], incoming: QueuedEvent): number {
  const seen = new Set([incoming.errorKey]);
  let oldest = 0;
  for (let i = queue.length - 1; i >= 0; i--) {
    const key = queue[i]!.errorKey;
    if (key === undefined) continue;
    if (seen.has(key)) oldest = i;
    seen.add(key);
  }
  return oldest;
}

/** Maintain FIFO within each priority. A routine event cannot displace a failure. */
function insertEvent(queue: QueuedEvent[], item: QueuedEvent): 'inserted' | 'evicted' | 'dropped' {
  let firstRoutine = queue.findIndex(event => !event.priority);
  if (firstRoutine < 0) firstRoutine = queue.length;
  const full = queue.length >= queueCapacity;
  if (full && firstRoutine === queue.length && !item.priority) return 'dropped';
  if (full) {
    // Routine events are the first candidates for eviction.
    // Drop the oldest, not the newest event when capacity is exhausted, preserving queued events in order:
    // the newest ones describe what is happening now.
    if (firstRoutine === queue.length) {
      queue.splice(evictionIndex(queue, item), 1);
      firstRoutine--;
    } else {
      queue.splice(firstRoutine, 1);
    }
  }
  if (item.priority) queue.splice(firstRoutine, 0, item);
  else queue.push(item);
  return full ? 'evicted' : 'inserted';
}

/** The next batch of at most `maxBytes`, removed from the queue; undefined when nothing fits. */
function takeBatch(queue: QueuedEvent[], maxBytes: number = browserObservabilityBatchBytes): { body: string; count: number } | undefined {
  let count = 0;
  let bytes = 2;
  for (const event of queue) {
    if (event.payload === undefined) break;
    const next = bytes + event.payload.bytes + (count === 0 ? 0 : 1);
    // Leave events that fit on their own in the queue for the next batch.
    if (count === browserObservabilityBatchSize || next > maxBytes) break;
    count++;
    bytes = next;
  }
  return count === 0 ? undefined : { body: '[' + queue.splice(0, count).map(event => event.payload!.json).join(',') + ']', count };
}

function createBrowserDelivery(path: string, send: typeof fetch, ready: (event: BrowserObservabilityEvent) => Promise<void> | undefined) {
  const queue: QueuedEvent[] = [];
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let dropped = 0;
  let announced = 0;
  async function post({ body, count }: { body: string; count: number }, extra: Pick<RequestInit, 'keepalive'> = {}): Promise<void> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    // Claimed while in flight, so that batches sent together do not both announce the same losses.
    const announcing = dropped - announced;
    if (announcing > 0) headers['x-jini-observability-dropped'] = String(announcing);
    announced = dropped;
    try {
      const response = await send(path, { method: 'POST', headers, body, credentials: 'same-origin', mode: 'same-origin', ...extra });
      if (response.ok) return;
    } catch { /* Diagnostics are best effort. Retrying could duplicate events after a lost reply. */ }
    dropped += count;
    announced -= announcing;
  }
  function schedule(): void {
    // Keep one timer and one request so a slow server cannot grow the outbound buffer.
    if (timer !== undefined || inFlight || queue.length === 0) return;
    timer = setTimeout(() => { void flush(); }, 100);
  }
  function flush(): Promise<void> {
    // An explicit flush joins the current request and drains the next batch afterwards.
    if (inFlight) return inFlight.then(flush);
    clearTimeout(timer);
    timer = undefined;
    // Avoid an empty HTTP request after a concurrent flush drained the queue.
    const batch = takeBatch(queue);
    if (batch === undefined) return queue[0]?.ready?.then(flush) ?? Promise.resolve();
    inFlight = Promise.resolve().then(() => post(batch)).finally(() => { inFlight = undefined; schedule(); });
    return inFlight.then(flush);
  }
  function sendBeforeHidden(): void {
    clearTimeout(timer);
    timer = undefined;
    // It cannot wait for the current request. `keepalive` lets a request outlive the page, but all such
    // bodies share one 64 KiB allowance, so what does not fit stays queued.
    let budget = browserObservabilityBatchBytes;
    for (let batch = takeBatch(queue, budget); batch !== undefined; batch = takeBatch(queue, budget)) {
      budget -= encoder.encode(batch.body).byteLength;
      void post(batch, { keepalive: true });
    }
    schedule();
  }
  function serialize(event: BrowserObservabilityEvent): Payload {
    const json = JSON.stringify(event);
    return { json, bytes: encoder.encode(json).byteLength };
  }
  function fits(payload: Payload): boolean {
    // Bound retained bytes as well as event count. Never split partially redacted events.
    return payload.bytes + 2 <= browserObservabilityBatchBytes;
  }
  function finish(item: QueuedEvent, event: BrowserObservabilityEvent): void {
    const index = queue.indexOf(item);
    if (index === -1) return;
    const payload = serialize(event);
    if (fits(payload)) item.payload = payload;
    else { queue.splice(index, 1); dropped++; }
    schedule();
  }
  function enqueue(event: BrowserObservabilityEvent): boolean {
    const wait = ready(event);
    const item: QueuedEvent = {
      priority: priorityEvent(event),
      ...(event.type === 'error' ? { errorKey: JSON.stringify([event.context.operation, event.error]) } : {}),
    };
    if (wait === undefined) {
      const payload = serialize(event);
      if (!fits(payload)) { dropped++; return false; }
      item.payload = payload;
    } else item.ready = wait.then(() => finish(item, event));
    const result = insertEvent(queue, item);
    if (result !== 'inserted') dropped++;
    if (result === 'dropped') return false;
    schedule();
    return true;
  }
  return { enqueue, flush, sendBeforeHidden, droppedCount: () => dropped };
}

/** Sends the queue when the page is hidden or unloaded; returns the unsubscribe. Outside a page it does nothing. */
function watchPageHide(page: BrowserPage, send: () => void): () => void {
  const onVisibility = () => { if (page.document?.visibilityState === 'hidden') send(); };
  page.addEventListener?.('pagehide', send);
  page.addEventListener?.('visibilitychange', onVisibility);
  return () => {
    page.removeEventListener?.('pagehide', send);
    page.removeEventListener?.('visibilitychange', onVisibility);
  };
}

/** Starts timing now; the returned function reads what has passed. The monotonic clock is not moved
 * by a wall clock change during the work. */
function startTiming(): () => BrowserTiming {
  const startedAt = Date.now();
  const from = performance.now();
  return () => ({ startedAt, durationMs: Math.max(0, performance.now() - from) });
}

function safeLabel(text: string, exactSecrets: readonly string[]): string {
  return redactLabel({ text: redactSecrets({ input: text }, { exactSecrets }) }).slice(0, 256);
}

function outboundTarget(url: string, secrets: readonly string[]) {
  let target: URL;
  try { target = new URL(url, globalThis.location?.href); }
  catch { return { origin: 'unknown', hostname: 'unknown' }; /* Malformed input must never cross the wire as raw text. */ }
  // The IP mask is not a valid authority. Preserve loopback without publishing an address.
  if ((target.username || target.password) && isLoopbackHostname({ hostname: target.hostname })) target.hostname = 'localhost';
  const { origin, hostname, protocol } = target;
  const local = (protocol === 'http:' || protocol === 'https:') && isLoopbackHostname({ hostname })
    && !secrets.some(secret => secret.length > 0 && origin.includes(secret));
  return local ? { origin, hostname } : { origin: safeLabel(origin, secrets), hostname: safeLabel(hostname, secrets) };
}

function outboundFailure(hostname: string, status: number | undefined, error: unknown) {
  if (status !== undefined && status >= 400) return { error: hostname + ': HTTP ' + status };
  if (error === undefined) return {};
  const transport = transportReason(error);
  if (transport) return { error: hostname + ': ' + transport };
  const kind = errorType({ error });
  const reason = /^(TypeError|TimeoutError|AbortError|NetworkError|ECONNRESET|ETIMEDOUT|ENOTFOUND)$/.test(kind) ? kind : 'Unclassified outbound call error';
  return { error: hostname + ': ' + reason };
}

// Browser errors can echo the entire request. Send only a known diagnostic, never its suffix.
function networkReason(error: unknown): string | undefined {
  const message = errorProperty(error, 'message');
  if (typeof message !== 'string') return undefined;
  return /^(Failed to fetch|Load failed|Network request failed|NetworkError|Connection refused|Connection reset|Request timed out|The operation was aborted|fetch failed)\b/i.exec(message)?.[1];
}

function browserError({ error, context }: ErrorReport, secrets: readonly string[],
  admit: ReturnType<typeof browserAttributes>['admit'],
  activity: BrowserActivity | undefined,
): BrowserObservabilityEvent {
  const exactSecrets = [...secrets, ...(context.exactSecrets ?? [])];
  // An ID the page already showed. The server checks it.
  const { incidentId } = context;
  const steps = activity?.snapshot() ?? [];
  return {
    type: 'error',
    ...(steps.length === 0 ? {} : { activity: steps }),
    error: browserErrorOf({ error, exactSecrets }),
    context: {
      operation: safeLabel(context.operation, exactSecrets),
      attributes: admit(context.attributes, exactSecrets),
      ...(context.level ? { level: context.level } : {}),
      ...(incidentId ? { incidentId: incidentId.slice(0, 64) } : {}),
    },
  };
}

/** The page is a route pattern; a query or fragment left on it is dropped here. */
function paintEvent({ kind: _kind, at: _at, page, ...figures }: PagePaintSignal, label: (text: string) => string): BrowserObservabilityEvent {
  return { type: 'page_paint', paint: { page: label(page.split(/[?#]/, 1)[0]!), ...figures } };
}

/** A finished agent run. Only the known options and usage counts are copied, so nothing else crosses the wire. */
function agentEvent({ runId, options, status, usage, timing, label, failure }: {
  runId: string; options: { traceparent?: string | undefined; agentName?: string | undefined }; status: AgentRunTrackingOutcome['status'];
  usage: AgentRunTrackingOutcome['usage'] | undefined; timing: BrowserTiming; label: (text: string) => string; failure: { error?: string };
}): BrowserObservabilityEvent {
  const { traceparent, agentName } = options;
  return {
    type: 'agent', input: { runId: label(runId) }, timing,
    options: {
      ...(traceparent === undefined ? {} : { traceparent: label(traceparent) }),
      ...(agentName === undefined ? {} : { agentName: label(agentName) }),
    },
    outcome: { status, ...(usage === undefined ? {} : {
      usage: {
        ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
        ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
      },
    }), ...failure },
  };
}

/** Times one request from the call until `end`. */
function requestTracker(enqueue: (event: BrowserObservabilityEvent) => boolean, label: (text: string) => string, activity: BrowserActivity | undefined): ObservabilityPort['trackRequest'] {
  return ({ method }, { requestId }: RequestTrackingOptions = {}) => {
    const elapsed = startTiming();
    return {
      ...(requestId ? { requestId } : {}),
      end: ({ statusCode, routePattern, failed, outcome }) => {
        // Retain the route pattern and omit the original URL, which can contain user data.
        activity?.record({ kind: 'request', label: routePattern });
        const route = label(routePattern.split(/[?#]/, 1)[0]!);
        enqueue({ type: 'request', input: { method: label(method), path: route }, outcome: { statusCode, routePattern: route, ...(failed !== undefined && { failed }), ...(outcome !== undefined && { outcome: label(outcome) }) }, ...(requestId ? { requestId: label(requestId) } : {}), timing: elapsed() });
      },
    };
  };
}

type OutboundScope = { spanContext?: string };

function createOutboundScope() {
  let active: OutboundScope | undefined;
  return {
    run<T>(scope: OutboundScope, work: () => T): T {
      const parent = active;
      active = scope;
      // Fetch reads the context synchronously. Holding it across awaits would mix concurrent calls.
      try { return work(); } finally { active = parent; }
    },
    traceparent(): string | undefined {
      if (active === undefined) return undefined;
      // Only calls that propagate an ID need to send one in their completed telemetry.
      if (active.spanContext !== undefined) return active.spanContext;
      // getRandomValues also works on HTTP origins where randomUUID is unavailable.
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(24));
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      active.spanContext = `00-${hex.slice(0, 32)}-${hex.slice(32)}-01`;
      return active.spanContext;
    },
  };
}

/** A same-origin browser port for completed telemetry. The host owns the route and its policy.
 * Crashes and failed work travel first. A full queue drops routine events first, and
 * `droppedCount` counts the losses. Queued events are sent when the page is hidden;
 * `dispose` stops watching for that. */
export function createBrowserObservabilityPort(
  { path }: { path: string },
  { fetch: send = globalThis.fetch.bind(globalThis), exactSecrets = [], page = globalThis as BrowserPage, appName = globalThis.location?.origin ?? 'browser', activity }:
    { fetch?: typeof fetch; exactSecrets?: readonly string[]; page?: BrowserPage; appName?: string; activity?: BrowserActivity } = {},
): ObservabilityPort & { flush(): Promise<void>; droppedCount(): number; dispose(): void; record(signal: PagePaintSignal): void } {
  const admission = browserAttributes(appName);
  const { enqueue, flush, sendBeforeHidden, droppedCount } = createBrowserDelivery(path, send, admission.ready);
  const dispose = watchPageHide(page, sendBeforeHidden);
  const label = (text: string) => safeLabel(text, exactSecrets);
  const attrs = (attributes: OperationAttributes = {}) => admission.admit(attributes, exactSecrets);
  // Lifecycle outcomes need a safe error class for grouping. Detailed incidents use reportError.
  const errorOutcome = (error: unknown) => error === undefined ? {} : { error: label(errorType({ error })) };
  const run = <T>(work: () => T) => work();
  const trackOperation: ObservabilityPort['trackOperation'] = ({ name, attributes, traceparent }) => {
    activity?.record({ kind: 'tool', label: name });
    const elapsed = startTiming();
    return {
      run,
      end: ({ outcome, failed, attributes: outcomeAttributes }) => {
        enqueue({
          type: 'operation', input: { name: label(name), attributes: attrs(attributes), ...(traceparent ? { traceparent: label(traceparent) } : {}) },
          outcome: { outcome: label(outcome), failed, attributes: attrs(outcomeAttributes) }, timing: elapsed(),
        });
      },
    };
  };
  const recordFinished = ({ kind, name, startedAt, durationMs, outcome, failed, attributes, traceparent }: FinishedOperation) => {
    enqueue({
      type: 'finished',
      input: { kind: label(kind), name: label(name), attributes: attrs(attributes), ...(traceparent ? { traceparent: label(traceparent) } : {}) },
      outcome: { outcome: label(outcome), failed }, timing: { startedAt, durationMs },
    });
  };
  const trackRequest = requestTracker(enqueue, label, activity);
  const trackDbQuery: ObservabilityPort['trackDbQuery'] = ({ system }) => {
    const elapsed = startTiming();
    return {
      run,
      end: ({ operation, table, error }) => {
        enqueue({ type: 'db', input: { system: label(system) }, outcome: {
          operation: label(operation), ...(table === undefined ? {} : { table: label(table) }), ...errorOutcome(error),
        }, timing: elapsed() });
      },
    };
  };
  const outboundScope = createOutboundScope();
  const trackOutboundCall: ObservabilityPort['trackOutboundCall'] = ({ method, url }) => {
    const elapsed = startTiming();
    const scope: OutboundScope = {};
    return {
      run: work => outboundScope.run(scope, work),
      end: ({ statusCode, error }) => {
        const reason = networkReason(error);
        const { origin, hostname } = outboundTarget(url, exactSecrets);
        enqueue({ type: 'outbound', input: { method: label(method), url: origin },
          ...scope, outcome: {
          ...(statusCode === undefined ? {} : { statusCode }), ...outboundFailure(hostname, statusCode, error),
          ...(reason && { reason: label(reason) }),
        }, timing: elapsed() });
      },
    };
  };
  const trackAgentRun: ObservabilityPort['trackAgentRun'] = ({ runId }, { traceparent, agentName }: AgentRunTrackingOptions = {}) => {
    const elapsed = startTiming();
    return {
      run,
      end: ({ status, usage, error }) => {
        enqueue(agentEvent({ runId, options: { traceparent, agentName }, status, usage, timing: elapsed(), label, failure: errorOutcome(error) }));
      },
    };
  };
  return {
    flush, droppedCount, dispose, supportsMetric: true, recordFinished, record: signal => { enqueue(paintEvent(signal, label)); },
    trackOperation, trackRequest, trackDbQuery, trackOutboundCall, trackAgentRun,
    activeTraceparent: outboundScope.traceparent,
    reportError: report => enqueue(browserError(report, exactSecrets, admission.admit, activity)),
    metric: ({ name, value }, { kind, unit, attributes }: MetricOptions = {}) => {
      enqueue({ type: 'metric', input: { name: label(name), value }, options: { ...(kind ? { kind } : {}), ...(unit ? { unit: label(unit) } : {}), attributes: attrs(attributes) } });
    },
  };
}

function transportReason(failure: unknown) {
  for (const { error } of errorChain({ error: failure })) {
    if (!error || typeof error !== 'object') continue;
    const evidence = readTrackerValue({ read: () => {
      const code = Reflect.get(error, 'code');
      if (code === 'ECONNREFUSED') return 'refused';
      if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || Reflect.get(error, 'name') === 'TimeoutError') return 'timed out';
      return undefined;
    } });
    /* Unreadable properties supply no transport evidence. */
    if (evidence) return evidence;
  }
  return undefined;
}
