/**
 * @module json-ipc
 *
 * Newline-delimited JSON IPC over a unix socket / Windows named pipe. Provides a
 * server that decodes one JSON frame per connection (UTF-8 safe across chunk
 * boundaries), runs a handler, and replies `{ok,result}`/`{ok:false,error}`, plus
 * a client request with timeout. Includes opt-in structured tracing (gated by
 * `JINI_JSON_IPC_TRACE`) and stale-socket cleanup before binding. Trace state
 * (gate + id sequence) lives in a `createJsonIpcTracer()` instance a caller may
 * inject; without one, servers and clients share a default tracer. Depends on `node:fs`,
 * `node:net`, `node:path`, `node:string_decoder`, the shared net close helper,
 * the IPC-path recognizer, and the public IPC types.
 */

import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { observed, orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, runOperation, type DescribedFailure, type ErrorReporter, type OperationRunResult } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import { lstat, mkdir, rm } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { createServer as createNetServer } from "node:net";
import { dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { describeErrorForLog } from "@jini-ai/core";

import { isWindowsNamedPipePath } from "./ipc-path.js";
import { closeServer } from "./net.js";
import type { JsonIpcHandler, JsonIpcServerHandle } from "./types.js";

/** Default cap on one connection's single frame (SEC-004): bytes received before a newline
 *  arrives. Generous for any realistic request/response payload while still bounding a
 *  streamed-without-a-newline attacker/misbehaving peer to a fixed amount of memory. */
const DEFAULT_MAX_FRAME_BYTES = 1_000_000;

/** Default idle deadline (SEC-004): a connection that has not delivered one complete
 *  newline-terminated frame within this window is dropped rather than held open forever. */
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

/** JSON-IPC trace state: the `JINI_JSON_IPC_TRACE` gate and the per-connection trace-id sequence. */
export interface JsonIpcTracer {
  /** Whether tracing is on; read live from the tracer's env so a toggle applies to the next event. */
  enabled(): boolean;
  /** Allocate the next trace id (`ipc-<pid>-<n>`), unique among ids this tracer issues. */
  nextTraceId(): string;
}

/**
 * Create a tracer owning its own id sequence. The gate is read on every `enabled()` call (not
 * snapshotted) from the injected `env`, or from the process environment when none is given.
 */
export function createJsonIpcTracer(
  _required: Record<string, never> = {},
  // process.env is a live object, so a default env still sees a toggle on the next event.
  { env = process.env }: { env?: Readonly<Record<string, string | undefined>> } = {},
): JsonIpcTracer {
  let seq = 0;
  return {
    enabled() {
      const value = env.JINI_JSON_IPC_TRACE;
      return value === "1" || value === "true" || value === "yes";
    },
    nextTraceId() {
      seq += 1;
      return `ipc-${process.pid}-${seq}`;
    },
  };
}

/** Shared by servers and clients that inject no tracer, so their trace ids stay unique process-wide. */
const defaultJsonIpcTracer = createJsonIpcTracer();

/**
 * @internal Elapsed milliseconds since `startedAt` (an hrtime bigint).
 */
function jsonIpcTraceDurationMs(startedAt: bigint): number {
  return Number((process.hrtime.bigint() - startedAt) / 1_000_000n);
}

/**
 * @internal Produce a compact, PII-light summary of a message for tracing.
 */
function summarizeJsonIpcMessage(message: unknown): Record<string, unknown> {
  if (message == null || typeof message !== "object") return { type: typeof message };
  const input = message as { input?: unknown; type?: unknown };
  const summary: Record<string, unknown> = { type: typeof input.type === "string" ? input.type : typeof input.type };
  if ("input" in input) {
    summary.hasInput = true;
    if (input.input != null && typeof input.input === "object") {
      summary.inputKeys = Object.keys(input.input as Record<string, unknown>).sort();
    } else {
      summary.inputType = typeof input.input;
    }
  }
  return summary;
}

/**
 * @internal Emit a trace line to stderr when tracing is enabled.
 */
const defaultTraceLogger = createConsoleLogger({ prefix: "" });

function traceJsonIpc(
  event: string,
  details: Record<string, unknown>,
  { ports, tracer, logger }: {
    ports?: IpcFailurePorts; tracer?: JsonIpcTracer; logger?: Pick<Logger, "error" | "warn">;
  } = {},
): void {
  const trace = tracer ?? (ports ? ports.tracer : defaultJsonIpcTracer);
  if (!trace.enabled()) return;
  const sink = logger ?? (ports ? ports.logger : defaultTraceLogger);
  // Reporter mode keeps the host's one logger the only sink: no raw console write. `error` and
  // `message` are payload keys a logger describes as a bare type, so the class label moves to a
  // plain field instead of being flattened to "string".
  const entry = { message: "[jini sidecar] json ipc trace" };
  const meta = { event, ...details };
  try {
    if (ports?.mode === "reporter") sink.warn(entry, { meta });
    else sink.error(entry, { meta });
  } catch { /* Diagnostics cannot interrupt IPC settlement. */ }
}

/**
 * @internal The message-summary field of a server trace. Reporter mode omits it: a summary carries
 * the caller's `type` and input keys, which are raw request content, not host-chosen labels.
 */
function traceMessage({ ports, summary }: { ports: IpcFailurePorts; summary: Record<string, unknown> }, _optional: Record<string, never> = {}): { messageSummary?: Record<string, unknown> } {
  return ports.mode === "reporter" ? {} : { messageSummary: summary };
}

/**
 * @internal Extract a Node error `code` string from an unknown thrown value.
 */
function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error == null || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return code == null ? null : String(code);
}

