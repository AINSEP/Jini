import type { ConnectionTestKind } from '@jini-ai/core/contracts/agents';
/** Maximum bytes retained from an upstream provider's error response. */
export const MAX_PROVIDER_ERROR_BYTES = 64 * 1024;

/** Collects a bounded response, refusing excess bytes and closing the iterator on every exit.
 * Errors contain no upstream content. O(bytes) time/space, bounded by maxBytes. */
export async function readProviderResponseText(
  { body }: { body: AsyncIterable<Uint8Array | string> },
  { maxBytes = MAX_PROVIDER_ERROR_BYTES }: { maxBytes?: number } = {},
): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Invalid provider response limit');
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of body) {
      size += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength;
      if (size > maxBytes) throw new Error('Provider response exceeded the byte limit');
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
    }
  } catch (cause) {
    throw new Error('Provider response could not be read within the byte limit', { cause });
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

/** Extracts an upstream error message or a trimmed, bounded raw response. */
export function extractProviderErrorDetail({ rawText }: { rawText: string }, _optional: Record<string, never> = {}): string {
  return providerErrorDetail({ rawText }).detail;
}

/** The same detail, marked `messageIsOutput` when it is the raw body: only `error.message` is a
 * field the provider wrote as an error message, and a raw body can quote the request. */
export function providerErrorDetail({ rawText }: { rawText: string }, _optional: Record<string, never> = {}): { detail: string; messageIsOutput?: true } {
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const error: unknown = (parsed as Record<string, unknown>).error;
      if (typeof error === 'object' && error !== null && !Array.isArray(error) && typeof (error as Record<string, unknown>).message === 'string') {
        return { detail: (error as { message: string }).message };
      }
    }
  } catch {
    // Non-JSON error body — fall through to the raw text below.
  }
  return { detail: rawText.trim().slice(0, 500), messageIsOutput: true };
}

export function providerStatusKind({ status }: { status: number }, _options = {}): ConnectionTestKind {
  if (status === 401) return 'auth_failed';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'invalid_base_url';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'upstream_unavailable';
  return 'unknown';
}

function nonBlankErrorMessage({ value }: { value: unknown }, _options = {}): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function nestedProviderErrorMessage({ error }: { error: unknown }, _optional = {}): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  return nonBlankErrorMessage({ value: (error as { message?: unknown }).message });
}

/** Settings probes also accept string/root error messages and keep their original 240-character fallback. */
export function extractParsedProviderErrorDetail({ data, rawText }: { data: unknown; rawText: string }, _options = {}): string {
  const obj = data && typeof data === 'object' ? data as { error?: unknown; message?: unknown } : null;
  const error = obj ? obj.error : null;
  if (typeof error === 'string') return error;
  const nested = nestedProviderErrorMessage({ error });
  if (nested !== undefined) return nested;
  const message = nonBlankErrorMessage({ value: obj ? obj.message : null });
  return message ?? rawText.trim().slice(0, 240);
}

const INVALID_BASE_URL_NETWORK_CODES: ReadonlySet<string | undefined> = new Set<string | undefined>(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']);

export function providerNetworkErrorKind({ err }: { err: unknown }, _options = {}): ConnectionTestKind {
  if (err instanceof Error) {
    if (err.name === 'AbortError') return 'timeout';
    const cause = (err as { cause?: { code?: string } }).cause;
    const code = cause?.code;
    if (INVALID_BASE_URL_NETWORK_CODES.has(code)) {
      return 'invalid_base_url';
    }
  }
  return 'unknown';
}


/** Keep the original generic AbortError for caller cancellation and timeout alike. */
export function createProviderDeadline({ timeoutMs }: { timeoutMs: number }, { signal }: { signal?: AbortSignal } = {}): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const abortFromParent = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abortFromParent, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    dispose: () => { clearTimeout(timer); signal?.removeEventListener('abort', abortFromParent); },
  };
}
