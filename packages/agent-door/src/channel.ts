import type { DoorChannel, DoorReply, DoorRequest } from './contracts.js';

/** Transport-independent rendezvous. A window/navigation teardown owns close(). */
export function createDoorChannel(): DoorChannel {
  const queue: DoorRequest[] = [];
  const pending = new Map<string, { request: DoorRequest; resolve: (reply: DoorReply) => void }>();
  let next: ((value: DoorRequest | { kind: 'closed' }) => void) | undefined;
  let closed = false;
  return {
    async call(request) {
      if (closed) throw new Error('Door channel closed');
      if (pending.has(request.id)) throw new Error('Duplicate call id');
      return new Promise<DoorReply>(resolve => {
        pending.set(request.id, { request, resolve });
        if (next) { next(request); next = undefined; }
        else queue.push(request);
      });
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
