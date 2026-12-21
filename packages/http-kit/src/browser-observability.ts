import express, { type Express } from 'express';
import { z } from 'zod';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { ok, type RouteHostContext } from '@jini-ai/core/contracts/server';
import { browserObservabilityBatchBytes, browserObservabilityBatchSize, combineObservabilityPorts, redactLabel, redactOperationAttributes } from '@jini-ai/diagnostics/observability';
import { mountJsonRoute } from './adapter.js';

const label = z.string().max(256).transform(text => redactLabel({ text }));
const attributes = z.record(z.string(), z.union([z.string(), z.number()]))
  .transform(value => redactOperationAttributes({ attributes: value }));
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

function deliver(port: ObservabilityPort, event: z.output<typeof events>[number]): void {
  switch (event.type) {
    case 'operation': {
      const { name, attributes, traceparent } = event.input;
      port.trackOperation({ name, attributes, ...(traceparent === undefined ? {} : { traceparent }) }).end(event.outcome);
      break;
    }
    case 'request':
      port.trackRequest(event.input, event.requestId === undefined ? {} : { requestId: event.requestId }).end(event.outcome);
      break;
    case 'error': {
      const error = new Error(event.error.message);
      // The server-generated stack describes the relay. Only retain a supplied, redacted browser stack.
      if (event.error.stack === undefined) delete error.stack;
      else error.stack = event.error.stack;
      const { operation, attributes, level } = event.context;
      void port.reportError({ error, context: { operation, attributes, ...(level === undefined ? {} : { level }) } });
      break;
    }
    case 'metric': {
      const { kind, unit, attributes } = event.options;
      void port.metric(event.input, { attributes, ...(kind === undefined ? {} : { kind }), ...(unit === undefined ? {} : { unit }) });
      break;
    }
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
