import { useEffect, useRef } from 'react';
import type { PaneEnvironment, PaneState } from './chat-pane-state.hooks.js';
import { readQueue, writeQueue } from './queue-storage.js';

function pendingNames(state: PaneState) {
  const pending = new Map<string, string[]>();
  for (const [controller, id] of state.queuedUploadOwnersRef.current) {
    const names = state.activeUploadsRef.current.get(controller) ?? [];
    pending.set(id, [...(pending.get(id) ?? []), ...names]);
  }
  return pending;
}

/** Run after the old conversation's cancellation effect. Never write its rows to the new key. */
export function useQueuePersistence({ options, state }: PaneEnvironment, _optional = {}) {
  const { conversationId, queueStorage } = options;
  const { storedQueuedInputs, queuedConversationIdRef, setQueuedInputs } = state;
  const scope = useRef<{ id: string; storage: NonNullable<typeof queueStorage>; inputs: typeof storedQueuedInputs; hydratingFrom: typeof storedQueuedInputs | undefined } | undefined>(undefined);
  useEffect(() => {
    if (!queueStorage || !conversationId) {
      scope.current = undefined;
      return;
    }
    if (scope.current?.id !== conversationId || scope.current.storage !== queueStorage) {
      const restored = readQueue(queueStorage, conversationId);
      scope.current = { id: conversationId, storage: queueStorage, inputs: restored, hydratingFrom: storedQueuedInputs };
      queuedConversationIdRef.current = conversationId;
      setQueuedInputs(restored);
      return;
    }
    // Strict Mode can repeat the mount effect before the restored rows have committed.
    if (scope.current.hydratingFrom === storedQueuedInputs) return;
    scope.current.hydratingFrom = undefined;
    if (scope.current.inputs === storedQueuedInputs) return;
    const previous = scope.current.inputs;
    scope.current.inputs = storedQueuedInputs;
    writeQueue(queueStorage, conversationId, previous, storedQueuedInputs, pendingNames(state));
  }, [conversationId, queueStorage, storedQueuedInputs]);
}
