/**
 * @file EventSource-compatible page transport, with ownership delegated to browser-stream. A caller
 * that passes request headers gets a `fetch`-based source; headers never go into the URL.
 */
import { startBrowserStream, type BrowserStreamPorts } from "./browser-stream.js";
import { adminStreamActivity, type StreamActivity } from "./stream-activity.js";
import { observed, orFallback } from "@jini-ai/core/errors/idioms";
import { createConsoleLogger, decodeSseFrames } from "@jini-ai/core/primitives";

type Source = Pick<EventSource, "addEventListener" | "close" | "readyState">;

/** Native EventSource's default reconnection time. */
const RETRY_MS = 3_000;
const MAX_RETRY_MS = 30_000;
/** Retrying these cannot succeed without the host changing something. */
const PERMANENT_STATUSES = [401, 403, 404, 429];

type HeaderSource = Pick<EventSource, "addEventListener" | "close" | "readyState">;

interface Connection {
  readonly url: string;
  readonly headers: () => Record<string, string>;
  readonly send: typeof fetch;
  readonly signal: AbortSignal;
  readonly events: EventTarget;
  readyState: number;
  lastEventId: string;
  retryMs: number;
}

async function* chunks(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      yield next.value;
    }
  } finally {
    // A failed stream can reconnect without waiting for upstream cleanup.
    observed({ promise: reader.cancel() });
    reader.releaseLock();
  }
}

/** Publishes each named-or-default frame the way a native source would. */
async function deliver({ connection, body }: { connection: Connection; body: ReadableStream<Uint8Array> }): Promise<void> {
  const origin = new URL(connection.url, globalThis.location?.href ?? "http://localhost").origin;
  const source = chunks(body);
  for await (const frame of decodeSseFrames({ source }, { flushFinalFrame: false })) {
    if (connection.signal.aborted) return;
    if (frame.id !== undefined) connection.lastEventId = frame.id;
    const kind = frame.event ?? "message";
    if (frame.dataLines.length === 0 || (kind !== "message" && kind !== "parked")) continue;
    connection.events.dispatchEvent(new MessageEvent(kind, { data: frame.data, lastEventId: connection.lastEventId, origin }));
  }
}

/** One fetch-and-read pass; answers whether another one is worth making. */
async function readOnce(connection: Connection): Promise<boolean> {
  // Taken off the object first: a browser's `fetch` throws when called as a method of it.
  const { send } = connection;
  const response = await send(connection.url, {
    cache: "no-store", credentials: "same-origin", redirect: "error", signal: connection.signal,
    headers: {
      accept: "text/event-stream",
      ...(connection.lastEventId ? { "last-event-id": connection.lastEventId } : {}),
      ...connection.headers(),
    },
  });
  if (!response.ok || !response.body) return !PERMANENT_STATUSES.includes(response.status);
  connection.readyState = 1;
  connection.retryMs = RETRY_MS;
  connection.events.dispatchEvent(new Event("open"));
  await deliver({ connection, body: response.body });
  return true;
}

/** {@link readOnce}, where any failure is worth another attempt. */
function attempt(connection: Connection): Promise<boolean> {
  // Reported by the single value-free `error` event, like a native source.
  return orFallback({ work: () => readOnce(connection), fallback: true, step: "admin tab event stream" }, {
    observe: ({ error, step }) => {
      // Closing the source aborts the read; that is not a failure.
      if (!connection.signal.aborted) createConsoleLogger({ prefix: "" }).warn({ message: step }, { error });
    },
  });
}

/**
 * Opens a header-carrying event stream that reconnects until closed or permanently refused.
 * `headers` is read on every attempt, so a rotated credential is the one that gets sent.
 * @complexity O(stream bytes); one pending request or retry timer per source.
 */
function openHeaderEventSource(
  { url, headers }: { url: string; headers: () => Record<string, string> },
  { fetch: send = globalThis.fetch }: { fetch?: typeof globalThis.fetch } = {},
): HeaderSource {
  const abort = new AbortController();
  const events = new EventTarget();
  const connection: Connection = { url, headers, send, signal: abort.signal, events, readyState: 0, lastEventId: "", retryMs: RETRY_MS };
  let retry: ReturnType<typeof setTimeout> | undefined;
  async function run(): Promise<void> {
    const retryable = await attempt(connection);
    if (abort.signal.aborted) return;
    connection.readyState = retryable ? 0 : 2;
    events.dispatchEvent(new Event("error"));
    // A listener may have closed the source while handling the error.
    if (!retryable || abort.signal.aborted) return;
    retry = setTimeout(() => { void run(); }, connection.retryMs);
    connection.retryMs = Math.min(connection.retryMs * 2, MAX_RETRY_MS);
  }
  void run();
  return {
    get readyState(): number { return connection.readyState; },
    addEventListener: events.addEventListener.bind(events) as EventSource["addEventListener"],
    close(): void {
      connection.readyState = 2;
      abort.abort();
      clearTimeout(retry);
    },
  };
}

