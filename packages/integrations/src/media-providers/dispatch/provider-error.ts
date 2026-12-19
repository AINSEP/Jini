export type MediaProviderErrorCode =
  | 'missing_credential' | 'invalid_request' | 'provider_http'
  | 'invalid_response' | 'invalid_download_url' | 'download_failed'
  | 'size_limit' | 'request_failed' | 'cancelled'
  | 'invalid_job' | 'job_mismatch' | 'job_failed';

export class MediaProviderError extends Error {
  constructor(
    readonly code: MediaProviderErrorCode,
    message: string,
    readonly jobId?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'MediaProviderError';
  }
}

export function mediaTransportError(provider: string, cause: unknown, signal?: AbortSignal): MediaProviderError {
  // Caller cancellation takes precedence over the transport wrapper's generic error.
  if (signal?.aborted) return new MediaProviderError('cancelled', provider + ' request was cancelled.', undefined, { cause });
  // Preserve specific guard diagnostics that callers already recognize.
  const message = cause instanceof Error ? cause.message : provider + ' request failed: ' + String(cause);
  return new MediaProviderError('request_failed', message, undefined, { cause });
}
