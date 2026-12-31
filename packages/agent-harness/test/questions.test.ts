import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAgentHarness as createOpenCode } from '../src/opencode.js';
import { createAgentHarness as createPi } from '../src/pi.js';
import type { AgentHarnessOptions } from '../src/contracts.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-question-tests';
const questions = [{ question: 'Which colour?', header: 'Colour', options: [
  { label: 'Teal', description: 'Blue green' }, { label: 'Plum', description: 'Purple' },
] }];

for (const [engine, create] of [['pi', createPi], ['opencode', createOpenCode]] as const) {
  test(`${engine} takes questions to the host and answers back to the agent`, { timeout: 90_000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-question-test-'));
    const requests: ModelRequest[] = [];
    let asked = false;
    const server = await fakeOpenAI((_step, request) => {
      if (!request.body.tools?.length) return { text: 'title' };
      asked = !asked;
      return asked ? { calls: [{ name: 'question', arguments: { questions } }] } : { text: 'thanks' };
    }, request => requests.push(request));
    t.after(async () => { await server.close(); await rm(cwd, { recursive: true, force: true }); });
    const run = async (port: Pick<AgentHarnessOptions, 'questions'>) => {
      const agent = create({ cwd, ...port, provider: 'openai-compatible', model: 'fake-model', apiKey,
        baseUrl: server.baseUrl, loadUserConfig: false });
      const errors: unknown[] = [];
      try {
        const result = await agent.run({ prompt: 'Pick a colour', onEvent: ({ payload }) => {
          if (payload.type === 'error') errors.push(payload.message);
        } });
        assert.equal(result.reason, 'done');
        assert.deepEqual(errors, []);
      }
      finally { await agent.dispose?.(); }
      return JSON.stringify(requests.at(-1)?.body.messages.at(-1));
    };

    const shown: unknown[] = [];
    const answered = await run({ questions: { async ask(asked) {
      shown.push(...asked);
      return { answered: true, answers: [['Plum']] };
    } } });
    assert.deepEqual(shown, [{ title: 'Which colour?', singleSelect: { label: 'Colour', options: [
      { value: 'Teal', label: 'Teal', description: 'Blue green' }, { value: 'Plum', label: 'Plum', description: 'Purple' },
    ] } }]);
    assert.match(answered, /Plum/u);
    const before = requests.length;
    const unattended = await run({});
    assert.match(unattended, /Nobody can answer/u);
    assert.ok(unattended.includes('Nobody can answer questions in this run. Continue with your best judgement and say what you assumed.'));
    assert.equal(requests.slice(before).filter(request => request.body.tools?.length).length, 2);
  });
}
