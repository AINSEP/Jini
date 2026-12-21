import express, { type Express } from 'express';
import { z } from 'zod';
import type { AgentRunTrackingOptions, AgentRunTrackingOutcome, ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { ok, type RouteHostContext } from '@jini-ai/core/contracts/server';
import { browserObservabilityBatchBytes, browserObservabilityBatchSize, combineObservabilityPorts, redactLabel, redactOperationAttributes } from '@jini-ai/diagnostics/observability';
import { mountJsonRoute } from './adapter.js';

const label = z.string().max(256).transform(text => redactLabel({ text }));
const attributes = z.record(z.string(), z.union([z.string(), z.number()]))
  .transform(value => redactOperationAttributes({ attributes: value }));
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
      message: z.string().max(1024).transform(text => redactLabel({ text })),
      stack: z.string().max(2048).transform(text => redactLabel({ text })).optional(),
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

function deliverError(port: ObservabilityPort, event: EventOf<'error'>): void {
  const error = new Error(event.error.message);
  // The server-generated stack describes the relay. Only retain a supplied, redacted browser stack.
  if (event.error.stack === undefined) delete error.stack;
  else error.stack = event.error.stack;
  const { operation, attributes, level } = event.context;
  void port.reportError({ error, context: { operation, attributes, ...(level === undefined ? {} : { level }) } });
}

function deliverMetric(port: ObservabilityPort, event: EventOf<'metric'>): void {
  const { kind, unit, attributes } = event.options;
  void port.metric(event.input, { attributes, ...(kind === undefined ? {} : { kind }), ...(unit === undefined ? {} : { unit }) });
}

function deliverOperation(port: ObservabilityPort, event: EventOf<'operation'>): void {
  const { name, attributes, traceparent } = event.input;
  port.trackOperation({ name, attributes, ...(traceparent === undefined ? {} : { traceparent }) }).end(event.outcome);
}

function deliverRequest(port: ObservabilityPort, event: EventOf<'request'>): void {
  port.trackRequest(event.input, event.requestId === undefined ? {} : { requestId: event.requestId }).end(event.outcome);
}

function deliver(port: ObservabilityPort, event: Event): void {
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
    case 'error': deliverError(port, event); break;
    case 'metric': deliverMetric(port, event); break;
  }
}

/** Mounts the browser port's ingress with the usual HTTP route policy and a bounded body. */
export function registerBrowserObservabilityRoute(
  { app, path, observability, adapter }: { app: Express; path: string; observability: ObservabilityPort; adapter: RouteHostContext },
): void {
  const port = combineObservabilityPorts({ ports: [observability] });
  mountJsonRoute({
    app, deps: {}, adapter,
    spec: {
      method: 'post', path, requireSameOrigin: true, maxBodyBytes: browserObservabilityBatchBytes,
      parse: ({ body }) => {
        const batch = events.safeParse(body);
        // Refuse a malformed batch before recording any of its events.
        if (!batch.success) return { ok: false, error: { code: 'OBSERVABILITY_INVALID_BATCH', message: 'Expected a bounded batch of browser observability events.' } };
        return ok({ value: batch.data });
      },
      handle: ({ input }) => {
        for (const event of input) deliver(port, event);
        return ok({ value: { accepted: input.length } });
      },
    },
  }, { bodyParsers: [express.json({ limit: browserObservabilityBatchBytes })] });
}
