import { createChannelAdapter } from './adapter.mjs';

export default {
  create({ scope }) {
    return {
      async bind({ readCredential, approveDelivery }, options) {
        const channel = createChannelAdapter({ ...options, credential: await readCredential({ scope }) });
        const adapter = {
          inspect: (_input, signal) => channel.inspect({ signal }),
          receive: (input, signal) => channel.receive({ ...input, signal }),
        };
        return {
          ...adapter,
          async deliver(delivery, signal) {
            const input = Object.freeze({ ...delivery, peer: Object.freeze({ ...delivery.peer }) });
            // Authorize the exact recipient and message before any provider write.
            const approved = await approveDelivery({ scope, input, signal });
            if (approved !== true || signal?.aborted) return { kind: 'permanent-failure' };
            return channel.deliver({ ...input, signal });
          },
        };
      },
    };
  },
};
