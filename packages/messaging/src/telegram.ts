import type { Transport } from './port.js';

export function createTelegramTransport(): Transport {
  return {
    async send() {
      return { ok: false, error: { code: 'not_implemented', message: 'Telegram delivery is not implemented.' } };
    },
  };
}
