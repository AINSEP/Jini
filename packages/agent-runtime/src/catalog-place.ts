/** One cold catalog probe per host. Queued callers keep cancellation responsive, and an agent holding
 * its turn (see `agent-turns`) never waits for the place. */
import { timeStartupWork, type StartupTrace } from '@jini-ai/core/contracts/runtime/startup-timing';
import { activeAgentId, agentHoldsTurn, agentMayStart, nextAgentTurn, noteAgentStarted, whenAgentTurnsChange } from './agent-turns.js';
import { ProbeTimeout } from './core/model-discovery-shared.js';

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
