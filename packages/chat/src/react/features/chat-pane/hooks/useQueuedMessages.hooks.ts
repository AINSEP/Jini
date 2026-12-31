import { recordFailureCopy, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AcceptedChatInput } from '../../../../core/accepted-input.js';

export interface QueuedActionInput extends AcceptedChatInput { liveMessageId?: string }
export interface UseQueuedMessagesOptions {
  inputs: readonly QueuedActionInput[];
  readonly reporter?: Pick<ErrorReporter, "record"> | undefined;
  conversationId: string | null | undefined;
  storageOwner?: object | undefined;
  ready: () => boolean;
  stopCurrentReply: () => Promise<void>;
  sendInput: (required: { input: AcceptedChatInput }, options?: {}) => Promise<void>;
  removeInput: (input: { id: string }) => void;
}
interface Reservation {
  id: string | null;
  conversationId: string | null | undefined;
  storageOwner: UseQueuedMessagesOptions['storageOwner'];
  canceled: boolean;
  failed: boolean;
}
interface QueueActionState { busyId: string | null; error: Error | null; pendingBatchIds?: ReadonlySet<string> }
const EMPTY_ACTION: QueueActionState = { busyId: null, error: null };

type QueueActionOwner = {
  current: UseQueuedMessagesOptions;
  reservation: Reservation | null;
  mounted: boolean;
  removed: Set<string>;
};

function sameQueueScope(
  options: UseQueuedMessagesOptions,
  token: Pick<UseQueuedMessagesOptions, 'conversationId' | 'storageOwner'>,
): boolean {
  return options.conversationId === token.conversationId && options.storageOwner === token.storageOwner;
}

/** Whether a row this flush was offered has since been removed, or (for an older callback) sent or changed. */
function offeredRowsGone({ owner, offered, ids }: {
  owner: QueueActionOwner; offered: UseQueuedMessagesOptions; ids: ReadonlySet<string> | undefined;
}): boolean {
  if (offered.inputs.some(input => owner.removed.has(input.id))) return true;
  return owner.current !== offered && !stillQueued({ offered: offered.inputs, current: owner.current.inputs, ids });
}

/** Whether every row an older callback would send is still queued, as the very entry it was offered. */
function stillQueued({ offered, current, ids }: {
  offered: readonly QueuedActionInput[];
  current: readonly QueuedActionInput[];
  ids: ReadonlySet<string> | undefined;
}): boolean {
  const wanted = ids ?? new Set(offered.map(input => input.id));
  return [...wanted].every(id => current.some(input => input.id === id && offered.includes(input)));
}

function selectedInput({ owner, token }: { owner: QueueActionOwner; token: Reservation }, _options = {}) {
  if (!owner.mounted || owner.reservation !== token || token.canceled) return undefined;
  if (token.id === null || owner.removed.has(token.id)) return undefined;
  if (!sameQueueScope(owner.current, token)) return undefined;
  return owner.current.inputs.find(input => input.id === token.id && input.liveMessageId === undefined);
}

function queuedActionError(error: unknown, reporter: UseQueuedMessagesOptions['reporter']): Error {
  return new Error(recordFailureCopy({
    error, step: "Send queued message", operation: "chat.queue",
    message: "Could not send the queued message. Try sending it again.",
  }, { reporter }));
}

function releaseSentReservation({ owner, token, setAction }: {
  owner: QueueActionOwner; token: Reservation; setAction: (state: QueueActionState) => void;
}, _options = {}): void {
  if (owner.reservation !== token || token.failed) return;
  owner.reservation = null;
  if (owner.mounted) setAction(EMPTY_ACTION);
}

async function sendReservedInput({ owner, token, setAction }: {
  owner: QueueActionOwner; token: Reservation; setAction: (state: QueueActionState) => void;
}, _options = {}): Promise<void> {
  try {
    await owner.current.stopCurrentReply();
    const input = selectedInput({ owner, token });
    if (input === undefined || !owner.current.ready()) return;
    await owner.current.sendInput({ input });
    if (selectedInput({ owner, token }) === input) {
      // Acceptance can resolve before React commits the removal. Retire the ID before
      // releasing the reservation so a second invocation cannot send that same snapshot.
      owner.removed.add(input.id);
      owner.current.removeInput({ id: input.id });
    }
  } catch (error) {
    if (selectedInput({ owner, token }) === undefined) return;
    // A failed explicit action remains reserved. Natural completion must not silently retry it.
    token.failed = true;
    setAction({ busyId: null, error: queuedActionError(error, owner.current.reporter) });
  } finally {
    releaseSentReservation({ owner, token, setAction });
  }
}

