import type { PersonalToolContext } from '@jini-ai/core';
import type { PositionalMailer } from '@jini-ai/core/contracts/mail';
import { approve, dispatchOnce, fingerprint, initLedger, permitted, previous, type Delivery, type MessageHost } from './message-delivery.js';
import { quiet, type SmsEngineHost } from './sms-engine.js';
import type { SmsTransportResult } from './sms.js';

export type MessageChannel = (MessageHost & {
  channel: 'email'; mailer: Pick<PositionalMailer, 'send'>; from: string;
}) | (SmsEngineHost & { channel: 'sms' });

export interface GroupMessage {
  workspaceId: string;
  groupId: string;
  idempotencyKey: string;
  text: string;
  subject?: string;
}

export function eligible(host: MessageChannel, message: Delivery) {
  if (host.channel === 'sms' && (!/^\+[1-9]\d{1,14}$/u.test(message.to) || quiet(host, message))) return false;
  return permitted(host, message);
}

async function transport(host: MessageChannel, message: Delivery, subject: string, signal: AbortSignal): Promise<SmsTransportResult> {
  if (host.channel === 'sms') return host.provider.send(message, signal);
  const { to, text, workspaceId, idempotencyKey } = message;
  const result = await host.mailer.send({
    workspaceId, text, subject, to: { email: to }, from: { email: host.from },
  }, { workspaceId, idempotencyKey, purpose: 'bulk', sourceContext: { module: 'messaging' } });
  if (result.ok) return { status: 'accepted', providerMessageId: result.providerMessageId };
  return result.unknown ? { status: 'unknown' } : { status: 'failed', retryable: result.retryable };
}

export async function deliverRecipient(host: MessageChannel, message: Delivery, subject: string, signal: AbortSignal, stopped = () => false) {
  if (!await eligible(host, message) || stopped()) return { status: 'suppressed' as const };
  signal.throwIfAborted();
  return dispatchOnce(host.db, message, () => transport(host, message, subject, signal));
}

type GroupHost = MessageChannel & {
  resolveGroup(workspaceId: string, groupId: string): Promise<readonly string[]>;
};

function recipient(input: GroupMessage, channel: MessageChannel['channel'], to: string): Delivery {
  const { workspaceId, text } = input;
  return { workspaceId, text, channel, to, idempotencyKey: fingerprint(['group', input.idempotencyKey, to]) };
}

async function audience(host: GroupHost, input: GroupMessage, saved?: string[]) {
  const addresses = await host.resolveGroup(input.workspaceId, input.groupId);
  const current = new Set(addresses.map(value => value.trim()).filter(Boolean));
  const targets: string[] = [];
  for (const to of saved ?? current) {
    const message = recipient(input, host.channel, to);
    if (current.has(to) && !previous(host.db, message) && await eligible(host, message)) targets.push(to);
  }
  return targets;
}

function validateRequest({ text, idempotencyKey }: GroupMessage, batchSize: number) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new Error('Invalid batch size');
  if (!text.trim() || !idempotencyKey.trim()) throw new Error('Missing message or key');
}

export function createGroupSender(host: GroupHost) {
  const { db, channel } = host;
  initLedger(db);
  db.exec(`CREATE TABLE IF NOT EXISTS jini_group_message (
    workspace TEXT, token TEXT, contents TEXT, recipients TEXT, PRIMARY KEY(workspace,token))`);
  return async function send(request: GroupMessage, context: PersonalToolContext, batchSize = 50) {
    const input = { ...request };
    const { workspaceId, groupId, idempotencyKey, text, subject = '' } = input;
    validateRequest(input, batchSize);
    const contents = fingerprint([groupId, channel, subject, text]);
    const saved = db.prepare('SELECT * FROM jini_group_message WHERE workspace=? AND token=?').get(workspaceId, idempotencyKey);
    if (saved && saved.contents !== contents) throw new Error('Group key reused');
    const targets = await audience(host, input, saved ? JSON.parse(String(saved.recipients)) : undefined);
    const recipientCount = targets.length;
    const plan = { workspaceId, channel, to: groupId, text, idempotencyKey };
    if (!recipientCount || !await approve(host, context, plan, { recipientCount, groupId, subject, recipients: [...targets] })) {
      return { recipientCount, results: [] };
    }
    if (!saved) {
      db.prepare('INSERT INTO jini_group_message VALUES (?,?,?,?)').run(workspaceId, idempotencyKey, contents, JSON.stringify(targets));
    }
    const results = [];
    for (let offset = 0; offset < targets.length; offset += batchSize) {
      context.signal.throwIfAborted();
      const batch = targets.slice(offset, offset + batchSize);
      results.push(...await Promise.all(batch.map(to =>
        deliverRecipient(host, recipient(input, channel, to), subject, context.signal))));
    }
    return { recipientCount, results };
  };
}
