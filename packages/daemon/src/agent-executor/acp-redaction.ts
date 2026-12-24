import { createUtf8ChunkDecoder, type createRawChannelListener } from './event-io.js';
import { createSanitizedLineStream } from './sanitized-line-stream.js';

type RawListener = ReturnType<typeof createRawChannelListener>;

/** A definition's line redaction, for an ACP run of a CLI whose output can carry secrets such as sign-in links. */
export interface AcpRedaction {
  readonly sanitize: (required: { fullText: string }) => string;
  /** Longest stdout line held for redaction; a longer one is not logged. */
  readonly maxBytes: number;
}

/** The raw stdout log, redacted a whole line at a time so a link split across reads is still caught.
 * @complexity O(n) time, O(maxBytes) retained text.
 */
export function redactedStdoutListener({ listener, redaction }: {
  listener: RawListener; redaction: AcpRedaction | undefined;
}, _options: Record<string, never> = {}): RawListener {
  if (!redaction) return listener;
  const lines = createSanitizedLineStream({
    ...redaction,
    emit: ({ text }) => listener(text),
    onOverflow: () => listener('[A line over the size limit was not logged.]\n'),
  });
  const decoder = createUtf8ChunkDecoder();
  return Object.assign((chunk: Buffer | string): void => lines.feed({ chunk: decoder.write(chunk) }), { flush: (): void => {
    lines.feed({ chunk: decoder.end() });
    lines.flush({});
    listener.flush();
  } });
}

/** The same redaction for what the ACP session reports. The sanitizer keeps a JSON line parseable. */
export function redactedPayload({ payload, redaction }: {
  payload: unknown; redaction: AcpRedaction | undefined;
}, _options: Record<string, never> = {}): unknown {
  if (!redaction || payload === undefined) return payload;
  return JSON.parse(redaction.sanitize({ fullText: JSON.stringify(payload) })) as unknown;
}
