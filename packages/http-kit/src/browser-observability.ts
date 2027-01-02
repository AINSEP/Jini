import { randomBytes, randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import { z } from 'zod';
import { browserObservabilityBatchBytes, browserObservabilityBatchSize, QUIET_REQUEST_HEADER, recordFinishedOperation, type AgentRunTrackingOptions, type AgentRunTrackingOutcome, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { jsonRoute, ok, type JsonRouteSpec, type RouteHostContext } from '@jini-ai/core/contracts/server';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { redactOutboundError, redactOutboundUrl, redactSecrets } from '@jini-ai/core/redaction';
import { mountJsonRoute } from './adapter.js';
import { finishedOperation } from './browser-observability-finished.js';
import { reportRouteInternalError } from './internal-error.js';
import { createNodeDispatcher, type NodeDispatcher } from './node-bridge.js';

const redact = (input: string) => redactSecrets({ input });
const label = z.string().max(256).transform(redact);
const attributes = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/), z.union([label, z.number()]))
  .transform(value => Object.fromEntries(Object.entries(value).filter(([key]) => redact(key) === key)));
const number = z.number().optional();
const optionalLabel = label.optional();
// Parsed before it is masked: a masked address is no longer a URL, and its host would be lost.
const outboundUrl = z.string().max(256).transform(url => redactOutboundUrl({ url }));
const outboundError = z.string().max(256).transform(error => redactOutboundError({ error })).optional();
const MAX_DURATION_MS = 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;
/** A page's clock can be wrong. A start more than a day from the server's time is replaced by it, so
 * one bad clock cannot hide a row from time filters or make it outlive retention. */
const timingShape = z.object({
  startedAt: z.number().finite().min(0).transform(value => (Math.abs(value - Date.now()) > MAX_CLOCK_SKEW_MS ? Date.now() : value)),
  durationMs: z.number().finite().min(0).transform(value => Math.min(value, MAX_DURATION_MS)),
});
// Optional so that a page loaded before this field existed keeps working.
const timing = timingShape.optional();
const events = z.array(z.discriminatedUnion('type', [
  z.object({
    type: z.literal('operation'),
    input: z.object({ name: label, attributes, traceparent: label.optional() }),
    outcome: z.object({ outcome: label, failed: z.boolean(), attributes }),
    timing,
  }),
  z.object({
    type: z.literal('finished'),
    input: z.object({ kind: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/), name: label, attributes, traceparent: label.optional() }),
    outcome: z.object({ outcome: label, failed: z.boolean() }),
    timing: timingShape,
  }),
  z.object({
    type: z.literal('request'),
    input: z.object({ method: label, path: label }),
    outcome: z.object({ statusCode: z.number().int(), routePattern: label, failed: z.boolean().optional(), outcome: label.optional() }),
    requestId: label.optional(),
    timing,
  }),
  z.object({
    type: z.literal('db'),
    input: z.object({ system: label }),
    outcome: z.object({ operation: label, table: optionalLabel, error: optionalLabel }),
    timing,
  }),
  z.object({
    type: z.literal('outbound'),
    input: z.object({ method: label, url: outboundUrl }),
    outcome: z.object({ statusCode: number, error: outboundError }),
    timing,
  }),
  z.object({
    type: z.literal('agent'),
    input: z.object({ runId: label }),
    options: z.object({ traceparent: optionalLabel, conversationId: optionalLabel, agentName: optionalLabel }),
    outcome: z.object({
      status: z.enum(['succeeded', 'failed', 'canceled', 'interrupted', 'abandoned']),
      error: optionalLabel,
      usage: z.object({ inputTokens: number, outputTokens: number, costUsd: number }).optional(),
    }),
    timing,
  }),
  z.object({
    type: z.literal('error'),
    error: z.object({
      message: z.string().max(1024).transform(redact),
      stack: z.string().max(2048).transform(redact).optional(),
    }),
    context: z.object({ operation: label, attributes, level: z.enum(['warning', 'error']).optional() }),
  }),
  z.object({
    type: z.literal('metric'),
    input: z.object({ name: label, value: z.number() }),
    options: z.object({ kind: z.enum(['counter', 'gauge', 'histogram']).optional(), unit: label.optional(), attributes }),
  }),
])).max(browserObservabilityBatchSize);

type Event = z.output<typeof events>[number];
type EventOf<T extends Event['type']> = Extract<Event, { type: T }>;

function deliverAgent(port: ObservabilityPort, event: EventOf<'agent'>): void {
  const { traceparent, conversationId, agentName } = event.options;
  const options: AgentRunTrackingOptions = {
    ...(traceparent === undefined ? {} : { traceparent }),
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(agentName === undefined ? {} : { agentName }),
  };
  const { status, error, usage } = event.outcome;
  const outcome: AgentRunTrackingOutcome = { status, error };
  // Omit absent measurements so an explicit zero remains intact.
  if (usage) {
    const { inputTokens, outputTokens, costUsd } = usage;
    outcome.usage = {
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      ...(costUsd === undefined ? {} : { costUsd }),
    };
  }
  port.trackAgentRun(event.input, options).end(outcome);
}

/** The IDs of one stored browser error. `errorId` is the incident ID the port was given.
 * @deprecated Use `BrowserErrorReceipt` from `@jini-ai/observability/routes`. */
export type BrowserErrorReceipt = { ingressId: string; errorId: string };

