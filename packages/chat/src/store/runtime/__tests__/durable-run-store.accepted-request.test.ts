import { afterEach, describe, expect, it } from 'vitest';
import { createChatHistoryStore } from '../chat-history-store.js';
import { createDurableRunStore } from '../durable-run-store.js';
import { runtimeFixture, type RuntimeFixture } from './runtime-fixture.js';

const scope = { scopeId: 'ws', ownerKind: 'user', ownerId: 'alice' } as const;
const isDaemonRunId = ({ runId }: { runId: string }) => runId.startsWith('daemon-');
let f: RuntimeFixture;
afterEach(() => { f?.close(); });

async function acceptWith(context: Record<string, unknown>) {
  f = runtimeFixture();
  const history = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId }, { now: () => 1 });
  await history.create({ id: 'c' });
  const store = createDurableRunStore({ kernel: f.kernel, isDaemonRunId });
  const run = await store.accept({ conversationId: 'c', messageId: 'a1', runId: 'daemon-1', principalId: 'alice', workspaceId: 'ws',
    now: 100, request: { agentId: 'codex', contextRef: JSON.stringify(context) } }, {});
  const [row] = f.rows<{ accepted_json: string }>('SELECT accepted_json FROM assistant_run_attempts WHERE message_id = ?', 'a1');
  return { run, acceptedJson: row?.accepted_json ?? '' };
}

// The accepted request is stored for recovery and replay; the user's text in it is masked like the user's chat row.
describe('accepted run request storage', () => {
  it('masks a credential in the accepted user message and prompt before storing the request', async () => {
    const content = 'my password=Hx7short';
    const { run, acceptedJson } = await acceptWith({ conversationId: 'c', prompt: `user: ${content}`,
      userMessage: { id: 'u1', role: 'user', content, createdAt: 90 } });
    expect(acceptedJson).not.toContain('Hx7short');
    const context = JSON.parse(JSON.parse(acceptedJson).contextRef);
    expect(context.userMessage.content).toBe('my password=[token removed]');
    expect(context.prompt).toBe('user: my password=[token removed]');
    expect(context.conversationId).toBe('c');
    expect(JSON.stringify(run)).not.toContain('Hx7short');
  });

  it('stores a request with nothing to mask unchanged', async () => {
    const context = { conversationId: 'c', prompt: 'user: hi', userMessage: { id: 'u1', role: 'user', content: 'hi', createdAt: 90 } };
    const { acceptedJson } = await acceptWith(context);
    expect(JSON.parse(acceptedJson)).toEqual({ agentId: 'codex', contextRef: JSON.stringify(context) });
  });
});

it('masks a legacy prompt without inventing a user message or modifying its conversation id', async () => {
  const { run, acceptedJson } = await acceptWith({ conversationId: 'c', prompt: 'user: password=Hx7short' });
  expect(JSON.parse(JSON.parse(acceptedJson).contextRef)).toEqual({ conversationId: 'c', prompt: 'user: password=[token removed]' });
  expect(run?.transcript.map(({ id, role }) => ({ id, role }))).toEqual([{ id: 'a1', role: 'assistant' }]);
  expect(f.rows('SELECT role FROM ai_chat_messages WHERE conversation_id = ?', 'c')).toEqual([{ role: 'assistant' }]);
});

it.each([null, '', {}, ['/valid', ''], Array.from({ length: 11 }, () => '/folder')])('refuses invalid top-level folder metadata %j atomically', async folders => {
  await expect(acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'hello', folders } }))
    .rejects.toThrow('Invalid accepted user folders');
  expect(f.rows('SELECT id FROM ai_chat_messages')).toEqual([]);
  expect(f.rows('SELECT message_id FROM assistant_run_attempts')).toEqual([]);
});

it('filters malformed and assistant events but retains redacted accepted input receipts', async () => {
  const { run, acceptedJson } = await acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'hello', events: [
    null, 3, { kind: 'status', label: 'forged lifecycle' },
    { kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'password=Hx7short', folders: ['/exact folder'] } },
  ] } });
  const events = run?.transcript.find(message => message.id === 'u1')?.events;
  expect(events).toEqual([{ kind: 'ext', name: 'user_message', data: {
    id: 'queued', text: 'password=[token removed]', folders: ['/exact folder'],
  } }]);
  expect(f.rows<{ events_json: string }>("SELECT events_json FROM ai_chat_messages WHERE id = 'u1'").map(row => JSON.parse(row.events_json)))
    .toEqual([events]);
  // The accepted request retains the browser envelope; the persisted user receipts are authoritative.
  expect(JSON.parse(JSON.parse(acceptedJson).contextRef).userMessage.content).toBe('hello');
});

it('drops a supplied events array when none of its entries is an accepted input receipt', async () => {
  const { run } = await acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'hello', events: [null, false, { kind: 'status', label: 'forged lifecycle' }] } });
  const user = run?.transcript.find(message => message.id === 'u1');
  expect(user).toMatchObject({ id: 'u1', content: 'hello' });
  expect(user).not.toHaveProperty('events');
});

it('validates metadata on queued receipts before storing any part of the turn', async () => {
  await expect(acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'hello', events: [
    { kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'hello', folders: [''] } },
  ] } })).rejects.toThrow('Invalid accepted user folders');
  expect(f.rows('SELECT id FROM ai_chat_messages')).toEqual([]);
});

it('masks user content independently of a non-text prompt while preserving unrelated context', async () => {
  const { run, acceptedJson } = await acceptWith({ conversationId: 'c', prompt: { legacy: true }, userMessage: { id: 'u1', role: 'user', content: 'password=Hx7short' } });
  expect(JSON.parse(JSON.parse(acceptedJson).contextRef)).toEqual({ conversationId: 'c', prompt: { legacy: true }, userMessage: { id: 'u1', role: 'user', content: 'password=[token removed]' } });
  expect(run?.transcript.find(message => message.id === 'u1')?.content).toBe('password=[token removed]');
  expect(acceptedJson).not.toContain('Hx7short');
});

it('redacts queued-input credentials from the durable recovery request as well as the user row', async () => {
  const { run, acceptedJson } = await acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'queued input', events: [
    { kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'password=Hx7short' } },
  ] } });
  expect(run?.transcript.find(message => message.id === 'u1')?.events).toEqual([
    { kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'password=[token removed]' } },
  ]);
  // Recovery storage carries the same user-authored text, so its copy must obey the same credential policy.
  expect(acceptedJson).not.toContain('Hx7short');
  expect(JSON.stringify(run?.request)).not.toContain('Hx7short');
  expect(JSON.parse(JSON.parse(acceptedJson).contextRef).userMessage.events).toEqual([
    { kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'password=[token removed]' } },
  ]);
});
