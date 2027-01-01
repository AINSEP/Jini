import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, onTestFinished } from 'vitest';
import { startFakeModelServer, toolResultsIn } from '@jini-ai/agent-runtime/eval/fake-model';
import { providerTurnAdapters, runProviderToolTurn, type ProviderChatMessage, type ProviderTurnEvent } from '@jini-ai/agent-runtime/providers/tool-turn';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import { createSurfaceExchangeStore } from '../../surface-exchanges.js';
import { requireHumanConfirm } from '../../surface-exchanges/human-confirm.js';
import {
  createSqliteConversationStore, SQLITE_CONVERSATION_MIGRATIONS, SQLITE_CONVERSATION_LEDGER_TABLE,
  type SqliteConversationDatabase,
} from '../store/sql/sqlite.js';

type Message = ProviderChatMessage & { id: string; events?: ProviderTurnEvent[] };
async function open(file: string) {
  const db = new Database(file);
  onTestFinished(() => { if (db.open) db.close(); });
  const kernel = sqliteKernel<SqliteConversationDatabase>({ source: db });
  await runMigrations(kernel, SQLITE_CONVERSATION_MIGRATIONS, {
    ledgerTable: SQLITE_CONVERSATION_LEDGER_TABLE, historyCheck: 'ordered-prefix',
  });
  const store = await createSqliteConversationStore<Message>({ kernel, now: Date.now, newId: () => 'review' });
  return { db, store };
}

const ids = ['allowed', 'refused', 'expired', 'missing', 'last'];
async function review(dir: string, id: string) {
  const exchanges = createSurfaceExchangeStore({
    scheduler: { schedule: ({ callback, delayMs }) => {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    } },
    clock: { nowMs: Date.now }, idGenerator: { newId: () => id }, defaultChannel: 'mcp-ui',
  }, { idleTtlMs: 100, maxLifetimeMs: 100 });
  const outcome = await requireHumanConfirm({
    ctx: { executionId: id, run: { id: 'review' }, principal: { id: 'reader' }, input: {}, signal: new AbortController().signal },
    surfaces: { surfaceExchanges: exchanges },
    spec: { toolId: 'review', title: 'Review', details: [], confirmLabel: 'Read', errorCode: 'READ', timed: true },
    requireDeleteGrant: async () => {},
    render: () => ({ type: 'resource', resource: { uri: 'ui://review', mimeType: 'text/html', text: 'Review' } }),
  }, { emitSurface: async () => {
    if (id === 'expired') return;
    const params = { decision: id === 'refused' ? 'cancel' : 'confirm' };
    expect(exchanges.deliver({ exchangeId: id, principalId: 'reader', params }, { toolId: 'review' }).ok).toBe(true);
  } });
  expect(exchanges.size()).toBe(0);
  if (!outcome.confirmed) return { isError: true, content: outcome.reason };
  try {
    return { content: await readFile(join(dir, id), 'utf8') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { content: 'file missing', isError: true };
  }
}

it('saves sixteen API turns including each approved, refused, expired and failed tool result', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-chat-'));
  const server = await startFakeModelServer({ protocol: 'anthropic' });
  onTestFinished(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  for (const id of ['allowed', 'last']) await writeFile(join(dir, id), 'read ' + id);
  const file = join(dir, 'review.db');
  const { db, store } = await open(file);
  const { id: conversationId } = await store.create({});
  const history: Message[] = [];
  const images = [{ mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' }];
  for (let turn = 1; turn <= 16; turn++) {
    const user: Message = { id: 'u' + turn, role: 'user', content: 'Continue with section ' + turn, ...(turn === 4 ? { images } : {}) };
    history.push(user);
    await store.saveMessage({ conversationId, message: user });
    if (turn === 6) server.enqueue({ toolCalls: ids.map(id => ({ name: 'review', id, input: {} })) });
    server.enqueue({ text: 'Reviewed ' + turn });
    const events: ProviderTurnEvent[] = [];
    await runProviderToolTurn({
      protocol: 'anthropic', adapters: providerTurnAdapters, apiKey: 'fixture', model: turn < 9 ? 'small' : 'large',
      system: 'Review the sections', messages: history, onEvent: event => events.push(event),
      tools: [{ id: 'review', inputSchema: { type: 'object', properties: {} } }],
      executeTool: call => review(dir, call.id),
    }, { baseUrl: server.baseUrl });
    expect(events.at(-1)).toEqual({ type: 'end', reason: 'stop' });
    const content = events.flatMap(e => e.type === 'text_delta' ? [e.delta] : []).join('');
    expect(content).toBe('Reviewed ' + turn);
    const reply: Message = { id: 'a' + turn, role: 'assistant', content, events };
    history.push(reply);
    await store.saveMessage({ conversationId, message: reply });
  }
  db.close();
  const reopened = await open(file);
  expect(await reopened.store.loadMessages({ conversationId })).toEqual(history);
  const requests = server.generationRequests();
  expect(requests).toHaveLength(17);
  expect(requests[3]?.body).toMatchObject({ messages: expect.arrayContaining([
    expect.objectContaining({ content: expect.arrayContaining([expect.objectContaining({ type: 'image' })]) }),
  ]) });
  expect(requests.at(-1)?.body).toMatchObject({ model: 'large' });
  expect(toolResultsIn({ protocol: 'anthropic', request: requests[6]! })).toEqual(ids.map((toolUseId, index) => ({
    toolUseId, isError: index > 0 && index < 4,
    content: ['read allowed', 'declined', 'expired', 'file missing', 'read last'][index],
  })));
  expect(history[11]?.events?.filter(e => e.type === 'tool_result')).toEqual(ids.map((toolUseId, index) => ({
    toolUseId, type: 'tool_result', isError: index > 0 && index < 4,
    content: ['read allowed', 'declined', 'expired', 'file missing', 'read last'][index],
  })));
});
