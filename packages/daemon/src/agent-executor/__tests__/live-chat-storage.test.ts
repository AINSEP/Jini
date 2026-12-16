import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished } from 'vitest';
import { createLiveChatSettingsStore, createMailboxInbox, createSqlitePeerTurnStore } from '../live-chat/node.js';
import { resolveLiveChatsOptions } from '../live-chat/options.js';
import { createLiveChatRegistry } from '../live-chat/registry.js';
import { chatPeerIdentity } from '../live-chat/identity.js';

const chat = { workspaceId: 'workspace', principalId: 'owner', chatId: 'one' };

it('replays saved mailbox text after a restart until dispatch and keeps owner overrides scoped', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'peer-storage-'));
  const path = join(directory, 'app.db');
  const sender = createMailboxInbox({ directory });
  const open = () => {
    const db = new DatabaseSync(path);
    const inbox = createMailboxInbox({ directory });
    const peerTurns = createSqlitePeerTurnStore({ db });
    const settings = createLiveChatSettingsStore({ db });
    const registry = createLiveChatRegistry(resolveLiveChatsOptions({ liveChats: { inbox, peerTurns } }), {
      logger: { warn: ({ message }) => { throw new Error(message); } },
    });
    return { registry, settings, close: async () => {
      await registry.close({ shutdown: true });
      inbox.close();
      db.close();
    } };
  };
  let host = open();
  onTestFinished(async () => {
    await host.close();
    sender.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const def = { liveChat: { transport: 'claude-stream-json', peerTurns: 'gated' } } as const;
  const input = { cwd: directory, agentId: 'claude', runId: 'a', liveChat: chat, prompt: 'owner prompt' };
  const { name } = chatPeerIdentity({ cwd: directory, chat, agentId: input.agentId });
  expect(await host.registry.preparePrompt({ input, def })).toBe(input.prompt);
  sender.hold({ address: 'sender', state: 'awake' });
  sender.send({ from: 'sender', to: name, text: 'saved mail' });
  expect(await host.registry.preparePrompt({ input, def })).toContain('saved mail');
  host.registry.settlePrompt({ runId: 'a', delivered: false });
  host.settings.set({ ...chat, value: false });
  await host.close();
  host = open();
  expect(host.settings.get(chat)).toBe(false);
  expect(host.settings.get({ ...chat, principalId: 'other' })).toBeUndefined();
  host.settings.set({ ...chat, value: null });
  expect(host.settings.get(chat)).toBeUndefined();
  expect((await host.registry.preparePrompt({ input, def })).split('saved mail')).toHaveLength(2);
  host.registry.settlePrompt({ runId: 'a', delivered: true });
  await host.close();
  host = open();
  expect(await host.registry.preparePrompt({ input, def })).toBe(input.prompt);
});
