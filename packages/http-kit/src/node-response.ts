import type { ServerResponse } from 'node:http';
import { orFallback } from '@jini-ai/core/errors/idioms';

/**
 * Resolves once the socket takes more (`drain`) or the client is gone (`close`/`error`). All three
 * listeners come off when it settles: one wait per full buffer, never a growing set of listeners
 * or promise reactions over a long-lived SSE connection.
 */
function writableOrGone(out: ServerResponse): Promise<void> {
  // Already gone: its `close` has fired and will not fire again.
  if (out.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    const settle = () => {
      out.off('drain', settle);
      out.off('close', settle);
      out.off('error', settle);
      resolve();
    };
    out.on('drain', settle);
    out.on('close', settle);
    out.on('error', settle);
  });
}

/** Writes chunks until the stream ends (true) or the client leaves (false); waits whenever the socket buffer is full. */
async function copyChunks({ reader, out }: { reader: ReadableStreamDefaultReader<Uint8Array>; out: ServerResponse }): Promise<boolean> {
  for (;;) {
    // Checked before reading (a client gone before the first read never fires `close` again) and after (never write to a closed socket).
    if (out.destroyed) return false;
    const chunk = await reader.read();
    if (out.destroyed) return false;
    if (chunk.done) return true;
    if (!out.write(chunk.value)) await writableOrGone(out);
  }
}

/**
 * Copies `body` to `out` with backpressure: when the socket buffer is full, reading waits for
 * `drain`, so a slow or stalled client holds the producer back instead of the stream filling
 * Node's memory (the producers' own queue ceilings, e.g. SSE, only work if this waits). A client
 * that leaves cancels the stream so its producer stops; cancelling also ends a read that is
 * waiting on an idle producer. The reader is always released, so nothing keeps the stream locked.
 * Returns false when the client left.
 * @throws When the stream itself fails; the caller cuts the connection.
 */
async function pipeBody({ body, out }: { body: ReadableStream<Uint8Array>; out: ServerResponse }): Promise<boolean> {
  const reader = body.getReader();
  const onLeave = () => { void cancelBody(reader); };
  out.once('close', onLeave);
  let finished = false;
  try {
    finished = await copyChunks({ reader, out });
    return finished;
  } finally {
    out.off('close', onLeave);
    if (!finished) await cancelBody(reader);
    reader.releaseLock();
  }
}

/**
 * Adds a response's `Vary` fields to any a middleware or a route's static headers already set, as Express
 * `res.vary` does: a replacement would drop e.g. a CORS `Origin` and let a cache serve one origin's answer
 * to another. Field names are de-duplicated case-insensitively and `*` absorbs everything.
 * @complexity O(n) in the number of field names.
 */
function appendVary({ out, value }: { out: ServerResponse; value: string }, _optional: Record<string, never> = {}): void {
  const existing = out.getHeader('vary');
  const fields: string[] = [];
  for (const field of `${existing === undefined ? '' : String(existing)},${value}`.split(',')) {
    const name = field.trim();
    if (name && !fields.some((seen) => seen.toLowerCase() === name.toLowerCase())) fields.push(name);
  }
  out.setHeader('vary', fields.includes('*') ? '*' : fields.join(', '));
}

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export interface SendWebResponseOptions {
  readonly headOnly?: boolean;
  /** Fill absent headers from these defaults, or use the kit's security defaults when true. */
  readonly defaultHeaders?: boolean | Readonly<Record<string, string>>;
  /** Close after a 4xx/5xx answer, or cut the connection if writing the response fails. */
  readonly closeOnError?: boolean;
}

function setResponseHeaders({ response, out, defaultHeaders }: {
  response: Response; out: ServerResponse; defaultHeaders: SendWebResponseOptions['defaultHeaders'];
}): void {
  // Set-Cookie cannot be comma-joined (cookie dates contain commas), so each one gets its own line.
  const cookies = response.headers.getSetCookie();
  response.headers.forEach((value, name) => {
    if (name === 'set-cookie') return;
    if (name === 'vary') appendVary({ out, value });
    else out.setHeader(name, value);
  });
  for (const cookie of cookies) out.appendHeader('set-cookie', cookie);
  const defaults = defaultHeaders === true ? SECURITY_HEADERS : defaultHeaders || {};
  for (const [name, value] of Object.entries(defaults)) {
    if (!out.hasHeader(name)) out.setHeader(name, value);
  }
}

async function writeResponseBody({ out, body, headOnly }: {
  out: ServerResponse; body: Response['body']; headOnly: boolean;
}): Promise<void> {
  if (!body || headOnly) {
    // A discarded producer must not delay or fail the HEAD response.
    void cancelBody(body);
    out.end();
    return;
  }
  // Headers first, so a streamed (SSE) response reaches the client before its first event.
  out.flushHeaders();
  if (await pipeBody({ body, out })) out.end();
}

function cancelBody(body: { cancel(): Promise<void> } | null): Promise<void> {
  return orFallback({ work: () => body?.cancel(), fallback: undefined, step: 'Cancel response body' });
}

/**
 * Writes a web `Response` to a Node `ServerResponse`: status, headers (each `Set-Cookie` on its own line), then the
 * body with backpressure, headers flushed before the first chunk so a stream reaches the client before its first event.
 * For a host that builds its own `Response` and answers through Node (Express) instead of registering a route, so it
 * gets the same writer the dispatcher uses. `headOnly` writes the head and drops the body (a `HEAD` answer). A client
 * that leaves cancels the body's producer; a body that fails mid-way rejects, and the caller cuts the connection.
 * @throws When the body stream itself fails.
 */
export async function sendWebResponse(
  { response, res: out }: { response: Response; res: ServerResponse },
  { headOnly = false, defaultHeaders, closeOnError = false }: SendWebResponseOptions = {},
): Promise<void> {
  if (out.destroyed) {
    // The response producer can arrive after the socket's close event has already fired.
    await cancelBody(response.body);
    return;
  }
  try {
    out.statusCode = response.status;
    setResponseHeaders({ response, out, defaultHeaders });
    if (closeOnError && response.status >= 400) out.setHeader('connection', 'close');
    await writeResponseBody({ out, body: response.body, headOnly });
  } catch (error) {
    if (closeOnError) out.destroy();
    // Header failure can cut the socket before the stream writer takes ownership.
    // Cancel even if the caller keeps the socket to send its own error response.
    void cancelBody(response.body);
    throw error;
  }
}