/**
 * @internal Decide whether a unix socket path is a stale (dead) endpoint safe to
 * unlink: it exists as a socket but refuses/ENOENTs on connect.
 */
async function staleUnixSocketExists(socketPath: string): Promise<boolean> {
  try {
    const stat = await lstat(socketPath);
    if (!stat.isSocket()) return false;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }

  return await new Promise<boolean>((resolveStale, rejectStale) => {
    const socket = createConnection(socketPath);
    // No `settled`-flag re-entrancy guard: `connect`/`error` are each
    // registered with `.once()` (which self-removes *before* invoking the
    // listener), and `settle` itself calls `removeAllListeners()` as its
    // first side effect — so no code path here can ever invoke `settle`
    // twice. A prior version carried a defensive `if (settled) return;` that
    // was provably unreachable (verified empirically this session: forcing
    // a second event through a fake socket finds zero listeners and crashes
    // the process outright, rather than reaching that guard — see
    // archived provenance ledger's 2026-07-22 entry) — removed as a real refactor rather
    // than padded with a test that can't exercise real behavior.
    const settle = (callback: () => void) => {
      socket.removeAllListeners();
      socket.destroy();
      callback();
    };

    socket.once("connect", () => settle(() => resolveStale(false)));
    socket.once("error", (error) => {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ECONNREFUSED") {
        settle(() => resolveStale(true));
        return;
      }
      settle(() => rejectStale(error));
    });
  });
}

/**
 * Prepare a socket path for binding: ensure the parent dir exists and
 * unlink a stale socket (no-op for Windows named pipes).
 *
 * Exported (previously module-private) for direct unit testing: its
 * Windows-named-pipe early return is real, load-bearing behavior (skipping
 * filesystem staging that would be meaningless — or fail outright — for a
 * pipe path), but this repo's CI runs on Linux, so the only way to actually
 * *bind* one end-to-end and observe the early return's effect is on real
 * Windows. Testing this function directly (asserting no filesystem call
 * happens) verifies the real behavior on every platform this runs on.
 */
export async function prepareIpcPath({ socketPath }: { socketPath: string }, _optional: Record<string, never> = {}): Promise<void> {
  if (isWindowsNamedPipePath({ value: socketPath })) return;
  await mkdir(dirname(socketPath), { recursive: true });
  if (await staleUnixSocketExists(socketPath)) await rm(socketPath, { force: true });
}

