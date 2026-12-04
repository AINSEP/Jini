import { observed, orFallbackSync } from "@jini-ai/core/errors/idioms";
import type { Request, Response } from "express";
import type { Authorize, SettingsChangeFeed } from "@jini-ai/core/settings";
import type { SettingsHttpOptions, Scheduler } from "./contracts.js";
import { recordSettingsFailure } from "./shared.js";

interface StreamRequired {
  request: Request; response: Response; workspaceId: string; principalId: string;
  changeFeed: SettingsChangeFeed; authorize: Authorize; permission: string; scheduler: Scheduler;
  onClose: (required: { close: () => void }) => void;
  isDisposed: () => boolean;
}

type ErrorReporter = (operation: string, error: unknown) => void;

/** One poll step: collect a bounded page and emit a settings-changed event; overlapping ticks are skipped. */
function createPollTick(
  { response, changeFeed, viewer, pageSize, cursor: initialCursor, isClosed, reportError }: {
    response: Response; changeFeed: SettingsChangeFeed; viewer: { workspaceId: string; principalId: string };
    pageSize: number; cursor: number; isClosed: () => boolean; reportError: ErrorReporter;
  },
): () => Promise<void> {
  let cursor = initialCursor;
  let lastEmittedId = initialCursor;
  let ticking = false;
  return async (): Promise<void> => {
    if (isClosed() || ticking) return;
    ticking = true;
    try {
      // Snapshot head before the page: concurrent writes must never be skipped.
      const ledgerHead = await changeFeed.head({});
      if (isClosed()) return;
      const batch = await changeFeed.collect({ sinceSeq: cursor, limit: pageSize, viewer });
      if (isClosed()) return;
      const examined = batch.examinedCount < pageSize ? ledgerHead : batch.cursor;
      cursor = Math.max(cursor, examined, batch.cursor);
      if (!batch.namespaces.length) return;
      // The internal global head is never disclosed as an event id.
      lastEmittedId = Math.max(lastEmittedId, batch.cursor);
      response.write(`id: ${lastEmittedId}\nevent: settings-changed\ndata: ${JSON.stringify({ namespaces: batch.namespaces })}\n\n`);
    } catch (error) { if (!isClosed()) reportError("poll", error); }
    finally { ticking = false; }
  };
}

/** Periodic re-authorization: closes the stream once the principal loses the permission. */
function createReauthorizer(
  { required, isClosed, close, reportError }: { required: StreamRequired; isClosed: () => boolean; close: () => void; reportError: ErrorReporter },
): () => Promise<void> {
  let checkingAuthorization = false;
  return async (): Promise<void> => {
    if (isClosed() || checkingAuthorization) return;
    checkingAuthorization = true;
    try {
      const { principalId, workspaceId, permission } = required;
      const result = await required.authorize({ principalId, workspaceId, permission, entityType: "setting-value" });
      if (!isClosed() && !result.allowed) close();
    } catch (error) { if (!isClosed()) reportError("re-authorization", error); }
    finally { checkingAuthorization = false; }
  };
}

type StreamTimings = ReturnType<typeof readStreamTimings>;

function streamLifetime({ required, optional }: { required: StreamRequired; optional: SettingsHttpOptions }) {
  const { request, response, scheduler } = required;
  let closed = false;
  const cancellations: Array<() => void> = [];
  const report = (operation: string, error: unknown): string | undefined => recordSettingsFailure(
    { operation, error, step: `Settings feed ${operation}` }, optional,
  );
  const recover = (operation: string, effect: () => void): void => {
    try { effect(); } catch (error) { report(operation, error); }
  };
  const release = (): void => {
    closed = true;
    // Every resource gets its own boundary so one failed cancellation cannot leak the others.
    for (const cancel of cancellations.splice(0)) recover("cancel", cancel);
    recover("request-listener", () => { request.off("close", close); });
    recover("response-listener", () => { response.off("close", close); });
  };
  const writable = () => !response.destroyed && !response.writableEnded;
  const close = (): void => {
    if (closed) return;
    release();
    recover("close", () => { required.onClose({ close }); });
    if (writable()) recover("end", () => { response.end(); });
  };
  const fail: ErrorReporter = (operation, error) => {
    if (closed) return;
    const requestId = report(operation, error);
    // A failed socket write may already have closed the connection.
    if (writable() && operation !== "keepalive") writeFailureFrame({ response, requestId });
    close();
  };
  const schedule = (intervalMs: number, callback: () => void): void => {
    const cancel = scheduler.every({ intervalMs, callback });
    if (closed) recover("cancel", cancel); else cancellations.push(cancel);
  };
  request.on("close", close);
  response.on("close", close);
  return { close, release, fail, schedule, isClosed: () => closed, writable };
}

