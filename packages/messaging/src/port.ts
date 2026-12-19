import type { Result } from '@jini-ai/core/primitives';

export interface SendOptions {
  /** Request quiet delivery when supported by the transport. */
  readonly silent?: boolean;
}

export type SendResult = Result<
  { readonly messageId: string },
  { readonly code: 'not_configured' | 'not_implemented' | 'transport_error'; readonly message: string }
>;

export interface MessagingPort {
  /** Send text to a host-selected recipient using the bound transport. */
  send(text: string, recipient: string, options?: SendOptions): Promise<SendResult>;
}

export interface Transport {
  send(message: {
    readonly text: string;
    readonly recipient: string;
    readonly options?: SendOptions;
  }): Promise<SendResult>;
}

export function createMessagingPort(transport: Transport): MessagingPort {
  return {
    async send(text, recipient, options) {
      try {
        return await transport.send({
          text,
          recipient,
          // Preserve omission so adapters can distinguish a missing options object from an empty one.
          ...(options === undefined ? {} : { options }),
        });
      } catch {
        // Provider exceptions may contain credentials, recipients or message text.
        return { ok: false, error: { code: 'transport_error', message: 'The messaging transport failed.' } };
      }
    },
  };
}
