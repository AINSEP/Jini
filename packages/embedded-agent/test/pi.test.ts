import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createEmbeddedAgent, type EmbeddedAgentEvent } from '../src/index.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-key-for-embedded-provider-tests';
const fileToDelete = 'disposable.txt';

async function fixture(t: Parameters<Parameters<typeof test>[2]>[0], answer: Parameters<typeof fakeOpenAI>[0]) {
  const cwd = await mkdtemp(join(tmpdir(), 'embedded-agent-test-'));
  await writeFile(join(cwd, fileToDelete), 'disposable');
  const requests: ModelRequest[] = [];
  const server = await fakeOpenAI(answer, request => requests.push(request));
  t.after(async () => {
    await server.close();
    await rm(cwd, { recursive: true, force: true });
  });
  return { cwd, requests, options: { cwd, provider: 'openai-compatible' as const, model: 'fake-model', apiKey, baseUrl: server.baseUrl, loadUserConfig: false } };
}

test('runs shell and tracks usage, asks only about deletion and keeps the injected key out of shell output and events', async t => {
  const fixtureResult = await fixture(t, step => step === 0 ? {
    commands: ['printf "%s\n" "${EMBEDDED_TEST_SECRET:-no-key-in-shell}" > env.txt && cat env.txt', `rm ${fileToDelete}`],
  } : { text: `completed: ${apiKey}` });
  const { cwd, options, requests } = fixtureResult;
  const events: EmbeddedAgentEvent[] = [];
  const original = process.env.EMBEDDED_TEST_SECRET;
  process.env.EMBEDDED_TEST_SECRET = apiKey;
  t.after(() => {
    if (original === undefined) delete process.env.EMBEDDED_TEST_SECRET;
    else process.env.EMBEDDED_TEST_SECRET = original;
  });
  const proposals: string[] = [];
  const result = await createEmbeddedAgent({
    ...options,
    deleteApproval: {
      async requestApproval(proposal, context) {
        assert.equal(context.turnId, 'run-test');
        assert.equal(proposal.mode, 'targets');
        proposals.push(...proposal.targets.map(target => target.realPath));
        await access(join(cwd, fileToDelete));
        return { approved: true };
      },
    },
  }).run({ prompt: 'Inspect and clean up the workspace', runId: 'run-test', onEvent: event => events.push(event) });

  assert.equal(result.reason, 'done', JSON.stringify(events.filter(event => event.payload.type === 'error')));
  assert.equal(requests.length, 2);
  for (const { headers, body, path } of requests) {
    assert.equal(headers.authorization, `Bearer ${apiKey}`);
    assert.equal(path, '/v1/chat/completions');
    assert.equal(body.model, 'fake-model');
    assert.ok(!JSON.stringify(body).includes(apiKey));
  }
  assert.equal(proposals.length, 1);
  assert.ok(proposals[0]?.endsWith(fileToDelete));
  assert.ok(!(await readdir(cwd)).includes(fileToDelete));
  assert.equal(await readFile(join(cwd, 'env.txt'), 'utf8'), 'no-key-in-shell\n');
  assert.deepEqual(events.filter(event => event.payload.type === 'tool_use').map(event => event.payload.name), ['bash', 'bash']);
  assert.equal(events.filter(event => event.payload.type === 'tool_result').length, 2);
  assert.ok(events.some(event => event.payload.type === 'usage' &&
    (event.payload.usage as { total_tokens: number }).total_tokens === 10));
  assert.match(events.filter(event => event.payload.type === 'text_delta').map(event => event.payload.delta).join(''), /completed:/u);
  assert.ok(!JSON.stringify(events).includes(apiKey));
});

test('refuses an unattended delete, while other commands still run', async t => {
  const { cwd, options } = await fixture(t, step => step === 0 ? {
    commands: [`rm ${fileToDelete}`, 'echo ok > ordinary.txt'],
  } : { text: 'done' });
  const events: EmbeddedAgentEvent[] = [];
  const result = await createEmbeddedAgent(options).run({ prompt: 'Try these operations', onEvent: event => events.push(event) });
  assert.equal(result.reason, 'done', JSON.stringify(events.filter(event => event.payload.type === 'error')));
  assert.equal(await readFile(join(cwd, fileToDelete), 'utf8'), 'disposable');
  assert.equal(await readFile(join(cwd, 'ordinary.txt'), 'utf8'), 'ok\n');
  assert.ok(events.some(event => event.payload.type === 'tool_result' && event.payload.isError === true &&
    String(event.payload.content).includes('Nobody is watching')));
});

test('redacts credentials echoed by a failing provider from events and SDK diagnostic output', async t => {
  const { options, requests } = await fixture(t, () => ({ error: `An upstream failure echoed ${apiKey}` }));
  const events: EmbeddedAgentEvent[] = [];
  const logs: string[] = [];
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    stream.write = (chunk: Uint8Array | string) => { logs.push(String(chunk)); return true; };
    t.after(() => { stream.write = write; });
  }
  const result = await createEmbeddedAgent(options).run({ prompt: 'Diagnose this turn', onEvent: event => events.push(event) });
  assert.equal(result.reason, 'error');
  assert.equal(requests[0]?.headers.authorization, `Bearer ${apiKey}`);
  assert.ok(events.some(event => event.payload.type === 'error'));
  assert.ok(!JSON.stringify(events).includes(apiKey));
  assert.ok(!logs.join('').includes(apiKey));
});
