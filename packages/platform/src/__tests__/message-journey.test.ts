import { DatabaseSync } from 'node:sqlite';
import { it, expect, vi } from 'vitest';
import { createMessageJourneys } from '../message-journey.js';

it('recovers an accepted step and honors withdrawal during the next approval', async () => {
  const db = new DatabaseSync(':memory:');
  const send = vi.fn(async () => ({ status: 'accepted' as const, providerMessageId: 's' }));
  const approve = vi.fn(async () => ({ approved: true as const }));
  const host = {
    db, approval: { approve }, channel: 'sms' as const, provider: { send },
    segmentPriceMicros: 10, quietHours: () => null, suppress: async () => {},
    consent: async () => true, isSuppressed: async () => false,
  };
  const context = { conversationId: 'c', principalId: 'p', turnId: 't', signal: new AbortController().signal };
  const runner = createMessageJourneys(host);
  const to = '+12025550101';
  runner.schedule({ workspaceId: 'w', id: 'a', to, steps: [{ at: 1, text: 'first' }, { at: 2, text: 'second' }] });
  expect(await runner.advance('w', 0, context)).toBe('idle');
  db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON jini_journey BEGIN SELECT RAISE(ABORT,'restart'); END");
  await expect(runner.advance('w', 1, context)).rejects.toThrow('restart');
  db.exec('DROP TRIGGER interrupt');
  const replay = createMessageJourneys(host);
  expect(await replay.advance('w', 1, context)).toBe('accepted');
  approve.mockImplementationOnce(async () => {
    replay.withdraw('w', to);
    return { approved: true };
  });
  await replay.advance('w', 2, context);
  expect(await replay.advance('w', 3, context)).toBe('idle');
  expect(approve).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(1);
  db.close();
});
