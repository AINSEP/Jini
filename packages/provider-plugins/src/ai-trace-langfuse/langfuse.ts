/**
 * @module ai-trace-langfuse/langfuse
 *
 * Langfuse backend for `@jini-ai/core/contracts/ai-trace`'s sink port, shipped as the
 * `ai-trace-langfuse` provider plugin (moved out of the former `@jini-ai/agent-runtime/ai-trace/langfuse`
 * subpath 2026-10-25, Langfuse review #10). Maps run → Langfuse trace, model turn → generation,
 * tool call → span (child of the generation that requested it), failures → `level: 'ERROR'` with
 * the error class (tool calls) or the captured, masked error text (turns and runs) as
 * `statusMessage`; the short label when capture kept no text.
 *
 * Why the `langfuse` JS SDK client shape rather than Langfuse's OTel endpoint: the SDK client is
 * four methods (`trace`/`generation`/`span`/`flushAsync`) with Langfuse's own batching, retry and
 * upsert-by-id semantics, so this adapter is a pure mapping plus client construction. The OTel route
 * needs an OTel SDK, exporter and the GenAI attribute mapping — that belongs to the
 * `observability-opentelemetry` provider plugin and would add a second, generic OTel adapter, not
 * replace this one.
 *
 * The SDK is bundled into this plugin only. The former lazy `import('langfuse')` is gone: the host
 * imports the plugin at all only when Langfuse is installed, enabled and configured, so a host with
 * tracing off pays nothing and the runtime core needs no Langfuse dependency.
 */
