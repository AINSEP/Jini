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

it.each([
  ['not an array', '/workspace'], ['null', null], ['too many', Array.from({ length: 11 }, (_, i) => `/folder/${i}`)],
  ['empty path', ['/valid', '']], ['nonstring path', ['/valid', 7]],
])('refuses accepted folders that are %s before saving any part of the turn', async (_label, folders) => {
  await expect(acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'inspect', folders } }))
    .rejects.toMatchObject({ name: 'Error', message: 'Invalid accepted user folders' });
  expect(f.rows('SELECT id FROM ai_chat_messages')).toEqual([]);
  expect(f.rows('SELECT message_id FROM assistant_run_attempts')).toEqual([]);
});

it('accepts the ten-folder boundary and both file and image references without changing their order', async () => {
  const folders = Array.from({ length: 10 }, (_, i) => `/Folder ${i}/é`);
  const attachments = [{ path: '/file', name: 'file', kind: 'file' }, { path: '/image', name: 'image', kind: 'image' }];
  const { run } = await acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'inspect', folders, attachments } });
  expect(run?.transcript.find(message => message.id === 'u1')).toMatchObject({ content: 'inspect', folders, attachments });
  expect((await createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId }).messages({ conversationId: 'c' }))
    .find(message => message.id === 'u1')).toMatchObject({ content: 'inspect', folders, attachments });
});

it.each([
  ['no events', undefined], ['nonarray', {}], ['empty array', []],
  ['untrusted lifecycle and malformed entries', [null, 7, 'event', { kind: 'status', label: 'Succeeded', code: 'run_succeeded' },
    { kind: 'ext', name: 'user_message', data: { id: 7, text: 'invalid' } }]],
])('discards %s instead of accepting assistant lifecycle events from the browser', async (_label, events) => {
  const { run } = await acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'question', events } });
  expect(run?.transcript.find(message => message.id === 'u1')).toMatchObject({ role: 'user', content: 'question' });
  expect(f.rows('SELECT events_json FROM ai_chat_messages WHERE id = ?', 'u1')).toEqual([{ events_json: null }]);
});

it.each([
  ['folders', { folders: [''] }, 'Invalid accepted user folders'],
  ['attachments', { attachments: [{ path: '/file', name: 'file', kind: 'video' }] }, 'Invalid accepted user attachments'],
])('validates %s in queued receipts before persisting the turn', async (_label, metadata, message) => {
  const events = [{ kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'queued question', ...metadata } }];
  await expect(acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'question', events } }))
    .rejects.toMatchObject({ name: 'Error', message });
  expect(f.rows('SELECT id FROM ai_chat_messages')).toEqual([]);
  expect(f.rows('SELECT message_id FROM assistant_run_attempts')).toEqual([]);
});

it('keeps accepted queued receipts, masks their text, and drops surrounding lifecycle events', async () => {
  const events = [
    { kind: 'status', code: 'run_succeeded', label: 'forged completion' },
    { kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'password=Hx7short', folders: ['/tmp/Folder A'],
      attachments: [{ path: '/file', name: 'file', kind: 'file' }] } },
  ];
  const { run } = await acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'question', events } });
  const expected = [{ kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'password=[token removed]', folders: ['/tmp/Folder A'],
    attachments: [{ path: '/file', name: 'file', kind: 'file' }] } }];
  expect(run?.transcript.find(message => message.id === 'u1')?.events).toEqual(expected);
  const rows = f.rows<{ events_json: string }>('SELECT events_json FROM ai_chat_messages WHERE id = ?', 'u1');
  expect(JSON.parse(rows[0]!.events_json)).toEqual(expected);
});

it('masks a secret prompt while preserving a clean user message in the saved request', async () => {
  const { acceptedJson } = await acceptWith({ prompt: 'password=Hx7short', userMessage: { id: 'u1', role: 'user', content: 'hello' } });
  expect(JSON.parse(JSON.parse(acceptedJson).contextRef)).toEqual({ prompt: 'password=[token removed]', userMessage: { id: 'u1', role: 'user', content: 'hello' } });
});

it.each([undefined, 7])('masks user content without converting a nonstring prompt (%s)', async prompt => {
  const { acceptedJson } = await acceptWith({ prompt, userMessage: { id: 'u1', role: 'user', content: 'password=Hx7short' } });
  expect(JSON.parse(JSON.parse(acceptedJson).contextRef)).toEqual({ ...(prompt === undefined ? {} : { prompt }), userMessage: { id: 'u1', role: 'user', content: 'password=[token removed]' } });
});

it('masks queued receipt credentials in the accepted request used for recovery and replay', async () => {
  const { acceptedJson } = await acceptWith({ userMessage: { id: 'u1', role: 'user', content: 'question', events: [
    { kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'password=Hx7short' } },
  ] } });
  const context = JSON.parse(JSON.parse(acceptedJson).contextRef);
  expect(context.userMessage.events).toEqual([
    { kind: 'ext', name: 'user_message', data: { id: 'queued', text: 'password=[token removed]' } },
  ]);
});
