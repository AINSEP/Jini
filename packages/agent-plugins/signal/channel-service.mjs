import { createSignalConnector } from './connector.mjs';

export default {
  create({ scope }) {
    return {
      async bind({ readCredential, approveDelivery }, options) {
        const adapter = createSignalConnector({ ...options, credential: await readCredential({ scope }) });
        return {
          ...adapter,
          async deliver(delivery, signal) {
            const input = Object.freeze({ ...delivery, peer: Object.freeze({ ...delivery.peer }) });
            // Authorize the exact recipient and message before any provider write.
            const approved = await approveDelivery({ scope, input, signal });
            if (approved !== true || signal?.aborted) return { kind: 'permanent-failure' };
            return adapter.deliver(input, signal);
          },
        };
      },
    };
  },
};
