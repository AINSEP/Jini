import { isNonArrayRecord } from '@jini-ai/core';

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
  return {
    message: nested ? error.message : outer.error,
    code: typeof error.code === 'string' ? error.code : undefined,
    detail: nested ? details.detail : outer.detail,
    errorId: [outer.errorId, error.errorId, details.errorId].find(value => typeof value === 'string'),
    requestId: error.requestId,
  };
}