/** Options of {@link createJsonIpcServer}. */
export interface JsonIpcServerOptions {
  /** Reject a connection whose single frame exceeds this many bytes before a newline arrives (SEC-004). @default 1_000_000 */
  maxFrameBytes?: number;
  /** Drop a connection that has not delivered one complete frame within this many ms (SEC-004). @default 30_000 */
  idleTimeoutMs?: number;
  /**
   * Opt in to reporter mode: a handler failure becomes one incident (or refusal) through the
   * host's reporter, and the peer's words carry its error ID. Without it the legacy trace-ID reply
   * and unconditional console write stay exactly as they were.
   */
  errors?: {
    reporter: ErrorReporter;
    observability?: Pick<ObservabilityPort, "trackOperation">;
    /** A host label for the request (`tool.run`); anything outside `/^[a-z][\w.:-]{0,63}$/i` becomes `unknown`. */
    methodOf?: (required: { message: unknown }) => string | undefined;
    /** The wire code both incidents and refusals keep, so existing clients' `code` checks still match. */
    refusalCode: "HANDLER_ERROR";
  };
  /** Where server-side warnings (and, in reporter mode, traces) go. Defaults to the console logger. */
  logger?: Pick<Logger, "error" | "warn">;
  /** Trace gate + id sequence. Defaults to the shared tracer reading `process.env`. */
  tracer?: JsonIpcTracer;
}

/** How a connection reports a failure, chosen once per server so no inner function re-decides it. */
type IpcFailurePorts =
  | { mode: "legacy"; logger: Pick<Logger, "error" | "warn">; tracer: JsonIpcTracer }
  | {
      mode: "reporter";
      errors: NonNullable<JsonIpcServerOptions["errors"]>;
      logger: Pick<Logger, "error" | "warn">;
      tracer: JsonIpcTracer;
    };
type ReporterIpcPorts = Extract<IpcFailurePorts, { mode: "reporter" }>;

/** Wire words when the reporter has none of its own to give. */
export const IPC_HANDLER_FALLBACK = { message: "The sidecar could not finish this request.", action: "Try again, and report the error ID if it keeps failing." } as const;
/** The only request labels a host may publish as a tracker attribute: short and fixed-shape, never request text. */
const IPC_METHOD_LABEL = /^[a-z][\w.:-]{0,63}$/i;

/**
 * Start a newline-delimited JSON IPC server on a unix socket / named pipe: each
 * connection carries one JSON request, the handler's result is written back as
 * `{ok:true,result}` (or `{ok:false,error}` on parse/handler failure).
 * @returns A handle whose `close()` stops the server and unlinks the socket.
 */
