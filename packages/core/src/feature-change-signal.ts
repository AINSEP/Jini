import type { EventBusPort } from './contracts/events.js';
import type { IdGenerator } from './primitives/ids.js';
import { nowIso, type Clock } from './primitives/time.js';

type Options = Record<string, never>;

/** Bind one signal per authenticated workspace and feature. Bridge only the empty
 * invalidation to the renderer. It must re-read through its authorized data port.
 * @complexity O(1) beyond the event bus. */
export function createFeatureChangeSignal({ workspaceId, feature, bus, ids, clock }: {
  workspaceId: string; feature: string; bus: Pick<EventBusPort, 'publish' | 'subscribe'>;
  ids: IdGenerator; clock: Clock;
}, _optional: Options = {}) {
  const eventName = `feature.${feature}.changed`;
  return {
    publish(_required: Options = {}, _optional: Options = {}) {
      return bus.publish({ id: ids.newId(), name: eventName, workspaceId, occurredAt: nowIso({ clock }), payload: {} });
    },
    subscribe({ changed }: { changed: () => void | Promise<void> }, _optional: Options = {}) {
      return bus.subscribe({ eventName, handler: async event => {
        if (event.name === eventName && event.workspaceId === workspaceId) await changed();
      } });
    },
  };
}
