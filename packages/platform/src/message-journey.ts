import type { PersonalToolContext } from '@jini-ai/core';
import { approve, fingerprint, initLedger, permitted, previous } from './message-delivery.js';
import { deliverRecipient, eligible, type MessageChannel } from './group-message.js';

export interface JourneyStep {
  at: number;
  text: string;
  subject?: string;
}

export interface MessageJourney {
  workspaceId: string;
  id: string;
  to: string;
  steps: readonly JourneyStep[];
}

/** A routine can advance one due step at a time. No approval is persisted with the plan. */
export function createMessageJourneys(host: MessageChannel) {
  const { db, channel } = host;
  initLedger(db);
  db.exec(`CREATE TABLE IF NOT EXISTS jini_journey (
    workspace TEXT, id TEXT, channel TEXT, destination TEXT, steps TEXT, position INTEGER DEFAULT 0,
    due INTEGER, PRIMARY KEY(workspace,id))`);

  function withdraw(workspaceId: string, to: string) {
    db.prepare('UPDATE jini_journey SET due=NULL WHERE workspace=? AND destination=? AND channel=?')
      .run(workspaceId, to.trim(), channel);
  }

  function schedule({ workspaceId, id, to, steps }: MessageJourney) {
    if (!steps.length || !to.trim() || !id.trim()) throw new Error('Incomplete journey');
    let last = -Infinity;
    for (const step of steps) {
      if (!Number.isSafeInteger(step.at) || step.at < last || !step.text.trim()) throw new Error('Invalid step');
      last = step.at;
    }
    db.prepare('INSERT INTO jini_journey(workspace,id,channel,destination,steps,due) VALUES(?,?,?,?,?,?)')
      .run(workspaceId, id, channel, to.trim(), JSON.stringify(steps), steps[0]!.at);
  }

  function due(workspaceId: string, now: number) {
    return db.prepare('SELECT id FROM jini_journey WHERE workspace=? AND channel=? AND due<=? ORDER BY due,id')
      .all(workspaceId, channel, now).map(row => String(row.id));
  }

  async function advance(workspaceId: string, now: number, context: PersonalToolContext, journeyId?: string) {
    const row = db.prepare(`SELECT * FROM jini_journey WHERE workspace=? AND channel=? AND due<=? AND (? IS NULL OR id=?)
      ORDER BY due,id LIMIT 1`).get(workspaceId, channel, now, journeyId ?? null, journeyId ?? null);
    if (!row) return 'idle';
    const { id, destination, position } = row;
    const steps: JourneyStep[] = JSON.parse(String(row.steps));
    const step = steps[Number(position)]!;
    const message = {
      workspaceId, channel, to: String(destination), text: step.text,
      idempotencyKey: fingerprint(['journey', id, position]),
    };
    const stopped = () => !db.prepare('SELECT 1 FROM jini_journey WHERE workspace=? AND id=? AND position=? AND due IS NOT NULL')
      .get(workspaceId, id!, position!);
    if (!await permitted(host, message)) {
      withdraw(workspaceId, message.to);
      return 'withdrawn';
    }
    async function runStep() {
      const prior = previous(db, message);
      if (prior) return prior;
      if (!await eligible(host, message) || stopped()) return { status: 'waiting' };
      const subject = step.subject ?? '';
      if (!await approve(host, context, message, { subject, step: position })) return { status: 'refused' };
      const sent = await deliverRecipient(host, message, subject, context.signal, stopped);
      if (sent.status === 'suppressed' && !await permitted(host, message)) withdraw(workspaceId, message.to);
      return sent;
    }
    const result = await runStep();
    if (result.status !== 'accepted') return result.status;
    db.prepare(`UPDATE jini_journey SET position=position+1,due=?
      WHERE workspace=? AND id=? AND position=? AND due IS NOT NULL`)
      .run(steps[Number(position) + 1]?.at ?? null, workspaceId, id!, position!);
    return 'accepted';
  }

  return { schedule, due, advance, withdraw };
}
