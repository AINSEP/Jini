import { createConsoleLogger } from '@jini-ai/core/primitives';
export interface SmsMessage {
  workspaceId: string;
  to: string;
  text: string;
  idempotencyKey: string;
}

export type SmsTransportResult =
  | { status: 'accepted'; providerMessageId: string }
  | { status: 'failed'; retryable: boolean }
  | { status: 'unknown' };

export type SmsDeliveryResult = SmsTransportResult | { status: 'invalid' | 'suppressed' };

export interface SmsDeliveryDependencies {
  isSuppressed(input: { workspaceId: string; to: string }): Promise<boolean>;
  /** The plugin owns provider credentials and maps ambiguous acceptance to unknown. */
  send(input: SmsMessage, signal: AbortSignal): Promise<SmsTransportResult>;
}

const logger = createConsoleLogger({ prefix: '[jini:sms]' });
const internationalNumber = /^\+[1-9][0-9]{1,14}$/u;

/** Apply host suppression before calling the provider plugin. */
export function createSmsDelivery(deps: SmsDeliveryDependencies) {
  return async function deliver(message: SmsMessage, signal: AbortSignal): Promise<SmsDeliveryResult> {
    signal.throwIfAborted();
    const to = message.to.trim();
    // The same canonical recipient must reach both the suppression store and the provider.
    if (!internationalNumber.test(to) || !message.text.trim()) return { status: 'invalid' };
    const suppressed = await deps.isSuppressed({ workspaceId: message.workspaceId, to });
    signal.throwIfAborted();
    // Suppressed messages must never cross the transport boundary.
    if (suppressed) return { status: 'suppressed' };

    try {
      return await deps.send({ ...message, to }, signal);
    } catch (error) {
      // The provider might have accepted the message before the connection failed.
      logger.warn({ message: 'An SMS transport failed with an unknown outcome.' }, { error });
      return { status: 'unknown' };
    }
  };
}
