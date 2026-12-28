import { createChannel } from './channel.mjs';
import { readCredential as parseCredential } from './api.mjs';
import { webhook } from './webhook.mjs';

export default {
  create({ scope }) {
    return {
      async bind({ readCredential, approveDelivery }, options) {
        const config = parseCredential(await readCredential({ scope }));
        const channel = createChannel({ ...options, config });
        const adapter = {
          inspect: (_input, signal) => channel.inspect({ signal }),
          webhook: async request => webhook({ config, request }),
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
