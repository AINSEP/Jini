import { AdminApiError, describeApiError } from '@jini-ai/core/admin-runtime';

/** The host's request error carries an HTTP status, whichever error class the host uses. */
function isRequestFailure({ e }: { e: unknown }, _optional: Record<string, never> = {}): boolean {
  return e instanceof AdminApiError || (e instanceof Error && 'status' in e && typeof e.status === 'number');
}

/** Appends the error's code, so the person can quote it, unless the text already names it. */
export function withErrorCode({ text, e }: { text: string; e: unknown }, _optional: Record<string, never> = {}): string {
  const code = e instanceof Error && 'code' in e && typeof e.code === 'string' ? e.code : '';
  return code && !text.includes(code) ? `${text} (${code})` : text;
}

/**
 * Why a screen's read failed: a request error's own words and code. Anything else is not approved
 * copy, so `describeApiError` shows the fallback and logs it.
 */
export function describeLoadError({ e, fallback }: { e: unknown; fallback: string }, _optional: Record<string, never> = {}): string {
  const text = e instanceof Error && isRequestFailure({ e }) ? e.message || fallback : describeApiError({ e, fallback });
  return withErrorCode({ text, e });
}


/** A known record disappearing from an editor read uses the host transport's HTTP status. */
export function isReadNotFound({ error }: { error: unknown }): error is Error & { status: 404 } {
  return error instanceof Error && 'status' in error && error.status === 404;
}