function writeFailureFrame({ response, requestId }: { response: Response; requestId: string | undefined }): void {
  const data = { code: "SETTINGS_FEED_UNAVAILABLE", message: "Settings updates stopped. Reconnect to resume updates.", requestId };
  orFallbackSync({
    work: () => response.write(`event: settings-error\ndata: ${JSON.stringify(data)}\n\n`),
    fallback: false, step: "Send settings feed failure before closing",
  });
}

function scheduleStream(
  { required, lifetime, cursor, timings }: {
    required: StreamRequired; lifetime: ReturnType<typeof streamLifetime>; cursor: number; timings: StreamTimings;
  },
): void {
  const { response, workspaceId, principalId, changeFeed } = required;
  const { schedule, fail: reportError, close, isClosed } = lifetime;
  const tick = createPollTick({ response, changeFeed, viewer: { workspaceId, principalId }, pageSize: timings.pageSize, cursor, isClosed, reportError });
  const reauthorize = createReauthorizer({ required, isClosed, close, reportError });
  schedule(timings.pollIntervalMs, () => observed({ promise: tick() }));
  schedule(timings.keepaliveIntervalMs, () => {
    if (isClosed()) return;
    try { response.write(": keepalive\n\n"); } catch (error) { reportError("keepalive", error); }
  });
  schedule(timings.reauthorizeIntervalMs, () => observed({ promise: reauthorize() }));
}

/** Open after HTTP authorization. A terminal fault sends one reference and closes the feed. */
export async function openSettingsChangeStream(required: StreamRequired, optional: SettingsHttpOptions = {}): Promise<() => void> {
  const { request, response, changeFeed } = required;
  const timings = readStreamTimings(optional);
  const lifetime = streamLifetime({ required, optional });
  try {
    const head = await changeFeed.head({});
    if (lifetime.isClosed() || required.isDisposed() || !lifetime.writable()) { lifetime.close(); return lifetime.close; }
    const cursor = resumeCursor({ lastEventId: request.headers["last-event-id"], head });
    response.writeHead(200, sseHeaders({ httpVersionMajor: request.httpVersionMajor }));
    scheduleStream({ required, lifetime, cursor, timings });
    if (!lifetime.isClosed()) response.write(": connected\n\n");
  } catch (error) {
    if (response.headersSent) lifetime.fail("open", error);
    else { lifetime.release(); throw error; }
  }
  return lifetime.close;
}

/** Fill the documented defaults, then refuse any non-positive page size or interval before an effect. Pure. */
function readStreamTimings(optional: SettingsHttpOptions): {
  pageSize: number; pollIntervalMs: number; keepaliveIntervalMs: number; reauthorizeIntervalMs: number;
} {
  const timings = {
    pageSize: optional.revisionPageSize ?? 200,
    pollIntervalMs: optional.pollIntervalMs ?? 1_000,
    keepaliveIntervalMs: optional.keepaliveIntervalMs ?? 25_000,
    reauthorizeIntervalMs: optional.reauthorizeIntervalMs ?? 30_000,
  };
  const intervals = [timings.pollIntervalMs, timings.keepaliveIntervalMs, timings.reauthorizeIntervalMs];
  if (!Number.isSafeInteger(timings.pageSize) || timings.pageSize <= 0 || intervals.some((n) => !Number.isFinite(n) || n <= 0)) {
    throw new RangeError("settings feed page size and intervals must be positive");
  }
  return timings;
}


/** A client's Last-Event-ID resumes at or before the ledger head; a missing or unusable id starts at head. Pure. */
function resumeCursor(required: { lastEventId: unknown; head: number }): number {
  const resumeFrom = Number(required.lastEventId);
  return Number.isFinite(resumeFrom) && resumeFrom >= 0 ? Math.min(resumeFrom, required.head) : required.head;
}

/** HTTP/2 forbids the Connection header; HTTP/1 needs it to keep the stream open. Pure. */
function sseHeaders(required: { httpVersionMajor: number }): Record<string, string> {
  return {
    "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform",
    ...(required.httpVersionMajor < 2 ? { Connection: "keep-alive" } : {}), "X-Accel-Buffering": "no",
  };
}
