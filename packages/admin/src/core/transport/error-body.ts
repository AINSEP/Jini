import { isNonArrayRecord } from '@jini-ai/core';
import { decodeApiError } from '@jini-ai/protocol';

function errorRecord(value: unknown): Record<string, unknown> | undefined {
  const candidate = { value };
  return isNonArrayRecord(candidate) ? candidate.value : undefined;
}

/** Read both wire shapes without mutating the body kept by the transport. */
export function readAdminErrorBody(body: unknown): {
  message: unknown; code: string | undefined; detail: unknown; errorId: string | undefined; requestId: unknown;
} {
  const outer = errorRecord(body) ?? {};
  const nested = errorRecord(outer.error);
  const error = nested ?? outer;
  const details = errorRecord(error.details) ?? {};
  // The shared decoder owns where each envelope keeps its words, code and incident id.
  const { message, code, errorId } = decodeApiError({ body }, { fallbackMessage: '' });
  return {
    message: message || undefined,
    code,
    detail: nested ? details.detail : outer.detail,
    errorId,
    requestId: error.requestId,
  };
}
