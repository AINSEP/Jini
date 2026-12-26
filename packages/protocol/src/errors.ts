import type { JsonValue } from './json.js';

/**
 * Cross-product error codes meaningful to any @jini-ai/* consumer. Kept small and
 * closed to genuinely generic HTTP/tool-boundary failures. Packs and products
 * define their own codes on top; `ApiErrorCode` stays an open string type
 * (not a closed union) so a pack's own codes type-check without a kernel edit.
 */
export const GENERIC_ERROR_CODES = [
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'VALIDATION_FAILED',
  'RATE_LIMITED',
  'UPSTREAM_UNAVAILABLE',
  'TOOL_TOKEN_MISSING',
  'TOOL_TOKEN_INVALID',
  'TOOL_TOKEN_EXPIRED',
  'TOOL_ENDPOINT_DENIED',
  'TOOL_OPERATION_DENIED',
  'TOOL_NOT_AVAILABLE',
  'UNKNOWN_TOOL',
  'INTERNAL_ERROR',
] as const;

export type GenericErrorCode = (typeof GENERIC_ERROR_CODES)[number];

export type ApiErrorCode = GenericErrorCode | (string & {});

export interface ApiError {
  code: ApiErrorCode;
  message: string;
  details?: JsonValue;
  retryable?: boolean;
  requestId?: string;
}

export interface ApiErrorResponse {
  error: ApiError;
}

/** Process exit observed by the run driver before the agent completed its turn. */
export interface RunProcessExitCause {
  readonly kind: 'process_exit';
  readonly stage: 'child_close';
  readonly code: number | null;
  readonly signal: string | null;
}

/** Transport-neutral error payload carried on a run's `error` event. */
export interface RunErrorPayload {
  /** Structural wire view of core's FailureRecord. Protocol cannot import other packages. */
  failure?: {
    readonly code: string;
    readonly status?: number;
    readonly vendorMessage?: string;
    readonly stderrTail?: string;
    readonly exitCode?: number;
    readonly signal?: string;
    readonly runId?: string;
    readonly nativeEventType?: string;
    readonly nativeThreadId?: string;
    readonly nativeEventText?: string;
  };
  message: string;
  /** `message` is, or quotes, model output, a raw response body or process output. It is shown
   * live, and a trace saves it only under full content capture. */
  messageIsOutput?: true;
  cause?: RunProcessExitCause;
  error?: ApiError;
  /** When a spent plan limit resets, in epoch milliseconds. Absent when the agent did not say. */
  resetsAtMs?: number;
}

export function createApiError(
  { code, message }: Pick<ApiError, 'code' | 'message'>,
  optionalArgs: Omit<ApiError, 'code' | 'message'> = {},
): ApiError {
  return { code, message, ...optionalArgs };
}

export function createApiErrorResponse({ error }: { error: ApiError }, _optional: Record<string, never> = {}): ApiErrorResponse {
  return { error };
}

/** Client-side view of either generation of the JSON error envelope. */
export interface DecodedApiError {
  message: string;
  errorId?: string;
  code?: string;
  details?: unknown;
  retryable?: boolean;
  requestId?: string;
}

/** Arrays are not error envelopes; both the outer body and nested error use this shape check. */
function errorRecordOf({ value }: { value: unknown }, _optional: Record<string, never> = {}): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Decode legacy string errors and canonical nested errors without stringifying arbitrary objects.
 * @param requiredArgs - Untrusted parsed response body.
 * @param optionalArgs - Caller-owned fallback copy (for example one containing the HTTP status).
 * @returns Safe message and optional wire metadata; malformed bodies use the fallback.
 * @complexity O(1) time and space; details are retained without copying.
 */
export function decodeApiError(
  { body }: { body: unknown },
  { fallbackMessage = 'The server did not give a reason for this response. Check whether the change was saved before trying again.' }: { fallbackMessage?: string } = {},
): DecodedApiError {
  const record = errorRecordOf({ value: body });
  if (!record) return { message: fallbackMessage };
  const error = errorRecordOf({ value: record.error }) ?? record;
  // Share/import routes use a flat code/message envelope; keep legacy string-error precedence.
  const flatMessage = typeof record.error === 'string' ? record.error : record.message;
  const message = error === record ? flatMessage : error.message;
  const details = errorRecordOf({ value: error.details });
  const errorId = [record.errorId, error.errorId, details?.errorId].find(value => typeof value === 'string');
  return {
    ...(errorId === undefined ? {} : { errorId }),
    message: typeof message === 'string' ? message : fallbackMessage,
    ...decodeErrorMetadata({ error }),
  };
}

function decodeErrorMetadata({ error }: { error: Record<string, unknown> }, _optional = {}): Omit<DecodedApiError, 'message'> {
  return {
    ...(typeof error.code === 'string' ? { code: error.code } : {}),
    ...(error.details !== undefined ? { details: error.details } : {}),
    ...(typeof error.retryable === 'boolean' ? { retryable: error.retryable } : {}),
    ...(typeof error.requestId === 'string' ? { requestId: error.requestId } : {}),
  };
}
