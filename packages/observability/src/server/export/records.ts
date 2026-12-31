import { recordedOutcome } from '@jini-ai/core/contracts/observability-module';
/** @file Builds export records from the closed field lists in core. Every field is copied by name
 * and checked; nothing is spread from what a caller passed, and there is no field for prompt, reply or
 * cost. An error's message and stack arrive here already masked. */
import { createHash, randomBytes } from 'node:crypto';
import { describeErrorParts } from '@jini-ai/core';
import type { AiTokenUsage } from '@jini-ai/core/contracts/ai-trace';
import type { MetricInput, MetricOptions } from '@jini-ai/core/contracts/observability';
import type {
  AiExportFields, ExportedAiDetails, ExportedMetric, ExportedMetricDimensions, ExportedRecordBase, ExportedSpan,
  ExportedError,
} from '@jini-ai/core/contracts/observability-module';
import { safeModel, safeName, safeRoute } from './names.js';

export const mintTraceId = (): string => randomBytes(16).toString('hex');
export const mintSpanId = (): string => randomBytes(8).toString('hex');

/** Keeps a 32-hex id. Any other text becomes one derived from it, so spans of a run still join. */
export function hexTraceId(value: string): string {
  return /^[0-9a-f]{32}$/.test(value) ? value : createHash('sha256').update(value).digest('hex').slice(0, 32);
}

function count(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function copiedUsage(usage: Partial<AiTokenUsage>): AiTokenUsage {
  return {
    inputTokens: count(usage.inputTokens), outputTokens: count(usage.outputTokens),
    cacheReadTokens: count(usage.cacheReadTokens), cacheWriteTokens: count(usage.cacheWriteTokens),
    reasoningTokens: count(usage.reasoningTokens),
  };
}

/** A key that is present applies to this span; its value is `null` when nothing safe is known. */
export interface AiFacts {
  readonly provider?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly toolName?: string | undefined;
  readonly usage?: Partial<AiTokenUsage> | null | undefined;
}

function modelDetails(facts: AiFacts): ExportedAiDetails {
  return {
    ...('provider' in facts ? { provider: safeName(facts.provider) ?? null } : {}),
    ...('model' in facts ? { model: safeModel(facts.model) ?? null } : {}),
  };
}

function usageDetails({ usage }: AiFacts): ExportedAiDetails {
  if (usage === undefined) return {};
  return { usage: usage === null ? null : copiedUsage(usage) };
}

/** Only what the host allowed. Absent when that leaves nothing. */
export function aiDetails(allowed: AiExportFields, facts: AiFacts): ExportedAiDetails | undefined {
  const details: ExportedAiDetails = {
    ...(allowed.model ? modelDetails(facts) : {}),
    ...(allowed.toolNames && 'toolName' in facts ? { toolName: safeModel(facts.toolName) ?? null } : {}),
    ...(allowed.tokens ? usageDetails(facts) : {}),
  };
  return Object.keys(details).length === 0 ? undefined : details;
}

export type SpanFields = Omit<ExportedSpan, 'kind' | 'agentId' | 'ai' | keyof ExportedRecordBase> & {
  readonly agentId?: string | undefined;
  readonly ai?: ExportedAiDetails | undefined;
};

export function spanRecord(base: ExportedRecordBase, fields: SpanFields): ExportedSpan {
  const { agentId, ai, durationMs } = fields;
  const result = recordedOutcome({ outcome: fields.outcome, failed: fields.failed, code: fields.errorCode });
  return {
    kind: 'span', at: base.at, appVersion: base.appVersion, role: base.role,
    traceId: fields.traceId, spanId: fields.spanId, parentSpanId: fields.parentSpanId,
    operation: fields.operation, name: fields.name,
    ...(fields.errorMessage === undefined ? {} : { errorMessage: fields.errorMessage }),
    durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0,
    ...result, outcome: fields.outcome, failed: fields.failed || ['refused', 'failed', 'limited'].includes(result.result), errorCode: fields.errorCode,
    ...(fields.dbCalls === undefined ? {} : { dbCalls: fields.dbCalls }),
    ...(fields.dbTimeMs === undefined ? {} : { dbTimeMs: fields.dbTimeMs }),
    ...(agentId === undefined ? {} : { agentId }),
    ...(ai === undefined ? {} : { ai }),
  };
}

/** Attribute keys the engine writes, and the dimension each is sent as. No other key is sent. */
const DIMENSION_KEYS: Readonly<Record<string, keyof ExportedMetricDimensions>> = {
  agentId: 'agentId', provider: 'provider', model: 'model', toolName: 'toolName', 'tool.id': 'toolName',
  operation: 'operation', 'operation.name': 'operation', route: 'route', 'http.route': 'route',
  jobName: 'jobName', outcome: 'outcome', 'agent.run.status': 'outcome', origin: 'origin',
};

const DIMENSION_CHECKS: Readonly<Record<keyof ExportedMetricDimensions, {
  readonly needs?: 'model' | 'toolNames'; readonly read: (value: unknown) => string | undefined;
}>> = {
  agentId: { read: safeName }, provider: { needs: 'model', read: safeName },
  model: { needs: 'model', read: safeModel }, toolName: { needs: 'toolNames', read: safeModel },
  operation: { read: safeName }, route: { read: safeRoute }, jobName: { read: safeName },
  outcome: { read: safeName }, origin: { read: safeName },
};

function dimensions(attributes: Readonly<Record<string, unknown>>, allowed: AiExportFields): ExportedMetricDimensions {
  const found: Partial<Record<keyof ExportedMetricDimensions, string>> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (!Object.hasOwn(DIMENSION_KEYS, key)) continue;
    const dimension = DIMENSION_KEYS[key]!;
    const { needs, read } = DIMENSION_CHECKS[dimension];
    const text = needs === undefined || allowed[needs] ? read(value) : undefined;
    if (text !== undefined) found[dimension] = text;
  }
  return found;
}

