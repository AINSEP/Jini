import { afterEach, describe, expect, it } from 'vitest';
import { createChatHistoryStore } from '../chat-history-store.js';
import { createDurableRunImport } from '../durable-run-import.js';
import { createDurableRunStore, RunInputConflictError } from '../durable-run-store.js';
import { runtimeFixture, type RuntimeFixture } from './runtime-fixture.js';

const isDaemonRunId = ({ runId }: { runId: string }) => runId.startsWith('daemon-');
let f: RuntimeFixture;
afterEach(() => { f?.close(); });

async function setup() {
  f = runtimeFixture();
  const history = createChatHistoryStore({ kernel: f.kernel, scope: { scopeId: 'ws', ownerKind: 'user', ownerId: 'alice' }, isDaemonRunId }, { now: () => 1 });
  await history.create({ id: 'c' });
  return { history, store: createDurableRunStore({ kernel: f.kernel, isDaemonRunId }), imports: createDurableRunImport({ kernel: f.kernel, isDaemonRunId }) };
}
const owner = { conversationId: 'c', messageId: 'a1', principalId: 'alice', workspaceId: 'ws' };
const input = (content: string, extra: Record<string, unknown> = {}, runId = 'daemon-1') => ({ ...owner, runId, now: 100,
  request: { agentId: 'codex', contextRef: JSON.stringify({ userMessage: { id: 'u1', role: 'user', content }, ...extra }) } });

describe('a reused reply id', () => {
  it('returns the same run for an identical question, even when the rebuilt launch context moved', async () => {
    const { store } = await setup();
    const first = await store.accept(input('what is 2+2?', { prompt: 'one' }), {});
    expect(await store.accept(input('what is 2+2?', { prompt: 'two', frontendBindToken: 'new' }, 'daemon-2'), {})).toEqual(first);
  });
  it('is a typed conflict for a different question', async () => {
    const { store } = await setup();
    await store.accept(input('what is 2+2?'), {});
    const conflict = await store.accept(input('delete my notes', {}, 'daemon-2'), {}).catch((error: unknown) => error);
    expect(conflict).toBeInstanceOf(RunInputConflictError);
    expect(conflict).toMatchObject({ code: 'run_input_conflict', runId: 'daemon-1', message: expect.stringContaining('different request') });
  });
});

describe('importing saved runs', () => {
  const saved = { ...owner, runId: 'daemon-old', now: 50, request: input('old question').request,
    message: { id: 'a1', role: 'assistant' as const, content: 'old answer', runStatus: 'succeeded' as const, createdAt: 40 } };

  it('makes a saved run findable, keeps it finished and can be repeated', async () => {
    const { store, imports, history } = await setup();
    expect(await imports.importRun(saved)).toBe('imported');
    expect(await imports.importRun(saved)).toBe('already-present');
    const run = await store.accept(input('old question', {}, 'daemon-new'), {});
    expect(run).toMatchObject({ runId: 'daemon-old', message: { runStatus: 'succeeded', content: 'old answer' } });
    expect((await history.messages({ conversationId: 'c' })).map(message => message.id)).toEqual(['a1']);
  });
  it('keeps the words of a reply already in the chat', async () => {
    const { store, imports, history } = await setup();
    await history.appendMessage({ conversationId: 'c', message: { id: 'a1', role: 'assistant', content: 'already here', createdAt: 40 } });
    expect(await imports.importRun(saved)).toBe('imported');
    expect(await store.find({ runId: 'daemon-old' }, {})).toMatchObject({ message: { content: 'already here', runStatus: 'succeeded' } });
  });
  it('refuses a run that would still need launching and a conversation the principal does not own', async () => {
    const { imports } = await setup();
    await expect(imports.importRun({ ...saved, message: { ...saved.message, runStatus: 'running' as never } })).rejects.toThrow('finished');
    expect(await imports.importRun({ ...saved, principalId: 'mallory' })).toBeNull();
  });
});
