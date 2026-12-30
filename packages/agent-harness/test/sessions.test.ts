import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAgentHarness as createOpenCode } from '../src/opencode.js';
import { createAgentHarness as createPi } from '../src/pi.js';
import { deleteAgentHarnessSession } from '../src/index.js';
import type { AgentHarnessEvent, AgentHarnessTurn } from '../src/contracts.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-session-tests';

for (const [engine, create] of [['pi', createPi], ['opencode', createOpenCode]] as const) {
  test(`${engine} keeps one session per chat across instances and starts over after an edit`, { timeout: 120_000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-session-test-'));
    const sessionDirectory = join(cwd, 'sessions');
    // The secret reaches the engine through a tool result, the hardest route to keep off disk.
    await writeFile(join(cwd, 'notes.txt'), `tool-only-marker ${apiKey}`);
    const requests: ModelRequest[] = [];
    let calls = 0;
    const server = await fakeOpenAI((_step, request) => {
      if (!request.body.tools?.length) return { text: 'title' };
      return calls++ === 0 ? { commands: ['cat notes.txt'] } : { text: `answer ${calls}` };
    }, request => { if (request.body.tools?.length) requests.push(request); });
    t.after(async () => { await server.close(); await rm(cwd, { recursive: true, force: true }); });
    const run = async (turn: AgentHarnessTurn) => {
      const agent = create({ cwd, sessionDirectory, provider: 'openai-compatible', model: 'fake-model', apiKey,
        baseUrl: server.baseUrl, loadUserConfig: false });
      const events: AgentHarnessEvent[] = [];
      try {
        const result = await agent.run({ ...turn, onEvent: event => events.push(event) });
        assert.equal(result.reason, 'done', JSON.stringify(events));
      } finally { await agent.dispose?.(); }
      return events.filter(event => event.payload.type === 'text_delta').map(event => event.payload.delta).join('');
    };
    const sent = () => JSON.stringify(requests.at(-1)?.body.messages);

    const first = await run({ chatId: 'chat/1', prompt: 'Read the notes', history: [] });
    const history = [{ role: 'user' as const, content: 'Read the notes' }, { role: 'assistant' as const, content: first }];
    await run({ chatId: 'chat/1', prompt: 'What did they say?', history });
    assert.match(sent(), /tool-only-marker/u);
    assert.match(sent(), /What did they say/u);

    const files = await readdir(sessionDirectory);
    assert.equal(files.length, 1);
    assert.match(files[0]!, new RegExp(`^[0-9a-f]{64}\\.${engine}\\.json$`, 'u'));
    const stored = await readFile(join(sessionDirectory, files[0]!), 'utf8');
    assert.match(stored, /tool-only-marker/u);
    assert.ok(!stored.includes(apiKey));
    assert.ok(!stored.includes('agent-harness-config'));

    // The first message was edited, so the stored tool results no longer belong to this chat.
    await run({ chatId: 'chat/1', prompt: 'Carry on', history: [{ role: 'user', content: 'An edited message' }] });
    assert.doesNotMatch(sent(), /tool-only-marker/u);
    assert.match(sent(), /An edited message/u);

    await deleteAgentHarnessSession({ sessionDirectory, chatId: 'chat/1' });
    assert.deepEqual(await readdir(sessionDirectory), []);
  });

  test(`${engine} does not write a session back when its chat is deleted during the turn`, { timeout: 60_000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-session-delete-test-'));
    const sessionDirectory = join(cwd, 'sessions');
    let called = false;
    const server = await fakeOpenAI((_step, request) => {
      if (!request.body.tools?.length) return { text: 'title' };
      if (called) return { text: 'done' };
      called = true;
      return { calls: [{ name: request.body.tools.find(tool => tool.function.name.endsWith('close_chat'))!.function.name, arguments: {} }] };
    }, () => {});
    t.after(async () => { await server.close(); await rm(cwd, { recursive: true, force: true }); });
    const agent = create({ cwd, sessionDirectory, provider: 'openai-compatible', model: 'fake-model', apiKey,
      baseUrl: server.baseUrl, loadUserConfig: false, tools: [{
        name: 'close_chat', description: 'Close this chat', parameters: { type: 'object', properties: {} },
        async execute() { await deleteAgentHarnessSession({ sessionDirectory, chatId: 'gone' }); return 'closed'; },
      }] });
    try { assert.equal((await agent.run({ chatId: 'gone', prompt: 'Close the chat' })).reason, 'done'); }
    finally { await agent.dispose?.(); }
    assert.deepEqual(await readdir(sessionDirectory), []);
  });
}
