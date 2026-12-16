import type { DoorChannel, DoorReply, DoorRequest } from './contracts.js';

/** Transport-independent rendezvous. A window/navigation teardown owns close(). */
export function createDoorChannel(): DoorChannel {
  const queue: DoorRequest[] = [];
  const pending = new Map<string, { request: DoorRequest; resolve: (reply: DoorReply) => void }>();
  let next: ((value: DoorRequest | { kind: 'closed' }) => void) | undefined;
  let closed = false;
  return {
    async call(request, signal) {
      signal?.throwIfAborted();
      if (closed) throw new Error('Door channel closed');
      if (pending.has(request.id)) throw new Error('Duplicate call id');
      // Withdraw queued work on timeout so reconnecting cannot execute stale actions.
      // Already delivered calls still need their reply acknowledged by the binding.
      function withdraw() {
        const index = queue.indexOf(request);
        if (index < 0) return;
        queue.splice(index, 1);
        pending.delete(request.id);
        rejectCall(signal?.reason);
      }
      let rejectCall: (reason: unknown) => void;
      return new Promise<DoorReply>((resolve, reject) => {
        rejectCall = reject;
        signal?.addEventListener('abort', withdraw, { once: true });
        pending.set(request.id, { request, resolve });
        if (next) { next(request); next = undefined; }
        else queue.push(request);
      }).finally(() => signal?.removeEventListener('abort', withdraw));
    },
    async binding(message) {
      if (closed) return { kind: 'closed' };
      if (message.kind === 'next') {
        if (next) throw new Error('Renderer already waiting');
        return queue.shift() ?? new Promise<DoorRequest | { kind: 'closed' }>(resolve => { next = resolve; });
      }
      const call = pending.get(message.id);
      if (!call || queue.includes(call.request) ||
          (message.kind === 'result' && call.request.tool !== message.tool)) throw new Error('Unmatched door reply');
      pending.delete(message.id);
      call.resolve(message);
      return { kind: 'ack' };
    },
    close() {
      closed = true;
      next?.({ kind: 'closed' });
      next = undefined;
      for (const [id, call] of pending) call.resolve({ kind: 'error', id, message: 'Renderer disconnected' });
      pending.clear();
      queue.length = 0;
    },
  };
}
