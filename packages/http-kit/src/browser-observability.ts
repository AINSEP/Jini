import { randomBytes, randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import { z } from 'zod';
import { browserObservabilityBatchBytes, browserObservabilityBatchSize, type AgentRunTrackingOptions, type AgentRunTrackingOutcome, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { jsonRoute, ok, type JsonRouteSpec, type RouteHostContext } from '@jini-ai/core/contracts/server';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { redactSecrets } from '@jini-ai/core/redaction';
import { mountJsonRoute } from './adapter.js';
import { reportRouteInternalError } from './internal-error.js';
import { createNodeDispatcher, type NodeDispatcher } from './node-bridge.js';

const redact = (input: string) => redactSecrets({ input });
const label = z.string().max(256).transform(redact);
const attributes = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/), z.union([label, z.number()]))
  .transform(value => Object.fromEntries(Object.entries(value).filter(([key]) => redact(key) === key)));
const number = z.number().optional();
const optionalLabel = label.optional();
const events = z.array(z.discriminatedUnion('type', [
  z.object({
    type: z.literal('operation'),
    input: z.object({ name: label, attributes, traceparent: label.optional() }),
    outcome: z.object({ outcome: label, failed: z.boolean(), attributes }),
  }),
  z.object({
    type: z.literal('request'),
    input: z.object({ method: label, path: label }),
    outcome: z.object({ statusCode: z.number().int(), routePattern: label }),
    requestId: label.optional(),
  }),
  z.object({
    type: z.literal('db'),
    input: z.object({ system: label }),
    outcome: z.object({ operation: label, table: optionalLabel, error: optionalLabel }),
  }),
  z.object({
    type: z.literal('outbound'),
    input: z.object({ method: label, url: label }),
    outcome: z.object({ statusCode: number, error: optionalLabel }),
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

/** The IDs of one stored browser error. `errorId` is the incident ID the port was given. */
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

function deliver(port: ObservabilityPort, event: Exclude<Event, { type: 'error' }>) {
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
function ingressSpec({ path, observability }: { path: string; observability: ObservabilityPort }): JsonRouteSpec<Event[], IngressAnswer, object> {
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

/** Mounts the browser port's ingress with the usual HTTP route policy and a bounded body. */
export function registerBrowserObservabilityRoute(
  { app, path, observability, adapter }: { app: Express; path: string; observability: ObservabilityPort; adapter: RouteHostContext },
): void {
  mountJsonRoute(
    { app, deps: {}, adapter, spec: ingressSpec({ path, observability }) },
    { bodyParsers: [express.json({ limit: browserObservabilityBatchBytes })] },
  );
}

/**
 * The same ingress for a plain `node:http` server: call the result with each request and response.
 * A request for another route goes to `next` when given, else it is answered 404.
 */
export function createBrowserObservabilityHandler(
  { path, observability, adapter }: { path: string; observability: ObservabilityPort; adapter: RouteHostContext },
): NodeDispatcher['handle'] {
  const dispatcher = createNodeDispatcher({}, adapter.errors ? { reporter: adapter.errors.reporter } : {});
  const route = jsonRoute({ spec: ingressSpec({ path, observability }), deps: {}, reportInternalError: reportRouteInternalError }, { host: adapter });
  dispatcher.server.route({ ...route, maxBodyBytes: browserObservabilityBatchBytes });
  return dispatcher.handle;
}