/** Message-bearing frames retain their cursor and origin; lifecycle events remain plain events. */
function forwardedTabEvent({ kind, message }: { kind: "message" | "error" | "open" | "parked"; message: MessageEvent<string> }): Event {
  return kind === "message" || kind === "parked"
    ? new MessageEvent(kind, { data: message.data, lastEventId: message.lastEventId, origin: message.origin })
    : new Event(kind);
}

/**
 * Preserve the bridge's EventSource contract across idle close/reopen, including native errors.
 * Visibility pauses emit `suspended` to clear the token while retaining the visibility owner.
 * Named `parked` events let the bridge close this facade until an explicit wake/rebind.
 * Message/command frames remain local: rebroadcasting them could click another tab's page.
 * A native EventSource cannot send headers, so a caller that passes them gets a fetch-based source.
 * The `headers` object is read on every (re)open and retry, so its owner can rotate values in place.
 * @returns A disposable EventSource facade; sources retain their own reconnect/backoff.
 * @complexity O(1) state and four listeners per live source.
 */
export function openTabEventSource(
  { url, headers }: { url: string; headers?: Record<string, string> },
  { open, fetch, ports, activity = adminStreamActivity }: {
    open?: (url: string) => Source; fetch?: typeof globalThis.fetch; ports: BrowserStreamPorts; activity?: StreamActivity;
  },
): EventSource {
  const headerSourceOptions = fetch ? { fetch } : {};
  const openSource = open ?? ((target: string): Source => headers
    ? openHeaderEventSource({ url: target, headers: () => headers }, headerSourceOptions)
    : new EventSource(target));
  const state = {
    source: undefined as Source | undefined,
    disposed: false,
  };
  class ManagedSource extends EventTarget implements EventSource {
    // EventTarget already supports these listeners; expose EventSource's typed event overloads.
    readonly addEventListener = super.addEventListener.bind(this) as EventSource["addEventListener"];
    readonly removeEventListener = super.removeEventListener.bind(this) as EventSource["removeEventListener"];
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSED = 2;
    readonly url = url;
    readonly withCredentials = false;
    onerror: EventSource["onerror"] = null;
    onmessage: EventSource["onmessage"] = null;
    onopen: EventSource["onopen"] = null;
    get readyState(): number { return state.disposed ? 2 : state.source?.readyState ?? 0; }
    close(): void {
      if (state.disposed) return;
      state.disposed = true;
      stop();
    }
  }
  const managed = new ManagedSource();
  // Assigned before `managed` is returned, so no caller can reach `close()` while it is unset.
  const stop = startBrowserStream({ key: url, connect: createTabSourceConnector({ open: openSource, url, state, managed }) }, { ports, scope: "tab", activity });
  return managed;
}

function createTabSourceConnector({ open, url, state, managed }: { open: (url: string) => Source; url: string; state: { source: Source | undefined; disposed: boolean; }; managed: EventSource }) {
  return () => {
    const current = open(url);
    state.source = current;
    for (const kind of ["message", "error", "open", "parked"] as const) {
      current.addEventListener(kind, (event) => {
        if (state.source !== current || state.disposed) return;
        const message = event as MessageEvent<string>;
        const forwarded = forwardedTabEvent({ kind, message });
        managed.dispatchEvent(forwarded);
        if (kind === "message") managed.onmessage?.call(managed, forwarded as MessageEvent);
        else if (kind === "error") managed.onerror?.call(managed, forwarded);
        else if (kind === "open") managed.onopen?.call(managed, forwarded);
      });
    }
    return () => {
      state.source = undefined;
      current.close();
      // The daemon revokes its token on close. Clear the bridge's copy before another run starts.
      if (!state.disposed) {
        managed.dispatchEvent(new Event("suspended"));
      }
    };
  };
}
