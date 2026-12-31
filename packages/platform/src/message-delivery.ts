import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { askPersonalToolApproval, type PersonalToolApprovalPort, type PersonalToolContext } from '@jini-ai/core';
import type { SmsMessage, SmsTransportResult } from './sms.js';

export interface MessageHost {
  /** Dedicated autocommit connection. A claim must survive a crash before provider acknowledgement. */
  db: DatabaseSync;
  approval: PersonalToolApprovalPort;
  consent(input: { workspaceId: string; channel: 'sms' | 'email'; to: string }): Promise<boolean>;
  isSuppressed(input: { workspaceId: string; channel: 'sms' | 'email'; to: string }): Promise<boolean>;
}

export type Delivery = SmsMessage & { channel: 'sms' | 'email' };

export function initLedger(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS jini_message_delivery (
    workspace TEXT, token TEXT, fingerprint TEXT NOT NULL, result TEXT, provider_id TEXT, receipt TEXT,
    PRIMARY KEY(workspace, token))`);
}

export function fingerprint(values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

export function previous(db: DatabaseSync, message: Delivery): SmsTransportResult | undefined {
  const row = db.prepare('SELECT fingerprint,result FROM jini_message_delivery WHERE workspace=? AND token=?')
    .get(message.workspaceId, message.idempotencyKey);
  if (!row) return;
  if (row.fingerprint !== fingerprint([message.channel, message.to, message.text])) throw new Error('Message key reused');
  return row.result ? JSON.parse(String(row.result)) : { status: 'unknown' };
}

export async function permitted(host: MessageHost, message: Delivery) {
  const { workspaceId, channel, to } = message;
  const target = { workspaceId, channel, to };
  return await host.consent(target) === true && await host.isSuppressed(target) === false;
}

export async function approve(host: MessageHost, context: PersonalToolContext, message: Delivery, extra: object) {
  const { conversationId, principalId, turnId, signal } = context;
  const answer = await askPersonalToolApproval({
    port: host.approval, context: { conversationId, principalId, turnId, signal },
    call: {
      serverName: 'messaging', toolName: message.channel === 'sms' ? 'send_sms' : 'send_email',
      callId: message.idempotencyKey, input: { ...message, ...extra },
    },
  });
  return answer.approved;
}

// An ambiguous handoff remains claimed until reconciled. A lease could send the same SMS twice.
export async function dispatchOnce(db: DatabaseSync, message: Delivery, send: () => Promise<SmsTransportResult>) {
  const { workspaceId, idempotencyKey, channel, to, text } = message;
  if (db.isTransaction) throw new Error('Delivery needs an autocommit connection');
  const claim = db.prepare('INSERT OR IGNORE INTO jini_message_delivery(workspace,token,fingerprint) VALUES (?,?,?)')
    .run(workspaceId, idempotencyKey, fingerprint([channel, to, text]));
  if (!claim.changes) return previous(db, message)!;
  const result = await send();
  db.prepare('UPDATE jini_message_delivery SET result=?,provider_id=? WHERE workspace=? AND token=?')
    .run(JSON.stringify(result), result.status === 'accepted' ? result.providerMessageId : null, workspaceId, idempotencyKey);
  return result;
}
