import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { createGroupSender } from '../group-message.js';

it('approves the filtered audience and resumes only unclaimed addresses', async () => {
  const db = new DatabaseSync(':memory:');
  const controller = new AbortController();
  const context = { conversationId: 'c', principalId: 'p', turnId: 't', signal: controller.signal };
  const group = ['a', 'a', 'b', 'c', 'd'];
  const send = vi.fn(async () => {
    controller.abort();
    return { ok: true as const, providerMessageId: 'm', acceptedAt: 'now' };
  });
  const approve = vi.fn(async () => ({ approved: true as const }));
  const host = {
    db, approval: { approve }, channel: 'email' as const, mailer: { send }, from: 'sender@example.org',
    consent: async ({ to }: { to: string }) => to !== 'c',
    isSuppressed: async ({ to }: { to: string }) => to === 'd',
    resolveGroup: async () => group,
  };
  const request = { workspaceId: 'w', groupId: 'g', text: 'hello', idempotencyKey: 'one' };
  await expect(createGroupSender(host)(request, context, 1)).rejects.toThrow();
  expect(approve).toHaveBeenCalledWith(expect.objectContaining({
    toolName: 'send_email', input: expect.objectContaining({ recipientCount: 2, recipients: ['a', 'b'] }),
  }), expect.anything());
  group.push('new');
  const next = { ...context, signal: new AbortController().signal };
  expect((await createGroupSender(host)(request, next)).recipientCount).toBe(1);
  expect((await createGroupSender(host)(request, next)).recipientCount).toBe(0);
  expect(send).toHaveBeenCalledTimes(2);
  db.close();
});