async function deliverError(port: ObservabilityPort, event: EventOf<'error'>): Promise<BrowserErrorReceipt | undefined> {
  const error = new Error(event.error.message);
  // The server-generated stack describes the relay. Only retain a supplied, redacted browser stack.
  if (event.error.stack === undefined) delete error.stack;
  else error.stack = event.error.stack;
  const { operation, attributes, level } = event.context;
  const errorId = mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') });
  const admitted = await port.reportError({ error, context: { operation, attributes, incidentId: errorId, ...(level === undefined ? {} : { level }) } });
  // A refused report was not stored, so there is no incident to hand back.
  return admitted === false ? undefined : { ingressId: randomUUID(), errorId };
}

function deliverMetric(port: ObservabilityPort, event: EventOf<'metric'>) {
  const { kind, unit, attributes } = event.options;
  return port.metric(event.input, { attributes, ...(kind === undefined ? {} : { kind }), ...(unit === undefined ? {} : { unit }) });
}

function deliverOperation(port: ObservabilityPort, event: EventOf<'operation'>): void {
  const { name, attributes, traceparent } = event.input;
  port.trackOperation({ name, attributes, ...(traceparent === undefined ? {} : { traceparent }) }).end(event.outcome);
}

function deliverRequest(port: ObservabilityPort, event: EventOf<'request'>): void {
  port.trackRequest(event.input, event.requestId === undefined ? {} : { requestId: event.requestId }).end(event.outcome);
}

type UntimedEvent = Exclude<Event, { type: 'error' | 'finished' }>;

function deliver(port: ObservabilityPort, event: Exclude<Event, { type: 'error' }>) {
  // Calling a tracker's start and end here would time the delivery, not the work the page measured.
  if (event.type !== 'metric' && event.timing) {
    recordFinishedOperation({ port, operation: finishedOperation({ event, timing: event.timing }) });
    return;
  }
  return deliverUntimed(port, event as UntimedEvent);
}

/** A page from before timings were sent: the event is stored as before, with no real duration. */
function deliverUntimed(port: ObservabilityPort, event: UntimedEvent) {
  switch (event.type) {
    case 'operation': deliverOperation(port, event); break;
    case 'request': deliverRequest(port, event); break;
    case 'db': {
      const { operation, table, error } = event.outcome;
      port.trackDbQuery(event.input).end({ operation, error, ...(table === undefined ? {} : { table }) });
      break;
    }
    case 'outbound': {
      const { statusCode, error } = event.outcome;
      port.trackOutboundCall(event.input).end({ error, ...(statusCode === undefined ? {} : { statusCode }) });
      break;
    }
    case 'agent': deliverAgent(port, event); break;
    case 'metric': return deliverMetric(port, event);
  }
}

interface IngressAnswer {
  accepted: number;
  receipts: BrowserErrorReceipt[];
}

/** The one route both mounts serve, so their validation, guard and delivery cannot drift apart. */
function ingressSpec({ path, observability }: { path: string; observability: ObservabilityPort }): Omit<JsonRouteSpec<Event[], IngressAnswer, object>, 'ports'> {
  return {
    method: 'post', path, requireSameOrigin: true, maxBodyBytes: browserObservabilityBatchBytes,
    parse: ({ body }) => {
      const batch = events.safeParse(body);
      // Refuse a malformed batch before recording any of its events.
      if (!batch.success) return { ok: false, error: { code: 'OBSERVABILITY_INVALID_BATCH', message: 'Expected a bounded batch of browser observability events.' } };
      return ok({ value: batch.data });
    },
    handle: async ({ input }) => {
      const receipts: BrowserErrorReceipt[] = [];
      for (const event of input) {
        if (event.type !== 'error') await deliver(observability, event);
        else {
          const receipt = await deliverError(observability, event);
          if (receipt) receipts.push(receipt);
        }
      }
      // Receipts follow the order of the batch's error events.
      return ok({ value: { accepted: input.length, receipts } });
    },
  };
}

/** Mounts the browser port's ingress with the usual HTTP route policy and a bounded body.
 * @deprecated Use the `ingest` option of `mountObservabilityRoutes` from `@jini-ai/observability/routes`. */
export function registerBrowserObservabilityRoute(
  { app, path, observability, adapter }: { app: Express; path: string; observability: ObservabilityPort; adapter: RouteHostContext },
): void {
  mountJsonRoute(
    // A page posts here all day; a fast, successful post is not worth a row of its own.
    { app, deps: {}, adapter, spec: { ...ingressSpec({ path, observability }), responseHeaders: { [QUIET_REQUEST_HEADER]: '1' } } },
    { bodyParsers: [express.json({ limit: browserObservabilityBatchBytes })] },
  );
}

/**
 * The same ingress for a plain `node:http` server: call the result with each request and response.
 * A request for another route goes to `next` when given, else it is answered 404.
 * @deprecated Use the `ingest` option of `mountObservabilityRoutes` from `@jini-ai/observability/routes`.
 */
export function createBrowserObservabilityHandler(
  { path, observability, adapter }: { path: string; observability: ObservabilityPort; adapter: RouteHostContext },
): NodeDispatcher['handle'] {
  const dispatcher = createNodeDispatcher({}, adapter.errors ? { reporter: adapter.errors.reporter } : {});
  const route = jsonRoute({ spec: ingressSpec({ path, observability }), deps: {}, reportInternalError: reportRouteInternalError }, { host: adapter });
  const handler: typeof route.handler = async call => {
    const response = await route.handler(call);
    response.headers.set(QUIET_REQUEST_HEADER, '1');
    return response;
  };
  dispatcher.server.route({ ...route, handler, maxBodyBytes: browserObservabilityBatchBytes });
  return dispatcher.handle;
}
