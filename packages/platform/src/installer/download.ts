import { createHash } from 'node:crypto';
import { link, mkdir, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { ReleaseInstallError } from './errors.js';
import { writeAll } from './files.js';
import { withWorkDir } from './work-dir.js';

/** Which URLs a download may visit. It is checked for the first URL and again for every redirect hop. */
export type UrlPolicy = (url: URL) => boolean;
/** The default policy accepts HTTPS URLs. Credentials in URLs are always refused. */
export const httpsOnly: UrlPolicy = url => url.protocol === 'https:';
/** `connectMs` bounds each hop until its headers arrive; `idleMs` bounds the wait for each chunk of the body. */
export type DownloadTimeouts = { connectMs: number; idleMs: number };

type DownloadRequest = {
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
const redirectStatuses: readonly number[] = [301, 302, 303, 307, 308];
const wrongSize = () => new ReleaseInstallError('size_mismatch', 'The download was not the expected size, so it was not installed. Try again.');
const offline = () => new ReleaseInstallError('download_failed', 'The download did not finish. Check the internet connection and try again.');
/** Let go of a body the downloader will not read. A failed cancel only means the connection is already gone. */
const discard = (body: ReadableStream | null) => body?.cancel().catch(() => undefined);

/**
 * Download `url` to `target` with the built-in fetch and resolve with the body's SHA-256 in hex, computed while it
 * streams. Redirects are followed by hand so the policy sees every hop (at most five). The body must be exactly
 * `size` bytes: a server that sends more is cut off at once, and one that sends fewer is refused. Aborting `signal`
 * stops the transfer and rejects with its reason; timeouts and network failures reject with a `ReleaseInstallError`.
 */
async function download(request: DownloadRequest): Promise<string> {
  const watch = watchdog(request);
  try {
    watch.signal.throwIfAborted();
    const response = await follow(request, watch);
    const digest = await save(request, response, watch);
    watch.signal.throwIfAborted();
    return digest;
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
    if (!redirectStatuses.includes(response.status)) return accepted(request, response);
    // A pending redirect cancellation must not keep staging open.
    void discard(response.body);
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
  const reader = response.body.getReader();
  let file: Awaited<ReturnType<typeof open>> | undefined;
  let bytes = 0;
  try {
    file = await open(request.target, 'wx', 0o600);
    for (let chunk = await next(reader, watch); chunk; chunk = await next(reader, watch)) {
      bytes += chunk.byteLength;
      if (bytes > request.size) throw wrongSize();
      hash.update(chunk);
      await writeAll(file, chunk);
      request.progress(bytes);
    }
  } finally {
    // A slow upstream cancellation must not hold the staging file or its cleanup open.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
    await file?.close();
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

export interface ReleasePin {
  url: string;
  size: number;
  sha256: string;
}

export interface DownloadPinnedReleaseOptions {
  /** A new file in a trusted directory. An existing file is never replaced. */
  target: string;
  signal: AbortSignal;
  timeouts?: DownloadTimeouts;
  allowUrl?: UrlPolicy;
  fetch?: typeof fetch;
  progress?(bytes: number): void;
}

function assertTimer(ms: number): void {
  // Node clamps out-of-range timeouts to 1 ms, which would change the host's policy.
  if (!Number.isInteger(ms) || ms < 1 || ms > 2_147_483_647) throw new RangeError('Download timeout is out of range.');
}

export async function downloadToStage(pin: ReleasePin, options: DownloadPinnedReleaseOptions): Promise<void> {
  const { target, signal, fetch, allowUrl = httpsOnly, progress = () => undefined,
    timeouts = { connectMs: 15_000, idleMs: 30_000 } } = options;
  if (!Number.isSafeInteger(pin.size) || pin.size < 1) throw new RangeError('The pinned download size must be a positive safe integer.');
  if (!/^[a-fA-F0-9]{64}$/.test(pin.sha256)) throw new TypeError('A SHA-256 hex pin is required.');
  assertTimer(timeouts.connectMs);
  assertTimer(timeouts.idleMs);
  const digest = await download({
    url: pin.url, size: pin.size, target, signal, policy: allowUrl, timeouts, progress,
    ...(fetch === undefined ? {} : { fetch }),
  });
  if (digest !== pin.sha256.toLowerCase()) throw new ReleaseInstallError('digest_mismatch', 'The download did not match its SHA-256 pin.');
}

/** Download pinned bytes and publish the file only after complete verification. */
export async function downloadPinnedRelease(pin: ReleasePin, options: DownloadPinnedReleaseOptions): Promise<string> {
  const target = resolve(options.target);
  options.signal.throwIfAborted();
  await mkdir(dirname(target), { recursive: true, mode: 0o755 });
  return withWorkDir(dirname(target), '.download-', async work => {
    const staged = join(work, 'download');
    await downloadToStage(pin, { ...options, target: staged });
    options.signal.throwIfAborted();
    // The private file shares the destination filesystem. Linking publishes it without replacing an existing file.
    await link(staged, target);
    return target;
  });
}
