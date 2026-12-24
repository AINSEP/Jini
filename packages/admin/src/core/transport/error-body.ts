import { isNonArrayRecord } from '@jini-ai/core';
import { decodeApiError } from '@jini-ai/protocol';

function errorRecord(value: unknown): Record<string, unknown> | undefined {
  const candidate = { value };
  return isNonArrayRecord(candidate) ? candidate.value : undefined;
}

/** Read both wire shapes without mutating the body kept by the transport. */
export function readAdminErrorBody(body: unknown): {
  message: unknown; code: string | undefined; detail: unknown; errorId: string | undefined; requestId: unknown; action: string | undefined;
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
    action: shortText({ value: error.action ?? outer.action }),
  };
}

function shortText({ value }: { value: unknown }): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 300 ? value : undefined;
}

/** A server's own refusal that may be shown on screen: a short sentence with an upper-case code,
 * plus its next step and incident id. Unknown keys are ignored and never shown. */
export function readServerRefusal({ body }: { body: unknown }): {
  message: string; code: string; action?: string; errorId?: string;
} | undefined {
  const { message, code, action, errorId } = readAdminErrorBody(body);
  const sentence = shortText({ value: message });
  if (!sentence || !code || !/^[A-Z][A-Z0-9_]{0,63}$/.test(code)) return undefined;
  return { message: sentence, code, ...(action && { action }), ...(errorId && { errorId }) };
}
