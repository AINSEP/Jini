import type { ObservabilityPort, OperationAttributes, OperationTrackingInput, OperationTrackingOutcome, ErrorReport, MetricInput, MetricOptions, RequestTrackingInput, RequestTrackingOutcome, RequestTrackingOptions, AgentRunTrackingInput, AgentRunTrackingOptions, AgentRunTrackingOutcome, DbQueryTrackingInput, DbQueryTrackingOutcome, OutboundCallTrackingInput, OutboundCallTrackingOutcome } from '@jini-ai/core/contracts/observability';
import { redactSecrets } from '@jini-ai/core/redaction';
import { describeReportedError } from './errors.js';
import { errorType, redactLabel, redactOperationAttributes } from './otel.js';
import { redactedError } from './redacted-error.js';

import { browserObservabilityBatchBytes, browserObservabilityBatchSize } from '@jini-ai/core/contracts/observability';

export { browserObservabilityBatchBytes, browserObservabilityBatchSize };
const queueCapacity = browserObservabilityBatchSize * 4;
type QueuedEvent = { json: string; bytes: number };

export type BrowserObservabilityEvent =
  | { type: 'operation'; input: OperationTrackingInput; outcome: OperationTrackingOutcome }
  | { type: 'request'; input: RequestTrackingInput; outcome: RequestTrackingOutcome; requestId?: string }
  | { type: 'db'; input: DbQueryTrackingInput; outcome: Omit<DbQueryTrackingOutcome, 'error'> & { error?: string } }
  | { type: 'outbound'; input: OutboundCallTrackingInput; outcome: Omit<OutboundCallTrackingOutcome, 'error'> & { error?: string } }
  | { type: 'agent'; input: AgentRunTrackingInput; options: AgentRunTrackingOptions; outcome: Omit<AgentRunTrackingOutcome, 'error'> & { error?: string } }
  | { type: 'error'; error: { message: string; stack?: string }; context: Omit<ErrorReport['context'], 'exactSecrets'> }
  | { type: 'metric'; input: MetricInput; options: MetricOptions };

function takeBatch(queue: QueuedEvent[]): string {
  let count = 0;
  let bytes = 2;
  for (const event of queue) {
    const next = bytes + event.bytes + (count === 0 ? 0 : 1);
    // Leave events that fit on their own in the queue for the next batch.
    if (count === browserObservabilityBatchSize || next > browserObservabilityBatchBytes) break;
    count++;
    bytes = next;
  }
  return '[' + queue.splice(0, count).map(event => event.json).join(',') + ']';
}

function createBrowserDelivery(path: string, send: typeof fetch) {
  const queue: QueuedEvent[] = [];
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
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
    if (queue.length === 0) return Promise.resolve();
    const body = takeBatch(queue);
    inFlight = Promise.resolve().then(async () => {
      await send(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body, credentials: 'same-origin', mode: 'same-origin' });
    }).catch(() => {
      // Diagnostics are best effort. Retrying could duplicate events after a lost reply.
    }).finally(() => { inFlight = undefined; schedule(); });
    return inFlight.then(flush);
  }
  function enqueue(event: BrowserObservabilityEvent): boolean {
    // Drop the newest event when capacity is exhausted, preserving queued events in order.
    if (queue.length >= queueCapacity) return false;
    const json = JSON.stringify(event);
    // Bound retained bytes as well as event count. Never split partially redacted events.
    const bytes = encoder.encode(json).byteLength;
    if (bytes + 2 > browserObservabilityBatchBytes) return false;
    queue.push({ json, bytes });
    schedule();
    return true;
  }
  return { enqueue, flush };
}

function safeLabel(text: string, exactSecrets: readonly string[]): string {
  return redactLabel({ text: redactSecrets({ input: text }, { exactSecrets }) }).slice(0, 256);
}

function browserOutboundOrigin(url: string): string {
  try { return new URL(url, globalThis.location?.href).origin; }
  catch { return 'unknown'; /* Malformed input must never cross the wire as raw text. */ }
}

