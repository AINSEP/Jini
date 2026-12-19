/**
 * @file W3C trace-context helpers for the opt-in UI tracing primitives.
 * Pure helpers over identifiers supplied by the caller.
 */
import type { TraceIds } from '@jini-ai/core/contracts/observability';

export type TraceIdsLike = TraceIds;

const TRACE_ID = /^[a-f0-9]{32}$/;
const SPAN_ID = /^[a-f0-9]{16}$/;
const ALL_ZERO = /^0+$/;
const TRACEPARENT = /^00-([a-f0-9]{32})-([a-f0-9]{16})-[a-f0-9]{2}$/;

/**
 * `traceparent` for `ids`, or `undefined` when either id is not the lower-case
 * hex W3C requires (or is all zeros, which the spec forbids). Version `00`;
 * the sampled flag defaults to `01`.
 * @complexity O(1).
 */
export function formatTraceparent(
  { ids, sampled = true }: { readonly ids: TraceIdsLike; readonly sampled?: boolean },
  _optional: Record<string, never> = {},
): string | undefined {
  const { traceId, spanId } = ids;
  if (!TRACE_ID.test(traceId) || !SPAN_ID.test(spanId)) return undefined;
  if (ALL_ZERO.test(traceId) || ALL_ZERO.test(spanId)) return undefined;
  return `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;
}

/**
 * Reads identifiers from a valid version 00 traceparent.
 * @complexity O(1).
 */
export function parseTraceparent(
  { value }: { readonly value: string },
  _optional: Record<string, never> = {},
): TraceIdsLike | undefined {
  const match = TRACEPARENT.exec(value);
  if (!match) return undefined;
  const traceId = match[1]!;
  const spanId = match[2]!;
  if (ALL_ZERO.test(traceId) || ALL_ZERO.test(spanId)) return undefined;
  return { traceId, spanId };
}
