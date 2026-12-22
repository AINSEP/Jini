'use client';

/**
 * Tells an open tab that the server now runs a different build than the one the tab first talked to.
 * The server side is `@jini-ai/http-kit/build-identity`, or anything answering `{ buildIdentity }`.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

/** A host's own read (auth headers, desktop bridge). Should honor `signal`; anything but a non-empty string is "unknown". */
export type BuildIdentityFetcher = (required: { signal: AbortSignal }) => Promise<unknown>;
/** An endpoint URL, or the host's fetcher. */
export type BuildIdentitySource = string | BuildIdentityFetcher;
/** `unknown` until a read succeeds; a failed read never makes a tab `stale`. */
export type BuildIdentityStatus = 'unknown' | 'current' | 'stale';

export interface UseBuildIdentityResult {
  status: BuildIdentityStatus;
  /** The server's latest identity, or `null` before the first successful read. */
  serverIdentity: string | null;
  /** True when stale and this server identity has not been dismissed. */
  showNotice: boolean;
  /** Hides the notice for the current server identity; a newer one shows it again. */
  dismiss: () => void;
}

const READ_TIMEOUT_MS = 10_000;

async function load(source: BuildIdentitySource, signal: AbortSignal): Promise<unknown> {
  if (typeof source !== 'string') return source({ signal });
  const response = await fetch(source, { cache: 'no-store', signal });
  // An error page or a proxy's 502 body says nothing about which build is running.
  if (!response.ok) return null;
  return ((await response.json()) as { buildIdentity?: unknown } | null)?.buildIdentity;
}

async function readIdentity(source: BuildIdentitySource, unmounted: AbortSignal): Promise<string | null> {
  const attempt = new AbortController();
  const cancel = () => attempt.abort();
  unmounted.addEventListener('abort', cancel);
  // A hung request would otherwise block every later check, so give up even if the fetcher ignores the signal.
  const timer = setTimeout(cancel, READ_TIMEOUT_MS);
  const givenUp = new Promise<null>((resolve) => attempt.signal.addEventListener('abort', () => resolve(null)));
  try {
    const value = await Promise.race([load(source, attempt.signal), givenUp]);
    return typeof value === 'string' && value !== '' ? value : null;
  } catch {
    // Offline or unparsable: no information, which is not the same as a new build.
    return null;
  } finally {
    clearTimeout(timer);
    unmounted.removeEventListener('abort', cancel);
  }
}

/** Reads once now, then whenever the tab could have missed a deployment. Returns the cleanup. */
function watchIdentity(read: (signal: AbortSignal) => Promise<string | null>, onIdentity: (identity: string) => void): () => void {
  const unmounted = new AbortController();
  let reading = false;
  const check = async () => {
    // Returning to a tab fires focus and visibilitychange together; one request answers both.
    if (reading) return;
    reading = true;
    const identity = await read(unmounted.signal);
    reading = false;
    if (identity !== null && !unmounted.signal.aborted) onIdentity(identity);
  };
  const checkIfVisible = () => {
    if (document.visibilityState === 'visible') void check();
  };
  window.addEventListener('focus', check);
  window.addEventListener('online', check);
  document.addEventListener('visibilitychange', checkIfVisible);
  void check();
  return () => {
    unmounted.abort();
    window.removeEventListener('focus', check);
    window.removeEventListener('online', check);
    document.removeEventListener('visibilitychange', checkIfVisible);
  };
}

interface Seen { first: string; latest: string }

function statusOf(seen: Seen | null): BuildIdentityStatus {
  if (!seen) return 'unknown';
  return seen.first === seen.latest ? 'current' : 'stale';
}

/**
 * Remembers the first identity read and compares later reads with it.
 * `source` is read at each check, so an inline fetcher is fine; to watch a different server, remount.
 */
export function useBuildIdentity({ source }: { source: BuildIdentitySource }): UseBuildIdentityResult {
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const [seen, setSeen] = useState<Seen | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => watchIdentity(
    (signal) => readIdentity(sourceRef.current, signal),
    // Returning the previous object when nothing changed skips a re-render on every focus.
    (latest) => setSeen((previous) => (previous?.latest === latest ? previous : { first: previous?.first ?? latest, latest })),
  ), []);

  const serverIdentity = seen?.latest ?? null;
  const status = statusOf(seen);
  const dismiss = useCallback(() => setDismissed(serverIdentity), [serverIdentity]);
  return { status, serverIdentity, showNotice: status === 'stale' && serverIdentity !== dismissed, dismiss };
}