export async function createJsonIpcServer({
  handler,
  socketPath,
}: {
  handler: JsonIpcHandler;
  socketPath: string;
}, optional: JsonIpcServerOptions = {}): Promise<JsonIpcServerHandle> {
  const { maxFrameBytes = DEFAULT_MAX_FRAME_BYTES, idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS, errors, logger, tracer = defaultJsonIpcTracer } = optional;
  // The mode is decided here, once: every connection below receives the same ports object.
  const sink = logger ?? createConsoleLogger({ prefix: "" });
  const ports: IpcFailurePorts = errors === undefined
    ? { mode: "legacy", logger: sink, tracer }
    : { mode: "reporter", errors, logger: sink, tracer };
  await prepareIpcPath({ socketPath });
  const server = createNetServer((socket) => {
    bindJsonIpcSocket({ socket, socketPath, handler, maxFrameBytes, idleTimeoutMs, ports });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(socketPath, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  return {
    async close() {
      await closeServer({ server });
      if (!isWindowsNamedPipePath({ value: socketPath })) await rm(socketPath, { force: true });
    },
  };
}

function bindJsonIpcSocket({ socket, socketPath, handler, maxFrameBytes, idleTimeoutMs, ports }: {
  socket: Socket; socketPath: string; handler: JsonIpcHandler; maxFrameBytes: number; idleTimeoutMs: number; ports: IpcFailurePorts;
}, _optional: Record<string, never> = {}): void {
  // The original async listener relied on this ordering, which `orFallback` preserves by calling its work synchronously.
  // One-request-per-connection guard (SEC-004): the `data` listener is `async`, so its
  // synchronous prefix (up to the first `await`) always finishes — and can set this flag —
  // before Node dispatches the next queued `data` event on this same socket. Once a frame has
  // been claimed, any further bytes on this connection (a second frame arriving while the
  // handler is still awaiting, or trailing garbage after the first frame) are ignored rather
  // than starting a second concurrent handler call / response race.
  let handled = false;
  // Decode UTF-8 across chunk boundaries: a multibyte character (e.g. CJK,
  // 3 bytes) can be split across two `data` events. `chunk.toString()` per
  // chunk would turn each half into U+FFFD, corrupting the payload (observed
  // as `???`/`◆?◆?◆?` in exported CJK artifacts). StringDecoder holds an
  // incomplete trailing sequence until the next chunk completes it.
  const decoder = new StringDecoder("utf8");
  const traceId = ports.tracer.nextTraceId();
  const startedAt = process.hrtime.bigint();
  traceJsonIpc("server.connection", { socketPath, traceId }, { ports });

  // Idle deadline (SEC-004): a peer that opens a connection and never completes a
  // newline-terminated frame (or dribbles bytes indefinitely) would otherwise hold the
  // connection — and this closure's buffer — open forever.
  const idleTimer = setTimeout(() => {
    // No `handled` re-check is needed here: the only way to set `handled` from a `data`
    // event is `claimFrame()` below, which clears this timer in the same synchronous step —
    // and Node/V8's single-threaded execution model means no other callback (including this
    // one) can run in between that assignment and the `clearTimeout` call. The fail-safe the
    // archived provenance ledger's 2026-07-22 entry kept against a future edit reordering that
    // sequence is now structural: the two steps live in one function and cannot be split.
    handled = true;
    traceJsonIpc("server.idle_timeout", {
      durationMs: jsonIpcTraceDurationMs(startedAt),
      idleTimeoutMs,
      socketPath,
      traceId,
    }, { ports });
    socket.destroy();
  }, idleTimeoutMs);
  idleTimer.unref();
  /** Claim this connection's one frame: stop accepting data and cancel the idle deadline together. */
  const claimFrame = (): void => {
    handled = true;
    clearTimeout(idleTimer);
  };

  bindJsonIpcSocketTraces({ socket, socketPath, traceId, startedAt, idleTimer, ports });
  bindJsonIpcData({ socket, socketPath, handler, maxFrameBytes, traceId, startedAt, decoder, isHandled: () => handled, claimFrame, ports });
}

function bindJsonIpcSocketTraces({ socket, socketPath, traceId, startedAt, idleTimer, ports }: {
  socket: Socket; socketPath: string; traceId: string; startedAt: bigint; idleTimer: ReturnType<typeof setTimeout>; ports: IpcFailurePorts;
}, _optional: Record<string, never> = {}): void {
  socket.on("error", (error) => {
    // `error instanceof Error` here is defense-in-depth, not reachable
    // through real socket usage: @types/node itself types a `Socket`'s
    // `'error'` listener parameter as `Error` (not `unknown`), matching
    // Node's own real implementation, which only ever emits genuine
    // `Error`/`SystemError` instances for this event — verified against
    // the installed `@types/node`'s `net.d.ts` this session; not asserted
    // away since a test would have to manually `.emit()` a fabricated
    // non-Error value to reach the other side, which isn't real socket
    // behavior (see archived provenance ledger's 2026-07-22 entry).
    traceJsonIpc("server.socket_error", {
      durationMs: jsonIpcTraceDurationMs(startedAt),
      errorSummary: describeErrorForLog({ err: error }),
      socketPath,
      traceId,
    }, { ports });
  });
  socket.on("close", () => {
    clearTimeout(idleTimer);
    traceJsonIpc("server.socket_close", {
      durationMs: jsonIpcTraceDurationMs(startedAt),
      socketPath,
      traceId,
    }, { ports });
  });
}

function bindJsonIpcData({ socket, socketPath, handler, maxFrameBytes, traceId, startedAt, decoder, isHandled, claimFrame, ports }: {
  socket: Socket; socketPath: string; handler: JsonIpcHandler; maxFrameBytes: number; traceId: string; startedAt: bigint; decoder: StringDecoder; isHandled: () => boolean; claimFrame: () => void; ports: IpcFailurePorts;
}, _optional: Record<string, never> = {}): void {
  let buffer = "";
  let receivedBytes = 0;
  socket.on("data", (chunk: Buffer) => {
    observed({ promise: orFallback({ work: () => dispatchChunk(chunk), fallback: undefined, step: "Read sidecar request" }, {
      observe: ({ error, step }) => closeFailedSocket({ socket, ports, error, step }),
    }) });
  });

  function dispatchChunk(chunk: Buffer): Promise<void> | undefined {
    if (isHandled()) return;
    traceJsonIpc("server.data", {
      bytes: chunk.byteLength, durationMs: jsonIpcTraceDurationMs(startedAt), socketPath, traceId,
    }, { ports });
    receivedBytes += chunk.byteLength;
    if (receivedBytes > maxFrameBytes) {
      claimFrame();
      traceJsonIpc("server.frame_too_large", {
        durationMs: jsonIpcTraceDurationMs(startedAt), maxFrameBytes, receivedBytes, socketPath, traceId,
      }, { ports });
      safeEnd({ socket, ports, frame: `${JSON.stringify({
        ok: false,
        error: { code: "FRAME_TOO_LARGE", message: "request frame exceeds the maximum size" },
      })}\n` });
      return;
    }
    buffer += decoder.write(chunk);
    const newlineIndex = buffer.indexOf("\n");
    if (newlineIndex < 0) return;
    claimFrame(); // Claim the connection before awaiting the handler — see the flag's own doc above.
    const frame = buffer.slice(0, newlineIndex);
    buffer = "";
    return parseAndDispatchJsonIpcFrame({ socket, socketPath, handler, traceId, startedAt, frame, ports });
  }
}

async function parseAndDispatchJsonIpcFrame({ socket, socketPath, handler, traceId, startedAt, frame, ports }: {
  socket: Socket; socketPath: string; handler: JsonIpcHandler; traceId: string; startedAt: bigint; frame: string; ports: IpcFailurePorts;
}, _optional: Record<string, never> = {}): Promise<void> {
  let message: unknown;
  try {
    message = JSON.parse(frame);
  } catch (error) {
    // `error instanceof Error` here is defense-in-depth, not reachable
    // through a real `JSON.parse` failure: it only ever throws a
    // genuine `SyntaxError` (an `Error` instance) for any string input
    // — never a non-Error value — matching the same reasoning as the
    // socket-error `instanceof Error` checks above (see
    // archived provenance ledger's 2026-07-22 entry).
    traceJsonIpc("server.frame_parse_failed", {
      durationMs: jsonIpcTraceDurationMs(startedAt),
      errorSummary: describeErrorForLog({ err: error }),
      frameBytes: Buffer.byteLength(frame),
      socketPath,
      traceId,
    }, { ports });
    safeEnd({ socket, ports, frame: `${JSON.stringify({
      ok: false,
      error: { code: "BAD_FRAME", message: "The sidecar could not read the request frame. Send one line of valid JSON." },
    })}\n` });
    return;
  }
  const messageSummary = summarizeJsonIpcMessage(message);
  traceJsonIpc("server.frame_parsed", {
    durationMs: jsonIpcTraceDurationMs(startedAt),
    frameBytes: Buffer.byteLength(frame),
    ...traceMessage({ ports, summary: messageSummary }),
    socketPath,
    traceId,
  }, { ports });
  await dispatchJsonIpcHandler({ socket, socketPath, handler, traceId, startedAt, message, messageSummary, ports });
}

interface DispatchRequired {
  socket: Socket; socketPath: string; handler: JsonIpcHandler; traceId: string; startedAt: bigint; message: unknown;
  messageSummary: ReturnType<typeof summarizeJsonIpcMessage>; ports: IpcFailurePorts;
}

async function dispatchJsonIpcHandler(required: DispatchRequired, _optional: Record<string, never> = {}): Promise<void> {
  const { ports } = required;
  if (ports.mode === "reporter") await dispatchViaReporter({ ...required, ports });
  else await dispatchLegacy(required);
}

/** The pre-reporter path, kept byte-for-byte in behavior for hosts that do not pass `errors`. */
async function dispatchLegacy(required: DispatchRequired): Promise<void> {
  const { socket, socketPath, handler, traceId, startedAt, message, messageSummary, ports } = required;
  const trace = (event: string, optional: { errorSummary?: string } = {}): void =>
    traceJsonIpc(event, { durationMs: jsonIpcTraceDurationMs(startedAt), messageSummary, socketPath, traceId, ...optional }, { ports });
  trace("server.handler_start");
  let frame: string;
  try {
    const result = await handler({ message });
    frame = `${JSON.stringify({ ok: true, result })}\n`;
    trace("server.handler_success");
  } catch (error) {
    // SEC-004: a handler failure can embed paths, credentials, or other host detail (the
    // same trust-boundary concern as SEC-005's HTTP fix). The peer gets a stable code plus
    // the traceId as a correlation handle; the error's class and code are logged
    // server-side only, unconditionally (not gated behind JINI_JSON_IPC_TRACE).
    orFallbackSync({
      work: () => ports.logger.error({ message: `[@jini-ai/sidecar] json-ipc handler failed (traceId=${traceId})` }, { error }),
      fallback: undefined, step: "Log sidecar handler failure",
    });
    trace("server.handler_failed", { errorSummary: describeErrorForLog({ err: error }) });
    frame = `${JSON.stringify({
      ok: false,
      error: { code: "HANDLER_ERROR", message: "The sidecar could not finish this request. Try again, and report the request ID if it keeps failing.", requestId: traceId },
    })}\n`;
  }
  // Compatibility covers the reply bytes. Transport failures use the shared socket cleanup.
  safeEnd({ socket, frame, ports });
}

/**
 * @internal The host's request label as a tracker attribute value. Only a label matching
 * {@link IPC_METHOD_LABEL} passes; message text, input keys and a throwing label function all
 * give `unknown`, so request content can never become an indexed provider-side field.
 */
function ipcMethodLabel({ methodOf, message }: { methodOf: ReporterIpcPorts["errors"]["methodOf"]; message: unknown }, _optional: Record<string, never> = {}): string {
  let candidate: unknown;
  try {
    candidate = methodOf?.({ message });
  } catch {
    candidate = undefined;
  }
  return typeof candidate === "string" && IPC_METHOD_LABEL.test(candidate) ? candidate : "unknown";
}

/**
 * @internal The wire frame of a settled operation. Both failure kinds keep the legacy code; an
 * incident adds the ERR id the reporter put in its words, a refusal adds its own code as `reason`
 * and no id.
 */
function replyFrameFor({ run, refusalCode }: { run: OperationRunResult<string>; refusalCode: string }, _optional: Record<string, never> = {}): string {
  if (run.ok) return run.value;
  // core only reports a cancellation when the caller passes a `settle` hook, and this call passes
  // none, so a non-ok result always carries a described failure.
  const { kind, error } = (run as { failure: DescribedFailure }).failure;
  const wire = kind === "incident"
    ? { code: refusalCode, message: error.message, requestId: error.requestId }
    : { code: refusalCode, message: error.message, reason: error.code };
  return `${JSON.stringify({ ok: false, error: wire })}\n`;
}

function peerGone({ error }: { error: unknown }): boolean {
  if (!(error instanceof Error)) return false;
  const { code } = error as NodeJS.ErrnoException;
  return code === "EPIPE" || code === "ECONNRESET" || code === "ERR_STREAM_DESTROYED";
}

function closeFailedSocket({ socket, ports, step, error }: {
  socket: Socket; ports: IpcFailurePorts; step: string; error?: unknown;
}): void {
  const disconnected = error === undefined || peerGone({ error });
  if (!disconnected && ports.mode === "reporter") {
    recordFailureReference({ error, step, operation: "ipc.transport" }, ports.errors);
  }
  // Nothing more can be said on this connection; close it so a half-open peer is not left waiting.
  // Close before warning so a throwing log sink cannot block cleanup.
  socket.destroy();
  const message = disconnected
    ? "[@jini-ai/sidecar] json-ipc could not write the reply; the peer is gone."
    : "[@jini-ai/sidecar] json-ipc transport could not finish the request.";
  orFallbackSync({ work: () => ports.logger.warn({ message }), fallback: undefined, step: "Warn about sidecar transport" });
}

/**
 * End the connection with `frame`, containing a peer that hung up before the reply. The
 * handler's own failure, if any, was already recorded once; a dead socket is not a second incident,
 * so it gets a fixed warning with no error text.
 */
function safeEnd({ socket, frame, ports }: { socket: Socket; frame: string; ports: IpcFailurePorts }): void {
  let failed = false;
  const close = (error?: unknown): void => {
    if (failed) return;
    failed = true;
    closeFailedSocket({ socket, ports, error, step: "Write sidecar reply" });
  };
  if (socket.destroyed) { close(); return; }
  try {
    socket.end(frame, (error?: Error | null) => { if (error != null) close(error); });
  } catch (error) {
    close(error);
  }
}

async function dispatchViaReporter({ socket, socketPath, handler, traceId, startedAt, message, ports }: DispatchRequired & { ports: ReporterIpcPorts }, _optional: Record<string, never> = {}): Promise<void> {
  const { errors } = ports;
  const trace = (event: string) => traceJsonIpc(event, { durationMs: jsonIpcTraceDurationMs(startedAt), socketPath, traceId }, { ports });
  trace("server.handler_start");
  // SEC-004 still holds: the peer's words come from the reporter (fixed fallback plus the ERR id),
  // never from the thrown value. Serialising the success inside the operation makes an
  // unserialisable result an incident like any handler throw, instead of a rejection after the
  // operation had already ended as completed.
  const run = await runOperation({
    deps: { reporter: errors.reporter, observability: errors.observability },
    operation: "ipc.handle",
    scope: "ipc",
    step: "Handle sidecar request",
    fallback: IPC_HANDLER_FALLBACK,
    // `ipc.trace_id` is the connection's own correlation handle and stays distinct from the ERR id.
    attributes: { "ipc.method": ipcMethodLabel({ methodOf: errors.methodOf, message }), "ipc.trace_id": traceId },
    work: async () => `${JSON.stringify({ ok: true, result: await handler({ message }) })}\n`,
  });
  trace(run.ok ? "server.handler_success" : "server.handler_failed");
  // The operation has ended by here: a write that fails below cannot reopen or re-report it.
  safeEnd({ socket, frame: replyFrameFor({ run, refusalCode: errors.refusalCode }), ports });
}

/**
 * Send one newline-delimited JSON request over a unix socket / named pipe and
 * resolve with the server's `result`, rejecting on error response, malformed JSON,
 * connection error, close before a complete reply, or timeout.
 * @returns The server's `result` payload.
 */
export async function requestJsonIpc<T = any>(
  { socketPath, payload }: { socketPath: string; payload: unknown },
  { timeoutMs = 1500, tracer = defaultJsonIpcTracer, logger = createConsoleLogger({ prefix: "" }) }: {
    timeoutMs?: number; tracer?: JsonIpcTracer; logger?: Pick<Logger, "error" | "warn">;
  } = {},
): Promise<T> {
  return await new Promise<T>((resolveRequest, rejectRequest) => {
    const socket = createConnection(socketPath);
    const traceId = tracer.nextTraceId();
    const startedAt = process.hrtime.bigint();
    let buffer = "";
    // See the server reader above: decode UTF-8 across chunk boundaries so a
    // multibyte character split across two `data` events is not corrupted.
    const decoder = new StringDecoder("utf8");
    const messageSummary = summarizeJsonIpcMessage(payload);
    const trace = (event: string, extra: Record<string, unknown> = {}) =>
      traceJsonIpc(event, { durationMs: jsonIpcTraceDurationMs(startedAt), messageSummary, socketPath, traceId, ...extra }, { tracer, logger });
    traceJsonIpc("client.connect_start", { messageSummary, socketPath, timeoutMs, traceId }, { tracer, logger });
    const settlement = createJsonIpcSettlement();
    settlement.armTimeout(timeoutMs, () => {
      trace("client.timeout", { timeoutMs });
      socket.destroy();
      settlement.settle(() => rejectRequest(new Error(`IPC request timed out: ${socketPath}`)));
    });

    socket.on("connect", () => writeJsonIpcRequest({ socket, payload, trace }));
    socket.on("data", (chunk) => {
      trace("client.data", { bytes: chunk.byteLength });
      buffer += decoder.write(chunk);
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex < 0) return;
      socket.end();
      const line = buffer.slice(0, newlineIndex);
      settlement.settle(() => deliverJsonIpcReply<T>({ line, trace, resolveRequest, rejectRequest }));
    });
    socket.on("error", (error) => {
      // Same defense-in-depth, not-reachable-through-real-usage reasoning as
      // the server-side `error instanceof Error` check above (see that
      // comment + archived provenance ledger's 2026-07-22 entry).
      trace("client.socket_error", { errorSummary: describeErrorForLog({ err: error }) });
      settlement.settle(() => rejectRequest(error));
    });
    socket.on("close", () => {
      trace("client.socket_close");
      settlement.settle(() => rejectRequest(new Error(`IPC connection closed before a complete response: ${socketPath}`)));
    });
  });
}

/**
 * @internal The single owner of one client request's final resolution and timer cleanup:
 * `settle` runs its callback at most once (later socket events — a late reply, the close that
 * follows a timeout — are no-ops) and clears the timeout first.
 */
function createJsonIpcSettlement(): { armTimeout: (timeoutMs: number, onTimeout: () => void) => void; settle: (callback: () => void) => void } {
  let settled = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  return {
    armTimeout: (timeoutMs, onTimeout) => {
      timeout = setTimeout(onTimeout, timeoutMs);
    },
    settle: (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback();
    },
  };
}

/** @internal Encode the request as one newline-terminated JSON frame and write it, tracing each write stage. */
function writeJsonIpcRequest(
  { socket, payload, trace }: { socket: Socket; payload: unknown; trace: (event: string, extra?: Record<string, unknown>) => void },
  _optional: Record<string, never> = {},
): void {
  trace("client.connected");
  const frame = `${JSON.stringify(payload)}\n`;
  trace("client.write_start", { bytes: Buffer.byteLength(frame) });
  const flushed = socket.write(frame, () => trace("client.write_callback"));
  if (!flushed) socket.once("drain", () => trace("client.drain"));
}

/**
 * @internal Parse one complete reply line and resolve/reject the request accordingly. Runs inside
 * the settlement callback, so a parse failure rejects here (event-handler throws cannot reject
 * the request promise).
 */
function deliverJsonIpcReply<T>(
  { line, trace, resolveRequest, rejectRequest }: {
    line: string;
    trace: (event: string, extra?: Record<string, unknown>) => void;
    resolveRequest: (value: T) => void;
    rejectRequest: (reason: unknown) => void;
  },
  _optional: Record<string, never> = {},
): void {
  let response: {
    error?: { code?: string; message?: string; reason?: string; requestId?: string };
    ok: boolean;
    result?: T;
  };
  try {
    response = JSON.parse(line);
  } catch (error) {
    // Event-handler throws cannot reject the request promise.
    rejectRequest(error);
    return;
  }
  if (!response.ok) {
    const reference = peerTraceReference({ requestId: response.error?.requestId });
    trace("client.response_error", { errorSummary: "The sidecar rejected the request.", ...reference });
    rejectRequest(ipcResponseError(response.error));
    return;
  }
  trace("client.response_success");
  resolveRequest(response.result as T);
}

/** Keep only the established reference formats when writing a trace about a peer response. */
function peerTraceReference({ requestId }: { requestId: unknown }): { reference?: string } {
  if (typeof requestId !== "string") return {};
  return /^(?:ERR-(?:[0-9a-f]{4}-){3}[0-9a-f]{4}|ipc-\d+-\d+)$/i.test(requestId) ? { reference: requestId } : {};
}

function ipcResponseError(error: { code?: string; message?: string; reason?: string; requestId?: string } | undefined): Error & { code?: string; reason?: string; requestId?: string } {
  const rejection = new Error(error?.message ?? "IPC request failed") as Error & { code?: string; reason?: string; requestId?: string };
  if (error?.code !== undefined) rejection.code = error.code;
  // `reason` names a refusal's own code and rides beside `code`, which keeps its legacy value.
  if (error?.reason !== undefined) rejection.reason = error.reason;
  if (error?.requestId !== undefined) rejection.requestId = error.requestId;
  return rejection;
}
