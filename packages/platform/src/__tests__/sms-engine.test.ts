import { DatabaseSync } from 'node:sqlite';
import { it, expect, vi } from 'vitest';
import { createSmsEngine, estimateSms, twilioSmsProvider, type SmsEngineHost } from '../sms-engine.js';

const context = { conversationId: 'c', principalId: 'p', turnId: 't', signal: AbortSignal.timeout(5000) };
const message = { workspaceId: 'w', to: '+12025550101', text: 'Hello', idempotencyKey: 'k' };

it('checks local hours, approval and withdrawal, then claims once across workers', async () => {
  const create = vi.fn(async () => ({ sid: 's' }));
  const approve = vi.fn(async () => ({ approved: true as const }));
  let minute = 30;
  let suppressed = false;
  const host: SmsEngineHost = {
    db: new DatabaseSync(':memory:'), approval: { approve }, segmentPriceMicros: 2,
    consent: async () => true, isSuppressed: async () => suppressed,
    suppress: async () => { suppressed = true; },
    quietHours: () => ({ minute, start: 1200, end: 480 }),
    provider: twilioSmsProvider({ messages: { create }, from: 'sender', statusCallback: 'https://example.org/status' }),
  };
  const engine = createSmsEngine(host);
  expect(estimateSms('a'.repeat(161), 2)).toEqual({ segments: 2, costMicros: 4 });
  expect(estimateSms('界'.repeat(71), 2).segments).toBe(2);
  await engine.send(message, context);
  expect(approve).not.toHaveBeenCalled();
  minute = 480;
  await engine.send(message, context);
  await createSmsEngine(host).send(message, context);
  expect(engine.receipt('w', 's', 'delivered')).toBe(1);
  expect(engine.receipt('w', 's', 'failed')).toBe(0);
  await engine.inbound('w', message.to, ' Stop ');
  await engine.send({ ...message, idempotencyKey: 'another' }, context);
  expect(create).toHaveBeenCalledTimes(1);
  expect(approve).toHaveBeenCalledTimes(1);
  host.db.close();
});
