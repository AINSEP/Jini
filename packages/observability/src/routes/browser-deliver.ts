/** @file Gives accepted browser events to the recording ports. A timed event is stored as finished
 * work, with names and attributes that match a server-side tracker's, so both group together. */
import {
  recordFinishedOperation, requestFailed, type AgentRunStatus, type ErrorOrigin, type FinishedOperation, type ObservabilityPort,
  type OperationAttributes, type readTestRunHeaders,
} from '@jini-ai/core/contracts/observability';
import type { ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import { crashFacts } from '@jini-ai/core/errors/group';
import { errorChain, redactErrorText } from '@jini-ai/core/redaction';
import { rebuiltError } from '../browser-error.js';
import { uncountedPort } from '../uncounted-port.js';
import type { BrowserEvent, BrowserTiming, TimedBrowserEvent } from './browser-events.js';
import { newErrorId } from './respond.js';

export interface BrowserDeliveryPorts {
  readonly observability: ObservabilityPort;
  readonly signals?: ObservabilitySignalSink | undefined;
  readonly errorOrigin: ErrorOrigin;
  readonly now: () => number;
  readonly testRun?: ReturnType<typeof readTestRunHeaders>;
}

/** The IDs of one stored browser error. `errorId` is the incident ID the port was given. */
export interface BrowserErrorReceipt { ingressId: string; errorId: string }

type Entries = Readonly<Record<string, string | number | undefined>>;
type Work = Omit<FinishedOperation, 'startedAt' | 'durationMs'>;
type EventOf<T extends BrowserEvent['type']> = Extract<BrowserEvent, { type: T }>;
type TimedOf<T extends TimedBrowserEvent['type']> = Extract<TimedBrowserEvent, { type: T }>;
const FAILED_AGENT_STATUSES: ReadonlySet<AgentRunStatus> = new Set(['failed', 'interrupted']);

function defined(entries: Entries): OperationAttributes {
  return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, string | number] => entry[1] !== undefined));
}

const traceparentOf = (traceparent: string | undefined) => (traceparent === undefined ? {} : { traceparent });

/** A value that is not a plain identifier could be statement text, so it is dropped. */
function queryLabel(value: string | undefined): string | undefined {
  return value !== undefined && /^[a-z_][a-z0-9_.-]{0,127}$/i.test(value) ? value : undefined;
}

/** Scheme and authority only: paths carry tokens and signed keys. */
function target(url: string): Entries {
  try {
    const parsed = new URL(url);
    return { 'url.scheme': parsed.protocol.slice(0, -1), 'server.address': parsed.hostname || undefined,
      'server.port': parsed.port === '' ? undefined : Number(parsed.port) };
  } catch { return {}; }
}

function request({ input, outcome, requestId }: TimedOf<'request'>): Work {
  const { statusCode, routePattern } = outcome;
  return { kind: 'http.request', name: `${input.method} ${routePattern}`, outcome: outcome.outcome ?? String(statusCode), failed: requestFailed(outcome),
    attributes: defined({ 'http.method': input.method, 'http.route': routePattern, 'http.status_code': statusCode, 'http.request_id': requestId }) };
}

function database({ input, outcome }: TimedOf<'db'>): Work {
  const operation = queryLabel(outcome.operation);
  return { kind: 'db.query', name: 'db', outcome: operation ?? 'statement', failed: outcome.error !== undefined,
    attributes: defined({ 'db.system': queryLabel(input.system), 'db.operation': operation, 'db.table': queryLabel(outcome.table),
      'error.type': queryLabel(outcome.error) }) };
}

function outbound({ input, outcome, spanContext }: TimedOf<'outbound'>): Work {
  const { statusCode, error } = outcome;
  const address = target(input.url);
  return { kind: 'http.outbound', name: `${input.method} ${address['server.address'] ?? 'unknown'}`,
    outcome: String(statusCode ?? outcome.reason ?? (error === undefined ? 'completed' : 'failed')),
    failed: error !== undefined || (statusCode ?? 0) >= 400,
    ...(spanContext === undefined ? {} : { spanContext }),
    attributes: defined({ 'http.request.method': input.method, ...address, 'http.response.status_code': statusCode,
      'error.type': error }) };
}

function agentRun({ input, options, outcome }: TimedOf<'agent'>): Work {
  const { agentName, traceparent } = options;
  const { status, usage, error } = outcome;
  return { kind: 'agent.run', name: agentName === undefined ? 'invoke_agent' : `invoke_agent ${agentName}`, outcome: status,
    failed: FAILED_AGENT_STATUSES.has(status), ...traceparentOf(traceparent),
    attributes: defined({ 'agent.run.id': input.runId, 'gen_ai.agent.name': agentName,
      'agent.run.status': status, 'gen_ai.usage.input_tokens': usage?.inputTokens, 'gen_ai.usage.output_tokens': usage?.outputTokens,
      'error.type': error }) };
}