/** Cost is never sent, and token counts only when the host allows them. */
function metricName(name: string, allowed: AiExportFields): string | undefined {
  if (/cost/i.test(name) || (!allowed.tokens && /token/i.test(name))) return undefined;
  return safeName(name);
}

export function metricRecord(base: ExportedRecordBase, allowed: AiExportFields, { input, options }: {
  readonly input: MetricInput; readonly options: MetricOptions;
}): ExportedMetric | undefined {
  const name = metricName(input.name, allowed);
  if (name === undefined || !Number.isFinite(input.value)) return undefined;
  const sent = dimensions(options.attributes ?? {}, allowed);
  return {
    kind: 'metric', at: base.at, appVersion: base.appVersion, role: base.role,
    name, type: options.kind ?? 'gauge', value: input.value, unit: safeName(options.unit) ?? null,
    ...(Object.keys(sent).length === 0 ? {} : { dimensions: sent }),
  };
}

export interface ErrorFields {
  /** The id the saved copy is grouped under: `exportedGroupId`. */
  readonly groupId: string;
  readonly type: unknown;
  readonly code: unknown;
  readonly origin: unknown;
  readonly traceId: string | null | undefined;
  /** Masked by `exportedThrownText`; `null` when the app saves no error text. */
  readonly message: string | null;
  readonly stack: string | null;
}

export function errorRecord(base: ExportedRecordBase, fields: ErrorFields): ExportedError {
  const type = safeName(fields.type) ?? 'Error';
  const code = safeName(fields.code) ?? null;
  return {
    kind: 'error', at: base.at, appVersion: base.appVersion, role: base.role,
    groupId: fields.groupId,
    origin: safeName(fields.origin) ?? null, type, code,
    traceId: typeof fields.traceId === 'string' ? hexTraceId(fields.traceId) : null,
    message: fields.message, stack: fields.stack,
  };
}

/** The class label and approved code of a thrown value. */
export function errorLabels(error: unknown): { readonly type: string; readonly code: string | null } {
  const { label, code } = describeErrorParts({ err: error });
  return { type: label, code: code ?? null };
}

/** For a span: the code, or the class label of a value that has none. `null` without an error. */
export function spanErrorCode(error: unknown): string | null {
  if (error === undefined) return null;
  const { type, code } = errorLabels(error);
  return safeName(code ?? type) ?? null;
}
