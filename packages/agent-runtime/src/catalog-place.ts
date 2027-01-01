/** One cold catalog probe per host; queued callers keep cancellation responsive.
 * An agent holding its turn (see `agent-turns`) never waits for the place. */
import { timeStartupWork, type StartupTrace } from '@jini-ai/core/contracts/runtime/startup-timing';
import { activeAgentId, agentHoldsTurn, agentMayStart, nextAgentTurn, noteAgentStarted, whenAgentTurnsChange } from './agent-turns.js';
import type { ModelCacheEntry, ModelCatalogSnapshot } from '@jini-ai/core/contracts/agents';
import { ModelProbeError, ProbeTimeout } from './core/model-discovery-shared.js';

/** `counted` says whether this probe took the place, and so has to give it back. */
interface Waiter { agentId: string | undefined; enter: (counted: boolean) => void }
interface Place { busy: boolean; queue: Waiter[]; admit: () => void }

const places = new WeakMap<object, Place>();

function createPlace(): Place {
  const place: Place = { busy: false, queue: [], admit: () => {
    // A turn taken while its agent already waits lets it through, without touching the holder's place.
    for (const waiter of place.queue.filter(agentHoldsTurn)) {
      place.queue.splice(place.queue.indexOf(waiter), 1);
      waiter.enter(false);
    }
    const next = place.busy ? -1 : nextAgentTurn({ items: place.queue });
    if (next >= 0) {
      place.busy = true;
      place.queue.splice(next, 1)[0]!.enter(true);
    }
    if (place.queue.length) whenAgentTurnsChange(place.admit);
  } };
  return place;
}

function waitForPlace(
  { place, agentId }: { place: Place; agentId: string | undefined },
  { signal }: { signal?: AbortSignal | undefined } = {},
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const waiter: Waiter = { agentId, enter: counted => {
      signal?.removeEventListener('abort', abort);
      resolve(counted);
    } };
    function abort(): void {
      const index = place.queue.indexOf(waiter);
      if (index >= 0) place.queue.splice(index, 1);
      reject(new ProbeTimeout('Probe cancelled'));
    }
    place.queue.push(waiter);
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    place.admit();
  });
}

export async function withCatalogPlace<T>(
  { key, work }: { key: object; work: () => Promise<T> },
  { signal, trace }: { signal?: AbortSignal | undefined; trace?: StartupTrace | undefined } = {},
): Promise<T> {
  const place = places.get(key) ?? createPlace();
  places.set(key, place);
  const agentId = activeAgentId();
  let counted = false;
  if (!agentHoldsTurn({ agentId })) {
    // A free place is taken at once: an await here would delay the probe's own setup.
    if (!place.busy && agentMayStart({ agentId })) place.busy = counted = true;
    else counted = await timeStartupWork({ name: 'model.queue', trace, work: () => waitForPlace({ place, agentId }, { signal }) });
  }
  try {
    if (signal?.aborted) throw new ProbeTimeout('Probe cancelled');
    noteAgentStarted({ agentId });
    return await timeStartupWork({ name: 'model.probe', trace, work });
  } finally {
    if (counted) {
      place.busy = false;
      place.admit();
    }
  }
}

type Diagnostic = ModelCatalogSnapshot['diagnostics'][number];
const DIAGNOSTIC_MESSAGES: Record<Diagnostic['code'], string> = {
  timeout: 'Model discovery timed out or was cancelled.',
  'auth-missing': 'CLI credentials are unavailable.',
  'unsupported-version': 'Native metadata discovery is unavailable for this version.',
  'malformed-response': 'Native metadata contained no usable catalog.',
  offline: 'Model discovery could not reach its source.',
};
function probeErrorCode(error: unknown) {
  return error instanceof ModelProbeError ? error.code : 'offline';
}
export function diagnostic(error: unknown): Diagnostic {
  // Never stringify vendor errors: stderr/HTTP bodies may include credentials or OAuth URLs.
  const code = error instanceof ProbeTimeout ? 'timeout' : probeErrorCode(error);
  return { code, message: DIAGNOSTIC_MESSAGES[code] };
}

function isUnexpired(snapshot: ModelCatalogSnapshot, now: number): boolean {
  return Date.parse(snapshot.expiresAt) > now;
}
/** What a stale-while-revalidate caller may see: a recorded failure, else the last good catalog aged to `stale` once expired. */
export function lastGoodSnapshot(cached: ModelCacheEntry, now: number): ModelCatalogSnapshot | undefined {
  if (cached.failed) return cached.failed;
  if (!cached.good) return undefined;
  return { ...cached.good, freshness: isUnexpired(cached.good, now) ? cached.good.freshness : 'stale' };
}
/** A cached catalog that needs no refresh: the cooling-down failure, else an unexpired good catalog. */
function settledAnswer(cached: ModelCacheEntry, now: number, { staleWhileRevalidate }: { staleWhileRevalidate: boolean }): ModelCatalogSnapshot | undefined {
  if (cached.retryAt && cached.retryAt > now && cached.failed) return cached.failed;
  if (staleWhileRevalidate || cached.failed || !cached.good) return undefined;
  return isUnexpired(cached.good, now) ? cached.good : undefined;
}
/** Answer from the scope's cache entry, or undefined when a refresh must start. */
export function cachedAnswer(
  { cached, now }: { cached: ModelCacheEntry; now: number },
  { force, staleWhileRevalidate }: { force: boolean; staleWhileRevalidate: boolean },
): ModelCatalogSnapshot | Promise<ModelCatalogSnapshot> | undefined {
  if (cached.pending) return (staleWhileRevalidate && lastGoodSnapshot(cached, now)) || cached.pending;
  return force ? undefined : settledAnswer(cached, now, { staleWhileRevalidate });
}
