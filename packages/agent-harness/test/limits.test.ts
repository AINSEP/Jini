import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAgentHarness as createOpenCode } from '../src/opencode.js';
import { createAgentHarness as createPi } from '../src/pi.js';
import type { AgentHarnessEvent, AgentHarnessTurn } from '../src/contracts.js';
import { fakeOpenAI } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-limit-tests';

for (const [engine, create] of [['pi', createPi], ['opencode', createOpenCode]] as const) {
  test(`${engine} stops at the step or cost limit and says which`, { timeout: 90_000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-limit-test-'));
    let steps = 0;
    // The model asks for another command every time until it has made four.
    const server = await fakeOpenAI((_step, request) => {
      if (!request.body.tools?.length) return { text: 'title' };
      return ++steps < 4 ? { commands: [`echo ${steps}`] } : { text: 'finished' };
    }, () => {});
    t.after(async () => { await server.close(); await rm(cwd, { recursive: true, force: true }); });
    // The fake reply uses 10 tokens, which this price makes 10 dollars.
    const agent = create({ cwd, provider: 'openai-compatible', model: 'fake-model', apiKey, baseUrl: server.baseUrl,
      loadUserConfig: false, modelCost: { input: 1_000_000, output: 1_000_000 } });
    t.after(() => agent.dispose?.());
    const run = async (limits: AgentHarnessTurn['limits']) => {
      steps = 0;
      const events: AgentHarnessEvent[] = [];
      const result = await agent.run({ prompt: 'Count', ...(limits ? { limits } : {}), onEvent: event => events.push(event) });
      return { result, steps, errors: events.filter(event => event.payload.type === 'error').map(event => event.payload.message) };
    };

    assert.deepEqual(await run({ maxSteps: 2 }), { steps: 2, result: { reason: 'error', limit: 'maxSteps' },
      errors: ['Stopped: this turn reached its maximum of 2 steps (maxSteps).'] });
    assert.deepEqual(await run({ maxCostUsd: 15 }), { steps: 2, result: { reason: 'error', limit: 'maxCostUsd' },
      errors: ['Stopped: this turn reached its maximum cost of $15 (maxCostUsd).'] });
    // Finishing on the last allowed step is not a stop, and no limit is set by default.
    assert.deepEqual(await run({ maxSteps: 4 }), { steps: 4, result: { reason: 'done' }, errors: [] });
    assert.deepEqual(await run(undefined), { steps: 4, result: { reason: 'done' }, errors: [] });
  });
}
