import { useEffect, useRef } from 'react';
import type { PaneEnvironment, PaneState } from './chat-pane-state.hooks.js';
import { deliveredQueueEntries, readQueue, reconcileRestoredQueueIds, removeDeliveredQueueEntries, savedQueueId, writeQueue } from './queue-storage.js';

export function pendingNames(state: PaneState) {
  const pending = new Map<string, string[]>();
  for (const [controller, id] of state.queuedUploadOwnersRef.current) {
    const names = state.activeUploadsRef.current.get(controller)?.names ?? [];
    pending.set(id, [...(pending.get(id) ?? []), ...names]);
  }
  return pending;
}

type QueueScope = {
  id: string;
  storage: NonNullable<PaneEnvironment['options']['queueStorage']>;
  inputs: PaneState['storedQueuedInputs'] | null;
  hydratingFrom: PaneState['storedQueuedInputs'] | undefined;
};

function hydrateQueue(scope: QueueScope, { state, controllers }: PaneEnvironment): void {
  const restored = readQueue(scope.storage, scope.id);
  if (restored === null) return;
  const { storedQueuedInputs, hydratedQueueRef, queuedConversationIdRef, setQueuedInputs } = state;
  const local = scope.hydratingFrom === storedQueuedInputs ? [] : storedQueuedInputs;
  const { inputs: reconciled, delivered } = reconcileRestoredQueueIds(restored, controllers.conversation.messages, local);
  removeDeliveredQueueEntries(scope.storage, scope.id, delivered);
  scope.inputs = reconciled;
  scope.hydratingFrom = storedQueuedInputs;
  hydratedQueueRef.current = scope;
  queuedConversationIdRef.current = scope.id;
  setQueuedInputs(local.length ? [...reconciled, ...local] : reconciled);
}

function retireDelivered(scope: QueueScope, { state, controllers }: PaneEnvironment) {
  const delivered = deliveredQueueEntries(state.storedQueuedInputs, controllers.conversation.messages);
  if (!delivered.size) return false;
  removeDeliveredQueueEntries(scope.storage, scope.id, delivered);
  const unsent = (input: PaneState['storedQueuedInputs'][number]) => !input.restored || delivered.get(savedQueueId(input)) !== input.text;
  // The transcript can load after the queue. Retire the matched snapshot without
  // letting the next storage delta delete a concurrent edit to the same row.
  scope.inputs = scope.inputs?.filter(unsent) ?? null;
  state.setQueuedInputs(current => current.filter(unsent));
  return true;
}

/** Run after the old conversation's cancellation effect. Never write its rows to the new key. */
export function useQueuePersistence(environment: PaneEnvironment, _optional = {}) {
  const { options, state } = environment;
  const { conversationId, queueStorage } = options;
  const { storedQueuedInputs, hydratedQueueRef } = state;
  const scope = useRef<QueueScope | undefined>(undefined);
  useEffect(() => {
    if (!queueStorage || !conversationId) {
      scope.current = undefined;
      hydratedQueueRef.current = undefined;
      return;
    }
    if (scope.current?.id !== conversationId || scope.current.storage !== queueStorage) {
      hydratedQueueRef.current = undefined;
      scope.current = { id: conversationId, storage: queueStorage, inputs: null, hydratingFrom: storedQueuedInputs };
    }
    const current = scope.current;
    if (current.inputs === null) {
      hydrateQueue(current, environment);
      return;
    }
    if (retireDelivered(current, environment)) return;
    // Strict Mode can repeat the mount effect before the restored rows have committed.
    if (current.hydratingFrom === storedQueuedInputs || current.inputs === storedQueuedInputs) return;
    current.hydratingFrom = undefined;
    const previous = current.inputs;
    current.inputs = storedQueuedInputs;
    writeQueue(queueStorage, conversationId, previous, storedQueuedInputs, pendingNames(state));
  });
}
