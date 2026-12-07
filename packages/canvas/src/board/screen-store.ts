import type { CanvasSnapshot } from '../contracts.js';
import type { BoardStorePort } from '../ports.js';

export interface BoardSnapshotSource {
  snapshot(): CanvasSnapshot;
  subscribe(listener: () => void): () => void;
}

/** The source belongs to one mounted board, never to the module or engine adapter. */
export function createScreenStore({ initial, store, onReadFailure }: {
  initial: CanvasSnapshot; store: BoardStorePort; onReadFailure: () => void;
}): BoardSnapshotSource {
  let latest = initial;
  return {
    snapshot: () => latest,
    subscribe(listener) {
      let active = true;
      const receive = (next: CanvasSnapshot): void => {
        if (!active || next.id !== initial.id || next.revision <= latest.revision) return;
        latest = next;
        listener();
      };
      const unsubscribe = store.subscribe({ boardId: initial.id, onSnapshot: receive });
      void store.read({ boardId: initial.id }).then(next => { if (next) receive(next); }, () => { if (active) onReadFailure(); });
      return () => { active = false; unsubscribe(); };
    },
  };
}
