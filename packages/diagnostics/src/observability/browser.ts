import type { ObservabilityPort, OperationAttributes, OperationTrackingInput, OperationTrackingOutcome, ErrorReport, MetricInput, MetricOptions, RequestTrackingInput, RequestTrackingOutcome } from '@jini-ai/core/contracts/observability';
import { redactSecrets } from '@jini-ai/core/redaction';
import { describeReportedError } from './errors.js';
import { redactLabel, redactOperationAttributes } from './otel.js';
import { redactedError } from './redacted-error.js';

export const browserObservabilityBatchSize = 16;
export const browserObservabilityBatchBytes = 64 * 1024;
const queueCapacity = browserObservabilityBatchSize * 4;
const eventBytes = browserObservabilityBatchBytes / browserObservabilityBatchSize - 2;

export type BrowserObservabilityEvent =
  | { type: 'operation'; input: OperationTrackingInput; outcome: OperationTrackingOutcome }
  | { type: 'request'; input: RequestTrackingInput; outcome: RequestTrackingOutcome; requestId?: string }
  | { type: 'error'; error: { message: string; stack?: string }; context: Omit<ErrorReport['context'], 'exactSecrets'> }
  | { type: 'metric'; input: MetricInput; options: MetricOptions };

function createBrowserDelivery(path: string, send: typeof fetch) {
  const queue: string[] = [];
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
    const body = '[' + queue.splice(0, browserObservabilityBatchSize).join(',') + ']';
    inFlight = Promise.resolve().then(async () => {
      await send(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body, credentials: 'same-origin', mode: 'same-origin' });
    }).catch(() => {
      // Diagnostics are best effort. Retrying could duplicate events after a lost reply.
    }).finally(() => { inFlight = undefined; schedule(); });
    return inFlight;
  }
  function enqueue(event: BrowserObservabilityEvent): boolean {
    // Drop the newest event when capacity is exhausted, preserving queued events in order.
    if (queue.length >= queueCapacity) return false;
    const json = JSON.stringify(event);
    // Bound retained bytes as well as event count. Never split partially redacted events.
    if (encoder.encode(json).byteLength > eventBytes) return false;
    queue.push(json);
    schedule();
    return true;
  }
  return { enqueue, flush };
}

function safeLabel(text: string, exactSecrets: readonly string[]): string {
  return redactLabel({ text: redactSecrets({ input: text }, { exactSecrets }) }).slice(0, 256);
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
    trackRequest: ({ method }, { requestId } = {}) => ({
      ...(requestId ? { requestId } : {}),
      end: ({ statusCode, routePattern }) => {
        // Retain the route pattern and omit the original URL, which can contain user data.
        const route = label(routePattern.split(/[?#]/, 1)[0]!);
        enqueue({ type: 'request', input: { method: label(method), path: route }, outcome: { statusCode, routePattern: route }, ...(requestId ? { requestId: label(requestId) } : {}) });
      },
    }),
    trackDbQuery: ({ system }) => ({
      run,
      end: ({ operation, error }) => trackOperation({ name: 'browser.db', attributes: { system } }).end({ outcome: operation, failed: error !== undefined }),
    }),
    trackOutboundCall: ({ method }) => ({
      run,
      end: ({ statusCode, error }) => trackOperation({ name: 'browser.outbound', attributes: { method } }).end({ outcome: String(statusCode ?? 'error'), failed: error !== undefined || (statusCode ?? 0) >= 400 }),
    }),
    trackAgentRun: ({ runId }, { traceparent } = {}) => ({
      run,
      end: ({ status }) => trackOperation({ name: 'browser.agent', attributes: { runId }, ...(traceparent ? { traceparent } : {}) }).end({ outcome: status, failed: status === 'failed' }),
    }),
    reportError: report => enqueue(browserError(report, exactSecrets)),
    metric: ({ name, value }, { kind, unit, attributes } = {}) => {
      enqueue({ type: 'metric', input: { name: label(name), value }, options: { ...(kind ? { kind } : {}), ...(unit ? { unit: label(unit) } : {}), attributes: attrs(attributes) } });
    },
  };
}
