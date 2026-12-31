import type { PersonalToolContext } from '@jini-ai/core';
import { SegmentedMessage } from 'sms-segments-calculator';
import { createSmsDelivery, type SmsMessage, type SmsDeliveryDependencies } from './sms.js';
import { approve, dispatchOnce, initLedger, permitted, previous, type MessageHost } from './message-delivery.js';

export type SmsProvider = Pick<SmsDeliveryDependencies, 'send'>;

export function twilioSmsProvider(options: {
  messages: { create(input: { to: string; from: string; body: string; statusCallback: string }): Promise<{ sid: string }> };
  from: string; statusCallback: string;
}): SmsProvider {
  return {
    async send({ to, text }, signal) {
      signal.throwIfAborted();
      const { sid } = await options.messages.create({
        to, body: text, from: options.from, statusCallback: options.statusCallback,
      });
      return { status: 'accepted', providerMessageId: sid };
    },
  };
}

export interface SmsEngineHost extends MessageHost {
  provider: SmsProvider;
  segmentPriceMicros: number;
  /** Return the local minute and quiet interval for this destination, or null outside regulated regions. */
  quietHours(message: SmsMessage): { minute: number; start: number; end: number } | null;
  suppress(target: { workspaceId: string; to: string }): Promise<void>;
}

export function estimateSms(text: string, segmentPriceMicros: number) {
  const segments = new SegmentedMessage(text).segmentsCount;
  return { segments, costMicros: segments * segmentPriceMicros };
}

export function quiet(host: SmsEngineHost, message: SmsMessage) {
  const hours = host.quietHours(message);
  if (!hours) return false;
  const { minute, start, end } = hours;
  return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function createSmsEngine(host: SmsEngineHost) {
  initLedger(host.db);
  return {
    async send(input: SmsMessage, context: PersonalToolContext) {
      const message = { ...input, to: input.to.trim(), channel: 'sms' as const };
      if (!message.idempotencyKey.trim()) return { status: 'invalid' } as const;
      const prior = previous(host.db, message);
      if (prior) return prior;
      const deliver = createSmsDelivery({
        isSuppressed: async () => !await permitted(host, message) || quiet(host, message),
        send: async (target, signal) => {
          const estimate = estimateSms(target.text, host.segmentPriceMicros);
          if (!await approve(host, context, message, estimate)) return { status: 'failed', retryable: false };
          if (!await permitted(host, message) || quiet(host, message)) return { status: 'failed', retryable: false };
          signal.throwIfAborted();
          return dispatchOnce(host.db, message, () => host.provider.send(target, signal));
        },
      });
      return deliver(message, context.signal);
    },
    /** Only call from the host's authenticated inbound callback. */
    async inbound(workspaceId: string, from: string, body: string) {
      if (!/^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT|REVOKE|OPTOUT)$/iu.test(body.trim())) return false;
      await host.suppress({ workspaceId, to: from.trim() });
      return true;
    },
    /** Apply verified terminal provider receipts once. */
    receipt(workspaceId: string, sid: string, status: 'delivered' | 'undelivered' | 'failed') {
      return host.db.prepare(`UPDATE jini_message_delivery SET receipt=?
        WHERE workspace=? AND provider_id=? AND receipt IS NULL`).run(status, workspaceId, sid).changes;
    },
  };
}
