/**
 * @file Request-ID resolution for inbound HTTP (Reliability: structured logging + request IDs).
 * Pure rules only; the host's request-tracking middleware applies them, because that middleware is
 * registered first in the host app and so sees every request — including ones the serving gate
 * rejects and 404s — that a log/trace join would need.
 */
import { randomUUID } from "node:crypto";

/** The header read from the request and echoed on the response (the de-facto proxy convention). */
export const REQUEST_ID_HEADER = "x-request-id";

/**
 * A proxy's or caller's id is reused only when it is short and log-safe: anything else could forge
 * or split a log line keyed on it, or blow up the cardinality of whatever stores it. Bounded at 128,
 * which fits UUIDs, ULIDs and the common edge-proxy formats.
 */
const UNSAFE_ID_CHAR = /[^A-Za-z0-9._:-]/;

function safeInboundId(header: string | readonly string[] | undefined, maxLength: number): header is string {
  return typeof header === 'string' && header.length > 0 && header.length <= maxLength && !UNSAFE_ID_CHAR.test(header);
}

/** Reuses a safe inbound `x-request-id`, else mints one (UUID v4 by default). */
export function resolveRequestId(
  required: { header: string | string[] | undefined },
  { mint = randomUUID }: { mint?: () => string } = {},
): string {
  const { header } = required;
  return safeInboundId(header, 128) ? header : mint();
}

export interface ResolvedTraceIds {
  readonly requestId: string;
  readonly correlationId: string;
  readonly traceId: string;
}

type TraceHeaders = Headers | Readonly<Record<string, string | string[] | undefined>>;

function idHeader(headers: TraceHeaders, name: string): string | string[] | undefined {
  return headers instanceof Headers ? headers.get(name) ?? undefined : headers[name];
}

function resolveLongId(header: string | string[] | undefined, mint: () => string): string {
  return safeInboundId(header, 256) ? header : mint();
}

/** Validates the three inbound IDs independently; repeated or invalid values are never joined. */
export function resolveTraceIds(headers: TraceHeaders, { mint = randomUUID }: { mint?: () => string } = {}): ResolvedTraceIds {
  return {
    requestId: resolveRequestId({ header: idHeader(headers, REQUEST_ID_HEADER) }, { mint }),
    correlationId: resolveLongId(idHeader(headers, 'x-correlation-id'), mint),
    traceId: resolveLongId(idHeader(headers, 'x-trace-id'), mint),
  };
}