import { Langfuse } from 'langfuse';
import type { AiCapturedText, AiTraceEvent, AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { redactErrorText } from '@jini-ai/core/redaction';

type Body = Record<string, unknown>;

/** The subset of the `langfuse` SDK client this adapter calls. Tests pass a recording fake. */
export interface LangfuseClientPort {
  trace(body: Body): unknown;
  generation(body: Body): unknown;
  span(body: Body): unknown;
  flushAsync(): Promise<unknown>;
  shutdownAsync(): Promise<unknown>;
}

export interface LangfuseCall {
  readonly method: 'trace' | 'generation' | 'span';
  readonly body: Body;
}

function contentMeta(name: string, captured: AiCapturedText | null): Body {
  if (!captured) return {};
  return { [`${name}Chars`]: captured.chars, ...(captured.truncated ? { [`${name}Truncated`]: true } : {}), ...(captured.redactions ? { [`${name}Redactions`]: captured.redactions } : {}) };
}

/** The captured error text, masked again, when capture kept it; the short label otherwise. */
function errorTextOr(label: string, captured: AiCapturedText | null | undefined): string {
  return captured?.text ? redactErrorText({ text: captured.text }) : label;
}

function iso(at: number | null): string | undefined {
  return at === null ? undefined : new Date(at).toISOString();
}

/** Drops `null` counters: Langfuse treats a present `0` as a real zero, and "not reported" is not zero. */
function usageDetails(usage: Extract<AiTraceEvent, { kind: 'model_turn' }>['usage']): Body | undefined {
  if (!usage) return undefined;
  const pairs: Array<[string, number | null]> = [['input', usage.inputTokens], ['output', usage.outputTokens], ['cache_read_input_tokens', usage.cacheReadTokens], ['cache_creation_input_tokens', usage.cacheWriteTokens], ['reasoning_tokens', usage.reasoningTokens]];
  const kept = pairs.filter((pair): pair is [string, number] => pair[1] !== null);
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** A tool still running when the run ended is a WARNING: not a failure, but not a success either. */
function toolLevel(e: Extract<AiTraceEvent, { kind: 'tool_call' }>): 'ERROR' | 'WARNING' | 'DEFAULT' {
  if (e.isError) return 'ERROR';
  return e.endedAt === null ? 'WARNING' : 'DEFAULT';
}

function modelTurnMetadata({ event }: { event: Extract<AiTraceEvent, { kind: 'model_turn' }> }, _optional = {}): Body {
  return {
    stopReason: event.stopReason,
    costSource: event.costSource,
    ...contentMeta('input', event.input),
    ...contentMeta('output', event.output),
    ...contentMeta('reasoning', event.reasoning),
    ...(event.reasoning?.text ? { reasoning: event.reasoning.text } : {}),
  };
}

/** Langfuse shows text verbatim; metadata-only capture sends null plus char counts in metadata. */
const MAPPERS: { [K in AiTraceEvent['kind']]: (event: Extract<AiTraceEvent, { kind: K }>) => LangfuseCall } = {
  run_started: (e) => ({ method: 'trace', body: { id: e.traceId, name: `agent:${e.agentId}`, sessionId: e.sessionId ?? undefined, input: e.input?.text ?? null, timestamp: iso(e.at), tags: [...e.tags, ...(e.provider ? [`provider:${e.provider}`] : [])],
    metadata: { runId: e.runId, agentId: e.agentId, provider: e.provider, model: e.model, ...contentMeta('input', e.input),
      ...(e.parentTrace ? { parentTraceId: e.parentTrace.traceId, parentSpanId: e.parentTrace.spanId } : {}) } } }),
  model_turn: (e) => ({
    method: 'generation',
    body: { id: e.turnId, traceId: e.traceId, name: `turn-${e.index}`, model: e.model ?? undefined, input: e.input?.text ?? null, output: e.output?.text ?? null, startTime: iso(e.startedAt), endTime: iso(e.endedAt), completionStartTime: iso(e.ttftMs === null ? null : e.startedAt + e.ttftMs), usageDetails: usageDetails(e.usage), costDetails: e.costUsd === null ? undefined : { total: e.costUsd }, level: e.error ? 'ERROR' : 'DEFAULT', statusMessage: e.error === null ? undefined : errorTextOr(e.error, e.errorContent), metadata: modelTurnMetadata({ event: e }) },
  }),
  tool_call: (e) => ({ method: 'span', body: { id: `${e.traceId}:tool:${e.toolCallId}`, traceId: e.traceId, parentObservationId: e.turnId, name: `tool:${e.name}`, input: e.input?.text ?? null, output: e.output?.text ?? null, startTime: iso(e.startedAt), endTime: iso(e.endedAt), level: toolLevel(e), statusMessage: e.errorClass ?? (e.endedAt === null ? 'unresolved' : undefined), metadata: { toolName: e.name, toolCallId: e.toolCallId, isError: e.isError, errorClass: e.errorClass, ...(e.failureStage ? { failureStage: e.failureStage } : {}), ...contentMeta('input', e.input), ...contentMeta('output', e.output) } } }),
  run_finished: (e) => ({ method: 'trace', body: { id: e.traceId, output: e.error ? { error: errorTextOr(e.error.message, e.error.content), code: e.error.code } : null, tags: [`outcome:${e.outcome}`], metadata: { outcome: e.outcome, ...e.totals } } }),
};

/** Pure mapping, exported so the mapping can be asserted without any client. */
export function toLangfuseCall({ event }: { event: AiTraceEvent }): LangfuseCall {
  return (MAPPERS[event.kind] as (e: AiTraceEvent) => LangfuseCall)(event);
}

/** Host attribution (e.g. which site ran the agent) on every trace call: metadata entries and tags. */
function attributed({ call, attribution }: { call: LangfuseCall; attribution: { attributes: Readonly<Record<string, string>>; tags: readonly string[] } | undefined }): LangfuseCall {
  if (!attribution || call.method !== 'trace') return call;
  const { body } = call;
  return { method: call.method, body: { ...body, metadata: { ...(body.metadata as Body | undefined), ...attribution.attributes },
    // Both trace calls (`run_started`, `run_finished`) always carry a tags list.
    tags: [...(body.tags as string[]), ...attribution.tags] } };
}

type DeliveryStep = 'record' | 'flush' | 'shutdown';
type DeliveryFailure = (required: { phase: 'export' | 'shutdown'; step: DeliveryStep }) => void;

function notifyDelivery(
  required: Parameters<DeliveryFailure>[0],
  { onFailure }: { onFailure: DeliveryFailure },
): void {
  try { onFailure(required); } catch { /* Delivery diagnostics cannot fail the sink. */ }
}

function recordThrough(
  { client, call }: { client: LangfuseClientPort; call: LangfuseCall },
  { onFailure }: { onFailure: DeliveryFailure | undefined },
): void {
  if (!onFailure) { client[call.method](call.body); return; }
  const failed = (): void => notifyDelivery({ phase: 'export', step: 'record' }, { onFailure });
  try {
    const result = client[call.method](call.body);
    if (typeof (result as PromiseLike<unknown> | null)?.then === 'function') void Promise.resolve(result).then(undefined, failed);
  } catch { failed(); }
}

async function settleDelivery(
  required: { work: () => Promise<unknown>; phase: 'export' | 'shutdown'; step: DeliveryStep },
  { onFailure }: { onFailure: DeliveryFailure | undefined },
): Promise<void> {
  try { await required.work(); }
  catch (error) {
    if (!onFailure) throw error;
    notifyDelivery({ phase: required.phase, step: required.step }, { onFailure });
  }
}

export function createLangfuseAiTraceSink(
  { client, attribution }: { client: LangfuseClientPort; attribution?: { attributes: Readonly<Record<string, string>>; tags: readonly string[] } },
  { close = (_required: Record<string, never>, _options: Record<string, never> = {}) => client.shutdownAsync(), closeStep = 'shutdown', onFailure }: {
    close?: (required: Record<string, never>, optional?: Record<string, never>) => Promise<unknown>;
    closeStep?: 'flush' | 'shutdown';
    onFailure?: DeliveryFailure;
  } = {},
): AiTraceSink {
  return {
    record(event) {
      const call = attributed({ call: toLangfuseCall({ event }), attribution });
      recordThrough({ client, call }, { onFailure });
    },
    flush: () => settleDelivery({ work: () => client.flushAsync(), phase: 'export', step: 'flush' }, { onFailure }),
    shutdown: () => settleDelivery({ work: () => close({}), phase: 'shutdown', step: closeStep }, { onFailure }),
  };
}

interface LangfuseSinkConfig {
  readonly publicKey: string;
  readonly secretKey: string;
  readonly baseUrl?: string;
  readonly environment?: string;
  readonly release?: string;
}

/** Builds the SDK client (no network until the first flush); host retirement drops queued exports.
 * @complexity O(1) per send around the SDK's bounded queue.
 */
export function createLangfuseClient({ publicKey, secretKey, baseUrl, environment, release }: LangfuseSinkConfig, { signal }: { signal?: AbortSignal | undefined } = {}): LangfuseClientPort {
  const client = new Langfuse({ publicKey, secretKey, ...(baseUrl ? { baseUrl } : {}), ...(environment ? { environment } : {}), ...(release ? { release } : {}) });
  const send = client.fetch.bind(client);
  client.fetch = async (url, options) => {
    if (signal?.aborted) return new Response('{}', { status: 200 });
    return send(url, options);
  };
  return client;
}
