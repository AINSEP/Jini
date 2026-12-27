/**
 * @module @jini-ai/mcp/server/federation-refresh
 * A stdio child cannot subscribe to the daemon's in-process reloads, so it asks which federated
 * tools its run may call and reports each change. The answer only drives `tools/list`; describing
 * and calling a tool stay behind the daemon's own checks.
 */
import { isNonArrayRecord } from '@jini-ai/core/records';

/** Matches `@jini-ai/daemon/http`'s `RUN_FEDERATED_TOOLS_PATH`; the child does not import the daemon. */
const RUN_FEDERATED_TOOLS_PATH = '/api/run-tools/federated';
const POLL_MS = 3000;
const REQUEST_TIMEOUT_MS = 10_000;
/** The credential or the route is gone for good, so asking again cannot help. */
const FINAL_STATUSES: ReadonlySet<number> = new Set([401, 403, 404]);

export type FederatedIdsSource = (refresh: (toolIds: readonly string[]) => Promise<void>, signal: AbortSignal) => void;

interface PollRequired {
  readonly resolveBaseUrl: () => Promise<string>;
  readonly headers: Readonly<Record<string, string>>;
  readonly fetchImpl: typeof fetch;
}

/** The first answer is the baseline the client already starts with; only later changes are reported.
 * @complexity O(n log n) per poll in the run's federated ids; one bounded request per interval. */
export function pollRunFederatedIds(required: PollRequired, { intervalMs = POLL_MS }: { intervalMs?: number } = {}): FederatedIdsSource {
  return (refresh, signal) => {
    let known: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async (): Promise<void> => {
      try {
        const answer = await readIds(required, signal);
        if (answer === 'final' || signal.aborted) return;
        if (answer !== undefined) {
          const next = JSON.stringify([...answer].sort());
          if (known !== undefined && next !== known) await refresh(answer);
          // Recorded only after a successful refresh, so a failed one is tried again.
          known = next;
        }
      } catch {
        // A dropped request or notification must not end the run's updates; the next tick retries.
      }
      if (signal.aborted) return;
      timer = setTimeout(() => { void tick(); }, intervalMs);
      timer.unref?.();
    };
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    void tick();
  };
}

async function readIds({ resolveBaseUrl, headers, fetchImpl }: PollRequired, signal: AbortSignal): Promise<readonly string[] | 'final' | undefined> {
  const response = await fetchImpl(`${(await resolveBaseUrl()).replace(/\/$/, '')}${RUN_FEDERATED_TOOLS_PATH}`, {
    headers: { ...headers }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  if (!response.ok) return FINAL_STATUSES.has(response.status) ? 'final' : undefined;
  const body = { value: await response.json() as unknown };
  const toolIds = isNonArrayRecord(body) ? body.value.toolIds : undefined;
  return Array.isArray(toolIds) && toolIds.every((id): id is string => typeof id === 'string') ? toolIds : undefined;
}
