import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deleteAgentHarnessSession, inChatSession } from '../src/sessions.js';

test('an old turn cannot overwrite a recreated chat', async t => {
  const sessionDirectory = await mkdtemp(join(tmpdir(), 'chat-session-'));
  t.after(() => rm(sessionDirectory, { recursive: true, force: true }));
  const options = { sessionDirectory, cwd: sessionDirectory, provider: 'openai' as const, model: 'model', apiKey: 'fake-key' };
  const turn = { chatId: 'same', prompt: 'hello' };
  const input = { options, turn, engine: 'pi' as const };
  await inChatSession<string>(input, async (_, old) => {
    await deleteAgentHarnessSession({ sessionDirectory, chatId: turn.chatId });
    await inChatSession<string>(input, async (_, fresh) => {
      await fresh!.save('new', true);
      return { reason: 'done' };
    });
    await old!.save('old', true);
    return { reason: 'done' };
  });
  await inChatSession<string>(input, async (_, next) => {
    assert.equal(next!.data, 'new');
    return { reason: 'done' };
  });
});
