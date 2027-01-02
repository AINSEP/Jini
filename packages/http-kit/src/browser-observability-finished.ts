/**
 * @file Turns a timed browser event into finished work for the port's `recordFinished`. The names and
 * attributes match what a server-side tracker of the same kind stores, so both group together.
 */
import { requestFailed, type AgentRunStatus, type FinishedOperation, type OperationAttributes } from '@jini-ai/core/contracts/observability';

type Timing = { startedAt: number; durationMs: number };
type Entries = Readonly<Record<string, string | number | undefined>>;

export type TimedBrowserEvent =
  | { type: 'operation'; input: { name: string; attributes: OperationAttributes; traceparent?: string | undefined }; outcome: { outcome: string; failed: boolean; attributes: OperationAttributes } }
  | { type: 'finished'; input: { kind: string; name: string; attributes: OperationAttributes; traceparent?: string | undefined }; outcome: { outcome: string; failed: boolean } }
  | { type: 'request'; input: { method: string }; outcome: { statusCode: number; routePattern: string; failed?: boolean | undefined; outcome?: string | undefined }; requestId?: string | undefined }
  | { type: 'db'; input: { system: string }; outcome: { operation: string; table?: string | undefined; error?: string | undefined } }
  | { type: 'outbound'; input: { method: string; url: string }; outcome: { statusCode?: number | undefined; error?: string | undefined } }
  | { type: 'agent'; input: { runId: string }; options: { traceparent?: string | undefined; conversationId?: string | undefined; agentName?: string | undefined };
      outcome: { status: AgentRunStatus; error?: string | undefined; usage?: { inputTokens?: number | undefined; outputTokens?: number | undefined; costUsd?: number | undefined } | undefined } };

type Work = Omit<FinishedOperation, 'startedAt' | 'durationMs'>;
type EventOf<T extends TimedBrowserEvent['type']> = Extract<TimedBrowserEvent, { type: T }>;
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

function request({ input, outcome, requestId }: EventOf<'request'>): Work {
  const { statusCode, routePattern } = outcome;
  return { kind: 'http.request', name: `${input.method} ${routePattern}`, outcome: outcome.outcome ?? String(statusCode), failed: requestFailed(outcome),
    attributes: defined({ 'http.method': input.method, 'http.route': routePattern, 'http.status_code': statusCode, 'http.request_id': requestId }) };
}

function database({ input, outcome }: EventOf<'db'>): Work {
  const operation = queryLabel(outcome.operation);
  return { kind: 'db.query', name: 'db', outcome: operation ?? 'statement', failed: outcome.error !== undefined,
    attributes: defined({ 'db.system': queryLabel(input.system), 'db.operation': operation, 'db.table': queryLabel(outcome.table),
      'error.type': queryLabel(outcome.error) }) };
}

function outbound({ input, outcome }: EventOf<'outbound'>): Work {
  const { statusCode, error } = outcome;
  const address = target(input.url);
  return { kind: 'http.outbound', name: `${input.method} ${address['server.address'] ?? 'unknown'}`,
    outcome: String(statusCode ?? (error === undefined ? 'completed' : 'failed')),
    failed: error !== undefined || (statusCode ?? 0) >= 400,
    attributes: defined({ 'http.request.method': input.method, ...address, 'http.response.status_code': statusCode, 'error.type': error }) };
}

function agentRun({ input, options, outcome }: EventOf<'agent'>): Work {
  const { agentName, conversationId, traceparent } = options;
  const { status, usage, error } = outcome;
  return { kind: 'agent.run', name: agentName === undefined ? 'invoke_agent' : `invoke_agent ${agentName}`, outcome: status,
    failed: FAILED_AGENT_STATUSES.has(status), ...traceparentOf(traceparent),
    attributes: defined({ 'agent.run.id': input.runId, 'gen_ai.agent.name': agentName, 'gen_ai.conversation.id': conversationId,
      'agent.run.status': status, 'gen_ai.usage.input_tokens': usage?.inputTokens, 'gen_ai.usage.output_tokens': usage?.outputTokens,
      'gen_ai.usage.cost_usd': usage?.costUsd, 'error.type': error }) };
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

/** @deprecated Part of the older browser ingress; use the `ingest` option of
 * `mountObservabilityRoutes` from `@jini-ai/observability/routes`. */
export function finishedOperation({ event, timing }: { event: TimedBrowserEvent; timing: Timing }): FinishedOperation {
  return { ...work(event), startedAt: timing.startedAt, durationMs: timing.durationMs };
}