function useQueueReservationLifetime({ owner, conversationId, storageOwner, setAction }: {
  owner: QueueActionOwner; conversationId: string | null | undefined;
  storageOwner?: UseQueuedMessagesOptions['storageOwner'];
  setAction: (state: QueueActionState) => void;
}, _options = {}) {
  useEffect(() => {
    owner.mounted = true;
    return () => { owner.mounted = false; owner.reservation = null; };
  }, [owner]);
  useEffect(() => {
    if (owner.reservation && sameQueueScope(owner.current, owner.reservation)) return;
    owner.removed.clear();
    owner.reservation = null;
    setAction(EMPTY_ACTION);
  }, [conversationId, storageOwner, owner, setAction]);
  useEffect(() => {
    const retained = new Set(owner.current.inputs.map(input => input.id));
    for (const id of owner.removed) if (!retained.has(id)) owner.removed.delete(id);
  });
}

function blocksFlush(token: Reservation | null, recover: boolean): boolean {
  return token !== null && !(recover && token.id === null && token.failed);
}

/** Ref reservations close the same-tick gap between a click and React's next commit. */
export function useQueuedMessages(options: UseQueuedMessagesOptions, {
  useQueueReservationLifetimeHook = useQueueReservationLifetime,
}: { useQueueReservationLifetimeHook?: typeof useQueueReservationLifetime } = {}) {
  const [action, setAction] = useState(EMPTY_ACTION);
  const ref = useRef<QueueActionOwner>({ current: options, reservation: null, mounted: true, removed: new Set() });
  const owner = ref.current;
  owner.current = options;
  useQueueReservationLifetimeHook({ owner, conversationId: options.conversationId, storageOwner: options.storageOwner, setAction });
  const sendNow = useCallback(({ id }: { id: string }, _options = {}): Promise<void> => {
    if (!owner.mounted || !owner.current.ready() || (owner.reservation && !owner.reservation.failed)) return Promise.resolve();
    const input = owner.current.inputs.find(item => item.id === id && item.liveMessageId === undefined);
    if (!input || owner.removed.has(id)) return Promise.resolve();
    const token: Reservation = { id, conversationId: owner.current.conversationId, storageOwner: owner.current.storageOwner, canceled: false, failed: false };
    owner.reservation = token;
    setAction({ busyId: id, error: null });
    return sendReservedInput({ owner, token, setAction });
  }, [owner]);
  const remove = useCallback(({ id }: { id: string }, _options = {}) => {
    if (!owner.current.inputs.some(input => input.id === id && input.liveMessageId === undefined)) return;
    owner.removed.add(id);
    const token = owner.reservation;
    if (token?.id === id) {
      token.canceled = true;
      if (token.failed) { owner.reservation = null; setAction(EMPTY_ACTION); }
    }
    owner.current.removeInput({ id });
  }, [owner]);
  const reset = useCallback(() => {
    for (const input of owner.current.inputs) owner.removed.add(input.id);
    owner.reservation = null;
    setAction(EMPTY_ACTION);
  }, [owner]);
  const beginFlush = useCallback(({ recover = false, ids }: { recover?: boolean; ids?: ReadonlySet<string> } = {}) => {
    // A saved Continue or Retry callback belongs to the render that offered it.
    // Later renders of the same conversation and storage owner keep it valid; rows it offered that
    // have since been removed, sent or changed still refuse it.
    if (!owner.mounted || !sameQueueScope(owner.current, options) || blocksFlush(owner.reservation, recover)) return null;
    if (offeredRowsGone({ owner, offered: options, ids })) return null;
    const token: Reservation = { id: null, conversationId: owner.current.conversationId, storageOwner: owner.current.storageOwner, canceled: false, failed: false };
    owner.reservation = token;
    if (ids?.size) setAction({ ...EMPTY_ACTION, pendingBatchIds: ids });
    return (failure?: { error: unknown; pause?: boolean }) => {
      if (owner.reservation !== token) return;
      token.failed = failure?.pause === true;
      if (!token.failed) owner.reservation = null;
      if (owner.mounted) setAction(failure
        ? { busyId: null, error: queuedActionError(failure.error, owner.current.reporter) }
        : { ...EMPTY_ACTION });
    };
  }, [owner, options]);
  return { ...action, sendNow, remove, reset, beginFlush,
    isReserved: () => blocksFlush(owner.reservation, true),
    isBatchPaused: () => owner.reservation?.id === null && owner.reservation.failed };
}
