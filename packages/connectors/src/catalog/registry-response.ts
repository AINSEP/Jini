import { ConnectorError } from '../core/errors.js';
import { MAX_REGISTRY_ROWS, RegistryResponseSchema, type RegistryResponse } from './normalize.js';
import type { RegistryClientDeps } from './registry-client.js';

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

// Only this module creates response errors whose messages are suitable for callers.
export class RegistryResponseError extends ConnectorError {}

function invalidResponse(message: string, cause?: unknown): ConnectorError {
  return new RegistryResponseError({ code: 'CONNECTOR_REGISTRY_INVALID_RESPONSE', message, cause });
}

async function readBody(body: ReadableStream<Uint8Array>, maxBytes: number, signal: AbortSignal): Promise<string> {
  const reader = body.getReader();
  // Cancel a pending read even when the host transport does not observe the signal.
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        throw new RegistryResponseError({
          code: 'CONNECTOR_REGISTRY_TOO_LARGE',
          message: `The connector registry response exceeds ${maxBytes} bytes`,
        });
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function validatePage(text: string): RegistryResponse {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (cause) {
    throw invalidResponse('The connector registry response contains invalid JSON', cause);
  }
  const parsed = RegistryResponseSchema.safeParse(payload);
  if (parsed.success) return parsed.data;
  if (parsed.error.issues.some((issue) => issue.code === 'too_big' && issue.path[0] === 'servers')) {
    throw new RegistryResponseError({
      code: 'CONNECTOR_REGISTRY_TOO_LARGE',
      message: `The connector registry page exceeds ${MAX_REGISTRY_ROWS} entries`,
    });
  }
  throw invalidResponse('The connector registry response did not match its documented page shape', parsed.error);
}

async function fetchBody(deps: RegistryClientDeps, url: string, signal: AbortSignal): Promise<RegistryResponse> {
  const response = await deps.fetch({ url, signal });
  if (signal.aborted || !response.ok) {
    // Release unused bodies on HTTP failures and on transports that return after cancellation.
    void response.body?.cancel().catch(() => undefined);
    signal.throwIfAborted();
    throw new RegistryResponseError({
      code: 'CONNECTOR_REGISTRY_UNAVAILABLE',
      message: `the registry responded with HTTP ${response.status}`,
    });
  }
  if (response.body === null || response.body === undefined) {
    throw invalidResponse('The connector registry transport returned no readable response body');
  }
  return validatePage(await readBody(response.body, deps.maxResponseBytes ?? DEFAULT_MAX_BYTES, signal));
}

export async function readRegistryPage(deps: RegistryClientDeps, url: string): Promise<RegistryResponse> {
  const controller = new AbortController();
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new RegistryResponseError({
        code: 'CONNECTOR_REGISTRY_TIMEOUT',
        message: `The connector registry did not finish responding within ${timeoutMs} ms`,
      });
      reject(error);
      controller.abort(error);
    }, timeoutMs);
  });
  try {
    // Also bound callers whose injected transport fails to settle after it is aborted.
    return await Promise.race([fetchBody(deps, url, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
