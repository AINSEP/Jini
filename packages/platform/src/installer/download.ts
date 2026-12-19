import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { ReleaseInstallError } from './errors.js';
import { writeAll } from './files.js';

/** Which URLs a download may visit. It is checked for the first URL and again for every redirect hop. */
export type UrlPolicy = (url: URL) => boolean;
/** The production policy: HTTPS only, on every hop. */
export const httpsOnly: UrlPolicy = url => url.protocol === 'https:';
/** `connectMs` bounds each hop until its headers arrive; `idleMs` bounds the wait for each chunk of the body. */
export type DownloadTimeouts = { connectMs: number; idleMs: number };

export type DownloadRequest = {
  url: string;
  /** The exact byte length; a longer or shorter body is refused. */
  size: number;
  /** A new file; the download refuses to overwrite anything. */
  target: string;
  signal: AbortSignal;
  policy: UrlPolicy;
  timeouts: DownloadTimeouts;
  progress(bytes: number): void;
  fetch?: typeof fetch;
};

const maxHops = 5;
const redirects = new Set([301, 302, 303, 307, 308]);
const wrongSize = () => new ReleaseInstallError('size_mismatch', 'The download was not the expected size, so it was not installed. Try again.');
const offline = () => new ReleaseInstallError('download_failed', 'The download did not finish. Check the internet connection and try again.');
/** Let go of a body the downloader will not read. A failed cancel only means the connection is already gone. */
const discard = (body: ReadableStream | null) => body?.cancel().catch(() => undefined);

/**
 * Download `url` to `target` with the built-in fetch and resolve with the body's SHA-256 in hex, computed while it
 * streams. Redirects are followed by hand so the policy sees every hop (at most five). The body must be exactly
 * `size` bytes: a server that sends more is cut off at once, and one that sends fewer is refused. Aborting `signal`
 * stops the transfer and rejects with its reason; timeouts and network failures reject with a `Refusal`.
 */
export async function download(request: DownloadRequest): Promise<string> {
  const watch = watchdog(request);
  try {
    watch.signal.throwIfAborted();
    const response = await follow(request, watch);
    return await save(request, response, watch);
  } catch (error) {
    if (watch.signal.aborted) throw watch.signal.reason;
    throw error;
  } finally {
    watch.dispose();
  }
}

type Watch = ReturnType<typeof watchdog>;

/** One abort signal for the caller's cancel, the per-hop connect timeout and the idle timeout. */
function watchdog(request: DownloadRequest) {
  const controller = new AbortController();
  const forward = () => { controller.abort(request.signal.reason); };
  request.signal.addEventListener('abort', forward, { once: true });
  if (request.signal.aborted) forward();
  let timer: NodeJS.Timeout | undefined;
  const arm = (ms: number, message: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => { controller.abort(new ReleaseInstallError('download_failed', message)); }, ms);
  };
  return {
    signal: controller.signal,
    connecting: () => { arm(request.timeouts.connectMs, 'The download server did not answer in time. Try again later.'); },
    waiting: () => { arm(request.timeouts.idleMs, 'The download stalled. Check the internet connection and try again.'); },
    dispose: () => { clearTimeout(timer); request.signal.removeEventListener('abort', forward); },
  };
}

function allowed(policy: UrlPolicy, url: URL) {
  // The caller can narrow the allowed origins. Redirects must still use HTTPS without credentials.
  if (!httpsOnly(url) || url.username || url.password || !policy(new URL(url))) throw new ReleaseInstallError('download_failed', 'The download address is not secure (HTTPS is required), so it was not used.');
  return url;
}

async function follow(request: DownloadRequest, watch: Watch) {
  let url = allowed(request.policy, new URL(request.url));
  for (let hop = 0; hop <= maxHops; hop++) {
    watch.connecting();
    const response = await (request.fetch ?? fetch)(url, { redirect: 'manual', signal: watch.signal, headers: { 'accept-encoding': 'identity' } })
      .catch(() => { throw watch.signal.aborted ? watch.signal.reason : offline(); });
    if (!redirects.has(response.status)) return accepted(request, response);
    await discard(response.body);
    url = allowed(request.policy, redirectTarget(response, url));
  }
  throw new ReleaseInstallError('download_failed', 'The download was redirected too many times.');
}

/** Where a redirect points. A missing or malformed address is a failed download, like a dropped connection. */
function redirectTarget(response: Response, base: URL) {
  const location = response.headers.get('location');
  if (!location) throw offline();
  try { return new URL(location, base); }
  catch { throw offline(); }
}

function accepted(request: DownloadRequest, response: Response) {
  if (response.status !== 200 || !response.body) {
    void discard(response.body);
    throw new ReleaseInstallError('download_failed', 'The download server answered ' + response.status + '. Try again later.');
  }
  const length = response.headers.get('content-length');
  if (length !== null && Number(length) !== request.size) {
    void discard(response.body);
    throw wrongSize();
  }
  return response as Response & { body: ReadableStream<Uint8Array> };
}

/** Stream the body to a new private file, counting and hashing every byte. */
async function save(request: DownloadRequest, response: Response & { body: ReadableStream<Uint8Array> }, watch: Watch) {
  const hash = createHash('sha256');
  const file = await open(request.target, 'wx', 0o600).catch(async (error: unknown) => {
    await discard(response.body);
    throw error;
  });
  const reader = response.body.getReader();
  let bytes = 0;
  try {
    for (let chunk = await next(reader, watch); chunk; chunk = await next(reader, watch)) {
      bytes += chunk.byteLength;
      if (bytes > request.size) throw wrongSize();
      hash.update(chunk);
      await writeAll(file, chunk);
      request.progress(bytes);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    await file.close();
  }
  if (bytes !== request.size) throw wrongSize();
  return hash.digest('hex');
}

async function next(reader: ReadableStreamDefaultReader<Uint8Array>, watch: Watch) {
  watch.waiting();
  try {
    const result = await reader.read();
    return result.done ? undefined : result.value;
  } catch {
    throw watch.signal.aborted ? watch.signal.reason : offline();
  }
}
