/**
 * @module @jini-ai/mcp/server/federation-refresh
 * A stdio child cannot subscribe to the daemon's in-process reloads, so it asks which federated
 * tools its run may call and reports each change. The answer only drives `tools/list`; describing
 * and calling a tool stay behind the daemon's own checks.
 */
import { bestEffort } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { isNonArrayRecord } from '@jini-ai/core/records';
import { readJsonWithLimit } from './daemon-client.js';

/** Matches `@jini-ai/daemon/http`'s `RUN_FEDERATED_TOOLS_PATH`; the child does not import the daemon. */
const RUN_FEDERATED_TOOLS_PATH = '/api/run-tools/federated';
const POLL_MS = 3000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_LIST_BYTES = 1024 * 1024;
const logger = createConsoleLogger({ prefix: '[federation]' });
/** The credential or the route is gone for good, so asking again cannot help. */
const FINAL_STATUSES: ReadonlySet<number> = new Set([401, 403, 404]);

/** Returning false asks the poller to retry a snapshot whose descriptors were unavailable. */
export type FederatedIdsSource = (refresh: (toolIds: readonly string[]) => Promise<boolean | void>, signal: AbortSignal) => void;

interface PollRequired {
  readonly resolveBaseUrl: () => Promise<string>;
  readonly headers: Readonly<Record<string, string>>;
  readonly fetchImpl: typeof fetch;
}

/** Reconcile the first answer too, since the run can gain or lose tools before polling starts.
 * @complexity O(n log n) per poll in the run's federated ids; one bounded request per interval. */
export function pollRunFederatedIds(required: PollRequired, { intervalMs = POLL_MS }: { intervalMs?: number } = {}): FederatedIdsSource {
  return (refresh, signal) => {
    if (signal.aborted) return;
    let known: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => clearTimeout(timer);
    const schedule = () => {
      timer = setTimeout(() => { void tick(); }, intervalMs);
      timer.unref?.();
    };
    const tick = async (): Promise<void> => {
      let final = false;
      try {
        const answer = await readIds(required, signal);
        if (signal.aborted) return;
        final = answer === 'final';
        // An expired credential or missing route can no longer vouch for published descriptors.
        if (answer === 'final') { await refresh([]); return; }
        if (answer === undefined) return;
        const next = JSON.stringify([...answer].sort());
        // Only record applied snapshots so a descriptor or notification failure retries.
        if (next !== known && await refresh(answer) !== false) known = next;
      } catch (error) {
        // A dropped request or notification must not end the run's updates; the next tick retries.
        if (!signal.aborted) logger.warn({ message: 'Federated tool refresh failed; retrying if active.' }, { error });
      } finally {
        if (final || signal.aborted) signal.removeEventListener('abort', stop);
        else schedule();
      }
    };
    signal.addEventListener('abort', stop, { once: true });
    void tick();
  };
}

async function readIds({ resolveBaseUrl, headers, fetchImpl }: PollRequired, signal: AbortSignal): Promise<readonly string[] | 'final' | undefined> {
  const baseUrl = await resolveBaseUrl();
  signal.throwIfAborted();
  const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}${RUN_FEDERATED_TOOLS_PATH}`, {
    headers: { ...headers }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  try {
    if (!response.ok) return FINAL_STATUSES.has(response.status) ? 'final' : undefined;
    const body = { value: await readJsonWithLimit({ resp: response, maxBytes: MAX_LIST_BYTES }) };
    const toolIds = isNonArrayRecord(body) ? body.value.toolIds : undefined;
    return Array.isArray(toolIds) && toolIds.every((id): id is string => typeof id === 'string') ? toolIds : undefined;
  } finally {
    // Error statuses and oversized lists can leave unread bytes on the connection.
    void bestEffort({ work: () => response.body?.cancel(), step: 'Close the federated tool list response', logger });
  }
}
