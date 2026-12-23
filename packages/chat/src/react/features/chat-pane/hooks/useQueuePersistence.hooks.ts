import { useEffect, useRef } from 'react';
import type { PaneEnvironment, PaneState } from './chat-pane-state.hooks.js';
import { readQueue, reconcileRestoredQueueIds, writeQueue } from './queue-storage.js';

function pendingNames(state: PaneState) {
  const pending = new Map<string, string[]>();
  for (const [controller, id] of state.queuedUploadOwnersRef.current) {
    const names = state.activeUploadsRef.current.get(controller) ?? [];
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

/** Run after the old conversation's cancellation effect. Never write its rows to the new key. */
export function useQueuePersistence({ options, state, controllers }: PaneEnvironment, _optional = {}) {
  const { conversationId, queueStorage } = options;
  const { storedQueuedInputs, queuedConversationIdRef, hydratedQueueRef, setQueuedInputs } = state;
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
      const restored = readQueue(queueStorage, conversationId);
      if (restored === null) return;
      const local = current.hydratingFrom === storedQueuedInputs ? [] : storedQueuedInputs;
      const reconciled = reconcileRestoredQueueIds(restored, controllers.conversation.messages, local);
      current.inputs = reconciled;
      hydratedQueueRef.current = current;
      current.hydratingFrom = storedQueuedInputs;
      queuedConversationIdRef.current = conversationId;
      setQueuedInputs(local.length ? [...reconciled, ...local] : reconciled);
      return;
    }
    // Strict Mode can repeat the mount effect before the restored rows have committed.
    if (current.hydratingFrom === storedQueuedInputs || current.inputs === storedQueuedInputs) return;
    current.hydratingFrom = undefined;
    const previous = current.inputs;
    current.inputs = storedQueuedInputs;
    writeQueue(queueStorage, conversationId, previous, storedQueuedInputs, pendingNames(state));
  });
}
