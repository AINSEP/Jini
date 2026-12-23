/**
 * @file Records a reply stream that fails part-way, so a turn runner can finish with its own `end`
 * event instead of rejecting after the caller has already been sent part of the reply.
 */

type BodyChunk = Uint8Array | string;

interface WatchedBody {
  /** The response body; it finishes normally where the original would have failed. */
  readonly chunks: AsyncIterable<BodyChunk>;
  /** Why the body was cut short, or `null` while it has not failed. */
  readonly failure: () => { readonly error: unknown } | null;
}

/**
 * Wraps a response body. Only the body's own failures are recorded: an error thrown by whoever
 * consumes the chunks still propagates, and so does anything after the caller aborted `signal`.
 */
export function watchStreamBreak(
  { body }: { body: AsyncIterable<BodyChunk> },
  { signal }: { signal?: AbortSignal | undefined } = {},
): WatchedBody {
  let failure: { readonly error: unknown } | null = null;
  async function* chunks(): AsyncGenerator<BodyChunk> {
    try {
      yield* body;
    } catch (error) {
      if (signal?.aborted) throw error;
      failure = { error };
    }
  }
  return { chunks: chunks(), failure: () => failure };
}

/** The unredacted `error` event text for a cut stream; callers redact their own secrets from it. */
export function streamBreakMessage({ provider, error }: { provider: string; error: unknown }): string {
  return `${provider} stream interrupted: ${error instanceof Error ? error.message : String(error)}`;
}
