/**
 * @file The settings change stream's position rules, shared by every transport that serves it:
 * where a subscriber resumes, how the cursor advances, and the `settings-resume` frame that tells a
 * page whether the changes it missed are coming. Pure apart from the injected ledger reads.
 */

/** Where one subscriber starts, and whether everything after the position it asked for follows. */
export interface SettingsResumePoint { readonly cursor: number; readonly replayed: boolean }

/**
 * Resume point. `Last-Event-ID` is set by the browser automatically on `EventSource`'s own
 * reconnect, so a dropped connection replays the writes missed in the gap instead of silently
 * skipping them. A fresh subscriber starts at the current head — it has just loaded its values,
 * so replaying history would only make it re-read what it already has. Explicit tab handoff
 * or visibility reconnect uses afterRevision because a new EventSource cannot set headers.
 * Native Last-Event-ID takes precedence after that new source automatically reconnects.
 *
 * It is nonetheless client-supplied input naming a position in a ledger shared by every
 * workspace, so it is clamped INTO the ledger. An id past the head would otherwise park the
 * cursor in the future, and `seq > cursor` would then match nothing for as long as the tab
 * stayed open — a feed that is silently and permanently dead while still looking connected.
 *
 * `replayed` is true only for a supplied position inside this ledger: then nothing after it is lost.
 *
 * @complexity O(1).
 */
export function resolveSettingsResumePoint(
  { lastEventId, afterRevision, head }: { lastEventId: unknown; afterRevision: unknown; head: number },
  _optional: Record<string, never> = {},
): SettingsResumePoint {
  const requested = lastEventId ?? (typeof afterRevision === "string" ? afterRevision : undefined);
  // An empty value is no position at all, not position 0.
  const resumeFrom = requested ? Number(requested) : Number.NaN;
  if (!Number.isFinite(resumeFrom) || resumeFrom < 0) return { cursor: head, replayed: false };
  return { cursor: Math.min(resumeFrom, head), replayed: resumeFrom <= head };
}

/**
 * The newest ledger position up to `head` that this workspace can read, or 0 when it has none. The
 * ledger is shared, so handing out `head` itself would show a subscriber other workspaces' writes.
 * `readNextSeq` answers the first readable position after `sinceSeq`.
 * @complexity O(log head) one-row indexed reads.
 */
export async function latestVisibleSettingsSeq(
  { head, readNextSeq }: { head: number; readNextSeq: (required: { sinceSeq: number }) => Promise<number | undefined> },
  _optional: Record<string, never> = {},
): Promise<number> {
  let found = 0;
  let upper = head;
  while (found < upper) {
    const middle = Math.floor((found + upper) / 2);
    const seq = await readNextSeq({ sinceSeq: middle });
    if (seq !== undefined && seq <= upper) found = seq;
    else upper = middle;
  }
  return found;
}

/**
 * Tells the page whether the changes since its position are coming; anything but `true` makes it
 * reload. A page without a usable position is also given one, so its next reconnect can resume.
 * An older page ignores the event and still resumes from the id.
 * @returns The frame, or `undefined` when the stream closed during the position read. A rejected
 * read propagates: the caller reports it and sends nothing, which the page treats like `false`.
 */
export async function buildSettingsResumeFrame({ head, resume, readNextSeq, isClosed, lastEmittedId }: {
  head: number; resume: SettingsResumePoint;
  readNextSeq: (required: { sinceSeq: number }) => Promise<number | undefined>;
  isClosed: () => boolean; lastEmittedId: () => number;
}, _optional: Record<string, never> = {}): Promise<string | undefined> {
  const position = resume.replayed ? undefined : await latestVisibleSettingsSeq({ head, readNextSeq });
  if (isClosed()) return undefined;
  // A batch written meanwhile already carries a newer id; never move the page's position back.
  const id = position !== undefined && lastEmittedId() === resume.cursor ? `id: ${position}\n` : "";
  return `${id}event: settings-resume\ndata: ${JSON.stringify({ replayed: resume.replayed })}\n\n`;
}

/**
 * The cursor after one examined page. `ledgerHead` must be read BEFORE the page.
 * @complexity O(1).
 */
export function advanceSettingsCursor(
  { cursor, batchCursor, examinedCount, pageSize, ledgerHead }: {
    cursor: number; batchCursor: number; examinedCount: number; pageSize: number; ledgerHead: number;
  },
  _optional: Record<string, never> = {},
): number {
  // Advance even when nothing was visible, so writes this viewer cannot see are examined once
  // rather than on every tick forever.
  //
  // A SHORT page is what makes that true now that the query is workspace-filtered: fewer than
  // `pageSize` rows means the predicate ran out of matches before it ran out of
  // ledger, so everything up to `ledgerHead` has been examined and can be skipped past.
  // Advancing only to `batchCursor` would leave the cursor parked behind a busy neighbour's
  // rows and re-walk them on every tick for the life of the connection.
  const examined = examinedCount < pageSize ? ledgerHead : batchCursor;
  return Math.max(cursor, examined, batchCursor);
}

/**
 * Response headers for this SSE stream's opening `writeHead()`, minus `Connection` on an HTTP/2
 * request. Node's http2 compatibility layer throws `ERR_HTTP2_INVALID_CONNECTION_HEADER` the moment
 * a `connection` header reaches `writeHead()` — HTTP/2 has no per-hop connection semantics for it to
 * describe. Dropping it there costs nothing real: `keep-alive` was never anything but HTTP/1.1's
 * already-default behavior for a persistent connection, so omitting the header changes no observable
 * behavior for an HTTP/1.1 client, only stops a header HTTP/2 cannot accept from being sent to one.
 *
 * @complexity O(1).
 */
export function settingsStreamHeaders({ httpVersionMajor }: { httpVersionMajor: number }, _optional: Record<string, never> = {}): Record<string, string> {
  return {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    ...(httpVersionMajor < 2 ? { Connection: "keep-alive" } : {}),
    // Defeats nginx response buffering, which otherwise holds frames until the buffer fills —
    // indistinguishable from the feed being broken.
    "X-Accel-Buffering": "no",
  };
}
