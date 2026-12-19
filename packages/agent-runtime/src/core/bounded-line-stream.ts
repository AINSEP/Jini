/** Maximum retained physical stdout line, measured in JavaScript UTF-16 code units. */
export const MAX_STREAM_LINE_CHARS = 8 * 1024 * 1024;
export const STREAM_LINE_LIMIT_MESSAGE = 'Agent output is too large to read: one line exceeds 8,388,608 characters. Try a smaller attachment or a new chat.';

function checkByteLimit(value: number | undefined): void {
  // An absent cap preserves the existing stream behavior.
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw new RangeError('Stream byte limits must be nonnegative safe integers.');
  }
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function utf8Bytes({ chunk, start, end, previousHigh }: {
  chunk: string; start: number; end: number; previousHigh: boolean;
}): number {
  let bytes = 0;
  for (let index = start; index < end; index++) {
    const code = chunk.charCodeAt(index);
    // A low surrogate following a high surrogate completes the four-byte scalar, even across chunks.
    if (code >= 0xdc00 && code <= 0xdfff && previousHigh) bytes += 1;
    else if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else bytes += 3;
    previousHigh = isHighSurrogate(code);
  }
  return bytes;
}

/** Frame bounded physical lines without ever parsing an oversized line's suffix.
 * Overflow is reported once, immediately, then discarded through newline. Flush clears a final tail.
 * A cumulative limit stops the stream permanently and counts UTF-8 delimiters and discarded lines.
 * @complexity O(incoming characters) time; retained text is bounded by the configured line cap.
 */
export function createBoundedLineStream({ onLine, onOverflow }: {
  onLine: (line: string) => void;
  onOverflow: (error: RangeError) => void;
}, { maxLineBytes, maxTotalBytes }: { maxLineBytes?: number; maxTotalBytes?: number } = {}) {
  checkByteLimit(maxLineBytes);
  checkByteLimit(maxTotalBytes);
  const countBytes = maxLineBytes !== undefined || maxTotalBytes !== undefined;
  let parts: string[] = [];
  let length = 0;
  let dropping = false;
  let totalBytes = 0;
  let stopped = false;
  let previousHigh = false;

  function account({ chunk, start, end, newline }: { chunk: string; start: number; end: number; newline: boolean }): number {
    const bytes = utf8Bytes({ chunk, start, end, previousHigh });
    // Empty fragments preserve the previous code unit until a physical delimiter arrives.
    if (start < end) previousHigh = isHighSurrogate(chunk.charCodeAt(end - 1));
    if (newline) previousHigh = false;
    totalBytes += bytes + Number(newline);
    return bytes;
  }

  function append({ chunk, start, end, newline }: { chunk: string; start: number; end: number; newline: boolean }): void {
    const bytes = countBytes ? account({ chunk, start, end, newline }) : 0;
    // The cumulative limit counts discarded lines and delimiters too.
    if (maxTotalBytes !== undefined && totalBytes > maxTotalBytes) {
      parts = []; length = 0; stopped = true;
      onOverflow(new RangeError(`Agent output exceeds the ${maxTotalBytes}-byte stream limit.`));
      return;
    }
    if (dropping || start === end) return;
    const nextLength = length + (maxLineBytes === undefined ? end - start : bytes);
    if (nextLength > (maxLineBytes ?? MAX_STREAM_LINE_CHARS)) {
      parts = []; length = 0; dropping = true;
      onOverflow(new RangeError(maxLineBytes === undefined ? STREAM_LINE_LIMIT_MESSAGE
        : `Agent output exceeds the ${maxLineBytes}-byte line limit.`));
      return;
    }
    parts.push(chunk.slice(start, end));
    length = nextLength;
  }

  function finishLine(): void {
    const line = dropping ? null : parts.join('');
    parts = []; length = 0; dropping = false;
    if (line !== null) onLine(line);
  }

  return {
    feed({ chunk }: { chunk: string }): void {
      // A total-budget error terminates the stream, including future feeds.
      if (stopped) return;
      let start = 0;
      let newline = chunk.indexOf('\n', start);
      while (newline !== -1) {
        append({ chunk, start, end: newline, newline: true });
        if (stopped) return;
        finishLine();
        start = newline + 1;
        newline = chunk.indexOf('\n', start);
      }
      append({ chunk, start, end: chunk.length, newline: false });
    },
    flush(): void { if (!stopped) finishLine(); },
  };
}
