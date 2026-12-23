import type { NotesOperations } from '../wire.js';
import type { LeftDraft } from './useNoteSaving.js';

export type UnsavedNote = LeftDraft & { key: number; problem: unknown };

/** The saves of closed editors. Kept per bridge because the page can be gone before a save fails. */
type LeftSaves = { pending: Set<Promise<void>>; failed: readonly UnsavedNote[]; listeners: Set<() => void>; sequence: number };

const stores = new WeakMap<NotesOperations, LeftSaves>();
const none: readonly UnsavedNote[] = [];

function storeOf(bridge: NotesOperations): LeftSaves {
  const store: LeftSaves = stores.get(bridge) ?? { pending: new Set(), failed: none, listeners: new Set(), sequence: 0 };
  stores.set(bridge, store);
  return store;
}

function publish(store: LeftSaves, failed: readonly UnsavedNote[]) {
  store.failed = failed;
  for (const listener of store.listeners) listener();
}

/** Keeps the draft when the save fails. This is the only copy of that text. */
export function trackLeftSave(bridge: NotesOperations, saving: Promise<void>, left: LeftDraft) {
  const store = storeOf(bridge);
  store.pending.add(saving);
  saving.then(
    () => { store.pending.delete(saving); },
    (problem: unknown) => {
      store.pending.delete(saving);
      publish(store, [...store.failed, { ...left, key: ++store.sequence, problem }]);
    },
  );
}

/** Lets a note that is reopened at once be read after the edits just left in it. */
export async function leftSavesSettled(bridge: NotesOperations) {
  await Promise.allSettled(stores.get(bridge)?.pending ?? []);
}

export function failedDrafts(bridge: NotesOperations | undefined) {
  return (bridge && stores.get(bridge)?.failed) ?? none;
}

export function subscribeFailedDrafts(bridge: NotesOperations | undefined, listener: () => void) {
  if (!bridge) return () => {};
  const { listeners } = storeOf(bridge);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function dropFailedDraft(bridge: NotesOperations | undefined, key: number) {
  const store = bridge && stores.get(bridge);
  if (store) publish(store, store.failed.filter((note) => note.key !== key));
}
