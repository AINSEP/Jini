import { createControllerStore as createSharedControllerStore } from '@jini-ai/core/admin-runtime';

/** Effect owners dispose the controller. Settlements never update a retired scope. */
export function createControllerStore<S extends object>({ initial }: { initial: S }, _optional: Record<string, never> = {}) {
  // Core freezes its input; this adapter owns a copy so callers retain their initial object's ownership.
  const store = createSharedControllerStore<Readonly<S>>({ initial: { ...initial } });
  return {
    getSnapshot: store.getSnapshot,
    active: (_required: Record<string, never> = {}, _optional: Record<string, never> = {}) => !store.signal.aborted,
    set: store.set,
    subscribe: store.subscribe,
    dispose: store.dispose,
    call: { signal: store.signal },
  };
}