function browserError({ error, context }: ErrorReport, secrets: readonly string[]): BrowserObservabilityEvent {
  const exactSecrets = [...secrets, ...(context.exactSecrets ?? [])];
  const { message, stack } = describeReportedError({ error: redactedError({ error }, { exactSecrets }) });
  return {
    type: 'error',
    error: { message, ...(stack ? { stack: stack.slice(0, 2048) } : {}) },
    context: {
      operation: safeLabel(context.operation, exactSecrets),
      attributes: redactOperationAttributes({ attributes: context.attributes ?? {} }, { exactSecrets }),
      ...(context.level ? { level: context.level } : {}),
    },
  };
}

/** A same-origin browser port for completed telemetry. The host owns the route and its policy. */
export function createBrowserObservabilityPort(
  { path }: { path: string },
  { fetch: send = globalThis.fetch.bind(globalThis), exactSecrets = [] }: { fetch?: typeof fetch; exactSecrets?: readonly string[] } = {},
): ObservabilityPort & { flush(): Promise<void> } {
  const { enqueue, flush } = createBrowserDelivery(path, send);
  const label = (text: string) => safeLabel(text, exactSecrets);
  const attrs = (attributes: OperationAttributes = {}) => redactOperationAttributes({ attributes }, { exactSecrets });
  // Lifecycle outcomes need a safe error class for grouping. Detailed incidents use reportError.
  const errorOutcome = (error: unknown) => error === undefined ? {} : { error: label(errorType({ error })) };
  const run = <T>(work: () => T) => work();
  const trackOperation: ObservabilityPort['trackOperation'] = ({ name, attributes, traceparent }) => ({
    run,
    end: ({ outcome, failed, attributes: outcomeAttributes }) => {
      enqueue({
        type: 'operation', input: { name: label(name), attributes: attrs(attributes), ...(traceparent ? { traceparent: label(traceparent) } : {}) },
        outcome: { outcome: label(outcome), failed, attributes: attrs(outcomeAttributes) },
      });
    },
  });
  return {
    flush, supportsMetric: true, trackOperation,
    trackRequest: ({ method }, { requestId }: RequestTrackingOptions = {}) => ({
      ...(requestId ? { requestId } : {}),
      end: ({ statusCode, routePattern }) => {
        // Retain the route pattern and omit the original URL, which can contain user data.
        const route = label(routePattern.split(/[?#]/, 1)[0]!);
        enqueue({ type: 'request', input: { method: label(method), path: route }, outcome: { statusCode, routePattern: route }, ...(requestId ? { requestId: label(requestId) } : {}) });
      },
    }),
    trackDbQuery: ({ system }) => ({
      run,
      end: ({ operation, table, error }) => {
        enqueue({ type: 'db', input: { system: label(system) }, outcome: {
          operation: label(operation), ...(table === undefined ? {} : { table: label(table) }), ...errorOutcome(error),
        } });
      },
    }),
    trackOutboundCall: ({ method, url }) => ({
      run,
      end: ({ statusCode, error }) => {
        enqueue({ type: 'outbound', input: { method: label(method), url: label(browserOutboundOrigin(url)) }, outcome: {
          ...(statusCode === undefined ? {} : { statusCode }), ...errorOutcome(error),
        } });
      },
    }),
    trackAgentRun: ({ runId }, { traceparent, conversationId, agentName }: AgentRunTrackingOptions = {}) => ({
      run,
      end: ({ status, usage, error }) => {
        enqueue({
          type: 'agent', input: { runId: label(runId) },
          options: {
            ...(traceparent === undefined ? {} : { traceparent: label(traceparent) }),
            ...(conversationId === undefined ? {} : { conversationId: label(conversationId) }),
            ...(agentName === undefined ? {} : { agentName: label(agentName) }),
          },
          outcome: { status, ...(usage === undefined ? {} : {
            usage: {
              ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
              ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
              ...(usage.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
            },
          }), ...errorOutcome(error) },
        });
      },
    }),
    reportError: report => enqueue(browserError(report, exactSecrets)),
    metric: ({ name, value }, { kind, unit, attributes }: MetricOptions = {}) => {
      enqueue({ type: 'metric', input: { name: label(name), value }, options: { ...(kind ? { kind } : {}), ...(unit ? { unit: label(unit) } : {}), attributes: attrs(attributes) } });
    },
  };
}
