import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { finalError } from '../src/adapters/opencode/final-errors.js';
import type { AgentHarnessEvent } from '../src/contracts.js';
import { createAgentHarness as createOpenCode } from '../src/opencode.js';
import { createAgentHarness as createPi } from '../src/pi.js';
import { fakeOpenAI } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-ending-tests';
const engines = [['pi', createPi], ['opencode', createOpenCode]] as const;

/** The engines spell this label differently. */
const isRetry = (event: AgentHarnessEvent['payload']) => 'label' in event && String(event.label).toLowerCase() === 'retrying';

async function runTurn(t: TestContext, create: typeof createPi, answer: Parameters<typeof fakeOpenAI>[0]) {
  const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-ending-test-'));
  let replies = 0;
  // OpenCode's title request carries no tools and is not a reply of the turn.
  const server = await fakeOpenAI((_step, request) => request.body.tools?.length ? answer(replies++, request) : { text: 'title' }, () => {});
  const agent = create({ cwd, provider: 'openai-compatible', model: 'fake-model', apiKey, baseUrl: server.baseUrl, loadUserConfig: false });
  t.after(async () => { await agent.dispose?.(); await server.close(); await rm(cwd, { recursive: true, force: true }); });
  const events: AgentHarnessEvent[] = [];
  const result = await agent.run({ prompt: 'Hello', onEvent: event => events.push(event) });
  return { result, replies, events: events.map(event => event.payload) };
}

for (const [engine, create] of engines) {
  for (const [name, status, code] of [
    ['bad key', 401, 'invalid_api_key'], ['unknown model', 404, 'model_not_found'],
    ['empty account', 402, 'insufficient_credits'], ['empty account reported as a rate limit', 429, 'insufficient_quota'],
  ] as const) {
    test(`${engine} ends the turn at the first error for: ${name}`, { timeout: 30_000 }, async t => {
      const { result, replies, events } = await runTurn(t, create, () => ({ error: `Refused ${apiKey}: ${name}`, status, code }));
      assert.deepEqual({ result, replies }, { result: { reason: 'error' }, replies: 1 });
      assert.equal(events.some(event => isRetry(event)), false);
      const errors = events.filter(event => event.type === 'error');
      assert.equal(errors.length, 1);
      assert.match(String(errors[0]!.message), new RegExp(`Refused .+: ${name}`, 'u'));
      assert.equal(JSON.stringify(events).includes(apiKey), false);
    });
  }

  test(`${engine} says when the last reply reached the model's output limit`, { timeout: 30_000 }, async t => {
    const cut = await runTurn(t, create, () => ({ text: 'half a sen', finish: 'length' }));
    assert.deepEqual(cut.result, { reason: 'done', limit: 'maxOutputTokens' });
    const whole = await runTurn(t, create, () => ({ text: 'a sentence' }));
    assert.deepEqual(whole.result, { reason: 'done' });
  });
}

test('opencode does not retry a refusal that reads like a busy provider', { timeout: 30_000 }, async t => {
  const { result, replies, events } = await runTurn(t, createOpenCode, () => ({ error: 'Model access exhausted, no rate limit applies', status: 403 }));
  assert.deepEqual({ result, replies }, { result: { reason: 'error' }, replies: 1 });
  assert.deepEqual(events.filter(event => event.type === 'error').map(event => event.message), ['Model access exhausted, no rate limit applies']);
});

test('only an error that a retry cannot fix is final, with the provider message', async () => {
  const message = (status: number, body: string) => finalError(new Response(body, { status }));
  const rateLimit = '{"error":{"code":429,"message":"You exceeded your current quota. Retry in 7s.","status":"RESOURCE_EXHAUSTED"}}';
  const noCredit = '{"error":{"message":"Add credit","type": "insufficient_quota"}}';
  for (const [status, body] of [[200, noCredit], [429, rateLimit], [408, 'slow'], [503, 'busy']] as const) {
    assert.equal(await message(status, body), undefined);
  }
  assert.equal(await message(429, noCredit), 'Add credit');
  assert.equal(await message(401, '{"error":"Unknown key"}'), 'Unknown key');
  assert.equal(await message(403, 'Forbidden region'), 'Forbidden region');
  assert.equal(await message(404, ''), 'The provider answered with status 404.');
  const response = new Response(noCredit, { status: 429 });
  await finalError(response);
  assert.equal(await response.text(), noCredit);
});

test('opencode still retries a rate limit', { timeout: 30_000 }, async t => {
  const { result, replies, events } = await runTurn(t, createOpenCode, step => step ? { text: 'done' } : { error: 'Slow down', status: 429 });
  assert.deepEqual({ result, replies }, { result: { reason: 'done' }, replies: 2 });
  assert.equal(events.filter(event => isRetry(event)).length, 1);
});
