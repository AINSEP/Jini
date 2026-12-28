import { expect, it, vi } from 'vitest';
import { bindChannelTasks } from '../channel-tasks.js';

const scope = { workspaceId: 'workspace', connectionId: 'connection' };
const peer = { chatId: 'chat', userId: 'paired' };
const incoming = (text: string, cursor: number, userId = peer.userId) => ({
  cursor, message: { ...peer, userId, text, event: { id: String(cursor) } },
});

function fixture() {
  const startTask = vi.fn(async () => {});
  const approveDelivery = vi.fn(async () => false);
  const deliver = vi.fn(async () => ({ kind: 'delivered' }));
  const inspect = vi.fn(async () => ({ id: 'bot', label: 'Bot' }));
  const close = vi.fn();
  const receive = vi.fn(async () => ({ updates: [
    incoming('/task start work', 1, 'unpaired'), incoming('/tasks later', 2), incoming('/task prepare a draft', 3),
  ] }));
  const ports = { startTask, approveDelivery, isPaired: async ({ peer: sender }: { peer: typeof peer }) => sender.userId === 'paired',
    readCredential: async () => 'credential' };
  return { ports, deliver, inspect, close, receive, startTask, approveDelivery };
}

it('routes task commands only from paired peers and keeps a stable replay key', async () => {
  const f = fixture();
  const service = { bind: () => ({ ...f, receive: f.receive }) };
  const channel = await bindChannelTasks({ service, scope, ports: f.ports });
  await expect(channel.poll({})).resolves.toEqual({ cursor: 3, problem: false });
  expect(f.startTask).toHaveBeenCalledExactlyOnceWith({
    ...scope, peer, prompt: 'prepare a draft', idempotencyKey: '["workspace","connection","chat","3"]',
  }, expect.any(AbortSignal));
  await channel.poll({});
  expect(f.startTask.mock.calls[1]).toEqual(f.startTask.mock.calls[0]);
  channel.close();
  expect(f.close).toHaveBeenCalledOnce();
  await expect(channel.poll({})).rejects.toMatchObject({ name: 'AbortError' });
});

it('only dispatches verified webhook messages and preserves the provider response', async () => {
  const f = fixture();
  const webhook = vi.fn()
    .mockResolvedValueOnce({ status: 403, messages: [{ ...peer, id: 'one', text: '/task draft' }] })
    .mockResolvedValueOnce({ status: 200, messages: [{ ...peer, id: 'two', text: '/task draft' }] });
  const channel = await bindChannelTasks({ service: { bind: () => ({ ...f, webhook }) }, scope, ports: f.ports });
  await expect(channel.webhook({ method: 'POST' })).resolves.toMatchObject({ status: 403 });
  expect(f.startTask).not.toHaveBeenCalled();
  await expect(channel.webhook({ method: 'POST' })).resolves.toMatchObject({ status: 200 });
  expect(f.startTask).toHaveBeenCalledExactlyOnceWith({
    ...scope, peer, prompt: 'draft', idempotencyKey: '["workspace","connection","chat","two"]',
  }, expect.any(AbortSignal));
});

it('refuses an unpaired recipient before passing a delivery to its provider', async () => {
  const f = fixture();
  const channel = await bindChannelTasks({ service: { bind: () => f }, scope, ports: f.ports });
  await expect(channel.deliver({ peer: { ...peer, userId: 'other' }, text: 'Reply' })).resolves.toEqual({ kind: 'permanent-failure' });
  expect(f.deliver).not.toHaveBeenCalled();
});
