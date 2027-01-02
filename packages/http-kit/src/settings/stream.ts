import { observed, orFallbackSync } from "@jini-ai/core/errors/idioms";
import type { Request, Response } from "express";
import {
  advanceSettingsCursor, buildSettingsResumeFrame, resolveSettingsResumePoint, settingsStreamHeaders,
  type Authorize, type SettingsChangeFeed, type SettingsResumePoint,
} from "@jini-ai/core/settings";
import type { SettingsHttpOptions, Scheduler } from "./contracts.js";
import { recordSettingsFailure } from "./shared.js";

interface StreamRequired {
  request: Request; response: Response; workspaceId: string; principalId: string;
  changeFeed: SettingsChangeFeed; authorize: Authorize; permission: string; scheduler: Scheduler;
  onClose: (required: { close: () => void }) => void;
  isDisposed: () => boolean;
}

type ErrorReporter = (operation: string, error: unknown) => void;

/** Polls that may fail in a row before the stream gives up; a brief outage must not end a live stream. */
const MAX_CONSECUTIVE_POLL_FAILURES = 5;

/** `cursor` is internal; only the workspace-scoped `lastEmittedId` ever reaches the wire. */
interface FeedPosition { cursor: number; lastEmittedId: number }
type FeedViewer = { workspaceId: string; principalId: string };

/** Read one bounded page and advance the cursor; undefined once the stream closed during a read. */
async function readPage({ changeFeed, viewer, pageSize, position, isClosed }: {
  changeFeed: SettingsChangeFeed; viewer: FeedViewer; pageSize: number; position: FeedPosition; isClosed: () => boolean;
}): Promise<Awaited<ReturnType<SettingsChangeFeed["collect"]>> | undefined> {
  // Snapshot head before the page: concurrent writes must never be skipped.
  const ledgerHead = await changeFeed.head({});
  if (isClosed()) return undefined;
  const batch = await changeFeed.collect({ sinceSeq: position.cursor, limit: pageSize, viewer });
  if (isClosed()) return undefined;
  position.cursor = advanceSettingsCursor({ cursor: position.cursor, batchCursor: batch.cursor, examinedCount: batch.examinedCount, pageSize, ledgerHead });
  return batch;
}

/**
 * One poll step: collect a bounded page and emit a settings-changed event; overlapping ticks are
 * skipped. A failed read leaves the cursor untouched, so the next tick examines the same window;
 * only a run of failures, or a failed socket write, ends the stream.
 */
function createPollTick(
  { response, changeFeed, viewer, pageSize, position, isClosed, recordError, reportError }: {
    response: Response; changeFeed: SettingsChangeFeed; viewer: FeedViewer;
    pageSize: number; position: FeedPosition; isClosed: () => boolean; recordError: ErrorReporter; reportError: ErrorReporter;
  },
): () => Promise<void> {
  let ticking = false;
  let failures = 0;
  const read = async () => {
    try {
      const batch = await readPage({ changeFeed, viewer, pageSize, position, isClosed });
      failures = 0;
      return batch;
    } catch (error) {
      failures += 1;
      if (!isClosed()) (failures < MAX_CONSECUTIVE_POLL_FAILURES ? recordError : reportError)("poll", error);
      return undefined;
    }
  };
  return async (): Promise<void> => {
    if (isClosed() || ticking) return;
    ticking = true;
    try {
      const batch = await read();
      if (!batch?.namespaces.length) return;
      // The internal global head is never disclosed as an event id.
      position.lastEmittedId = Math.max(position.lastEmittedId, batch.cursor);
      response.write(`id: ${position.lastEmittedId}\nevent: settings-changed\ndata: ${JSON.stringify({ namespaces: batch.namespaces })}\n\n`);
    } catch (error) { reportError("poll", error); }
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
  return { close, release, fail, record: (operation: string, error: unknown): void => { report(operation, error); }, schedule, isClosed: () => closed, writable };
}

function writeFailureFrame({ response, requestId }: { response: Response; requestId: string | undefined }): void {
  const data = { code: "SETTINGS_FEED_UNAVAILABLE", message: "Settings updates stopped. Reconnect to resume updates.", requestId };
  orFallbackSync({
    work: () => response.write(`event: settings-error\ndata: ${JSON.stringify(data)}\n\n`),
    fallback: false, step: "Send settings feed failure before closing",
  });
}

function scheduleStream(
  { required, lifetime, position, timings }: {
    required: StreamRequired; lifetime: ReturnType<typeof streamLifetime>; position: FeedPosition; timings: StreamTimings;
  },
): void {
  const { response, workspaceId, principalId, changeFeed } = required;
  const { schedule, fail: reportError, record: recordError, close, isClosed } = lifetime;
  const tick = createPollTick({ response, changeFeed, viewer: { workspaceId, principalId }, pageSize: timings.pageSize, position, isClosed, recordError, reportError });
  const reauthorize = createReauthorizer({ required, isClosed, close, reportError });
  schedule(timings.pollIntervalMs, () => observed({ promise: tick() }));
  schedule(timings.keepaliveIntervalMs, () => {
    if (isClosed()) return;
    try { response.write(": keepalive\n\n"); } catch (error) { reportError("keepalive", error); }
  });
  schedule(timings.reauthorizeIntervalMs, () => observed({ promise: reauthorize() }));
}

/** Tell the page whether what it missed follows. A failed position read sends nothing, so the page reloads. */
async function writeResumeFrame({ required, lifetime, head, resume, position }: {
  required: StreamRequired; lifetime: ReturnType<typeof streamLifetime>; head: number; resume: SettingsResumePoint; position: FeedPosition;
}): Promise<void> {
  const { response, changeFeed, workspaceId, principalId } = required;
  let frame: string | undefined;
  try {
    frame = await buildSettingsResumeFrame({
      head, resume, isClosed: lifetime.isClosed, lastEmittedId: () => position.lastEmittedId,
      readNextSeq: async ({ sinceSeq }) => {
        const page = await changeFeed.collect({ sinceSeq, limit: 1, viewer: { workspaceId, principalId } });
        return page.examinedCount > 0 ? page.cursor : undefined;
      },
    });
  } catch (error) { lifetime.record("resume", error); }
  if (frame !== undefined) response.write(frame);
}

/** Open after HTTP authorization. A terminal fault sends one reference and closes the feed. */
export async function openSettingsChangeStream(required: StreamRequired, optional: SettingsHttpOptions = {}): Promise<() => void> {
  const { request, response, changeFeed } = required;
  const timings = readStreamTimings(optional);
  const lifetime = streamLifetime({ required, optional });
  try {
    const head = await changeFeed.head({});
    if (lifetime.isClosed() || required.isDisposed() || !lifetime.writable()) { lifetime.close(); return lifetime.close; }
    /** A client's Last-Event-ID resumes at or before the ledger head; a missing or unusable id starts at head. Pure. */
    const resume = resolveSettingsResumePoint({
      lastEventId: request.headers["last-event-id"], afterRevision: request.query?.afterRevision, head,
    });
    const position: FeedPosition = { cursor: resume.cursor, lastEmittedId: resume.cursor };
    /** HTTP/2 forbids the Connection header; HTTP/1 needs it to keep the stream open. Pure. */
    response.writeHead(200, settingsStreamHeaders({ httpVersionMajor: request.httpVersionMajor }));
    scheduleStream({ required, lifetime, position, timings });
    if (lifetime.isClosed()) return lifetime.close;
    response.write(": connected\n\n");
    await writeResumeFrame({ required, lifetime, head, resume, position });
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