function work(event: TimedBrowserEvent): Work {
  switch (event.type) {
    case 'operation': {
      const { name, attributes, traceparent } = event.input;
      return { kind: 'operation', name, outcome: event.outcome.outcome, failed: event.outcome.failed,
        attributes: { ...attributes, ...event.outcome.attributes }, ...traceparentOf(traceparent) };
    }
    case 'finished': {
      const { kind, name, attributes, traceparent } = event.input;
      return { kind, name, attributes, ...event.outcome, ...traceparentOf(traceparent) };
    }
    case 'request': return request(event);
    case 'db': return database(event);
    case 'outbound': return outbound(event);
    case 'agent': return agentRun(event);
  }
}

/** A page from before timings were sent: the event is stored as before, with no real duration. */
function deliverUntimed({ observability: port }: BrowserDeliveryPorts, event: TimedBrowserEvent): void {
  switch (event.type) {
    case 'operation': port.trackOperation(event.input).end(event.outcome); break;
    case 'request': port.trackRequest(event.input, event.requestId === undefined ? {} : { requestId: event.requestId }).end(event.outcome); break;
    case 'db': port.trackDbQuery(event.input).end(event.outcome); break;
    case 'outbound': port.trackOutboundCall(event.input).end(event.outcome); break;
    case 'agent': port.trackAgentRun(event.input, event.options).end(event.outcome); break;
    // A `finished` event is always timed.
    case 'finished': break;
  }
}

function deliverTimed(ports: BrowserDeliveryPorts, event: TimedBrowserEvent & { timing?: BrowserTiming }): void {
  // Calling a tracker's start and end here would time the delivery, not the work the page measured.
  if (!event.timing) return deliverUntimed(ports, event);
  const operation = work(event);
  // The per-test transport supplies the owner for every measured browser operation.
  // If the page already propagated a different trace, preserve the remote request's parent instead.
  const testParent = operation.spanContext === undefined || operation.spanContext.traceId === ports.testRun?.trace.traceId
    ? traceparentOf(ports.testRun?.traceparent) : {};
  recordFinishedOperation({ port: ports.observability, operation: { ...operation, ...event.timing, ...testParent } });
}

async function deliverError({ observability, errorOrigin, testRun }: BrowserDeliveryPorts, event: EventOf<'error'>): Promise<BrowserErrorReceipt | undefined> {
  const { operation, attributes, level, incidentId } = event.context;
  const errorId = incidentId ?? newErrorId();
  // Keep catalog labels and measurements separate so each passes attribute admission.
  const activity = Object.fromEntries((event.activity ?? []).flatMap(({ kind, label, ageMs }, index) => {
    const key = `activity.${index + 1}`;
    return [[`${key}.kind`, kind], [`${key}.label`, label], [`${key}.age_ms`, ageMs]];
  }));
  const saved = { ...attributes, ...activity, ...(event.error.causesCut ? { 'error.causes_cut': 'true' } : {}) };
  // A page can send any ID, so its report never replaces what is already saved under one.
  const error = rebuiltError(event.error);
  const browserReasons = errorChain({ error }).map(link => {
    const { errorType, errorCode, locations } = crashFacts(link.error, undefined, text => redactErrorText({ text }));
    return { errorType, errorCode, locations };
  });
  const admitted = await observability.reportError({
    error,
    context: { browserReasons, operation, attributes: saved, incidentId: errorId, keepExisting: true, origin: errorOrigin,
      ...(testRun === undefined ? {} : { trace: testRun.trace }), ...(level === undefined ? {} : { level }) },
  });
  // A refused report was not stored, so there is no incident to hand back.
  return admitted === false ? undefined : { ingressId: globalThis.crypto.randomUUID(), errorId };
}

async function deliver(ports: BrowserDeliveryPorts, event: BrowserEvent): Promise<BrowserErrorReceipt | undefined> {
  switch (event.type) {
    case 'error': return deliverError(ports, event);
    case 'metric': await ports.observability.metric(event.input, event.options); return undefined;
    case 'page_paint': ports.signals?.record({ kind: 'page_paint', at: ports.now(), ...event.paint }); return undefined;
    default: deliverTimed(ports, event); return undefined;
  }
}

/** Records the events in order. None of them counts towards a warning about this process.
 * @returns One receipt for each stored error, in the order of the batch's error events. */
export async function deliverBatch(ports: BrowserDeliveryPorts, events: readonly BrowserEvent[]): Promise<BrowserErrorReceipt[]> {
  const receipts: BrowserErrorReceipt[] = [];
  const delivery = { ...ports, observability: uncountedPort({ port: ports.observability }) };
  for (const event of events) {
    const receipt = await deliver(delivery, event);
    if (receipt) receipts.push(receipt);
  }
  return receipts;
}
