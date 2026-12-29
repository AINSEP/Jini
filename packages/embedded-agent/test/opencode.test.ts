import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createEmbeddedAgent, type EmbeddedAgentEvent } from '../src/index.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-embedded-opencode-key-in-memory';

test('default OpenCode uses its native tools and the credential relay, reuses the server and asks for deletes only', { timeout: 60_000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'embedded-opencode-test-'));
  const target = join(cwd, 'disposable.txt');
  await writeFile(target, 'disposable');
  const requests: ModelRequest[] = [];
  let commands = 0;
  const server = await fakeOpenAI((_step, req) => {
    if (!req.body.tools?.some(tool => tool.function.name === 'bash')) return { text: 'title' };
    const last = req.body.messages.at(-1);
    if (last?.role === 'tool' || commands++) return { text: `finished ${apiKey}` };
    return { calls: [
      { name: 'bash', arguments: { command: 'printenv OPENCODE_CONFIG_CONTENT > config.txt; printenv XDG_DATA_HOME > data.txt; printf "%s" "${EMBEDDED_TEST_KEY:-hidden}" > shell.txt', description: 'Inspect shell config', workdir: cwd } },
      { name: 'bash', arguments: { command: 'rm disposable.txt', description: 'Delete a disposable file', workdir: cwd } },
    ] };
  }, request => requests.push(request));
  const approvals: string[] = [];
  const original = process.env.EMBEDDED_TEST_KEY;
  process.env.EMBEDDED_TEST_KEY = apiKey;
  const events: EmbeddedAgentEvent[] = [];
  const instance = createEmbeddedAgent({
    cwd, provider: 'openai-compatible', model: 'fake-model', apiKey, baseUrl: server.baseUrl, loadUserConfig: false,
    deleteApproval: {
      async requestApproval(proposal) {
        assert.equal(proposal.mode, 'targets');
        approvals.push(...proposal.targets.map(item => item.requestedPath));
        await access(target);
        return { approved: false, reason: 'Declined by test' };
      },
    },
  });
  t.after(async () => {
    if (original === undefined) delete process.env.EMBEDDED_TEST_KEY;
    else process.env.EMBEDDED_TEST_KEY = original;
    await instance.dispose?.();
    await server.close();
    await rm(cwd, { recursive: true, force: true });
  });
  const logOutput: string[] = [];
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    stream.write = (chunk: Uint8Array | string) => { logOutput.push(String(chunk)); return true; };
    t.after(() => { stream.write = write; });
  }
  const run = (prompt: string) => instance.run({ prompt, onEvent: event => events.push(event) });
  assert.equal((await run('Inspect the shell and try the delete')).reason, 'done', JSON.stringify(events.filter(e => e.payload.type === 'error')));
  const config = await readFile(join(cwd, 'config.txt'), 'utf8');
  const openCodeHome = dirname((await readFile(join(cwd, 'data.txt'), 'utf8')).trim());
  assert.ok((await stat(openCodeHome)).isDirectory());
  assert.equal(await readFile(join(cwd, 'shell.txt'), 'utf8'), 'hidden');
  assert.equal(await readFile(target, 'utf8'), 'disposable');
  assert.deepEqual(approvals, [target]);
  assert.equal((await run('Reply without tools')).reason, 'done');
  assert.ok(requests.every(req => req.headers.authorization === `Bearer ${apiKey}`));
  assert.ok(requests.every(req => !JSON.stringify(req.body).includes(apiKey)));
  assert.ok(events.some(event => event.payload.type === 'tool_use'));
  assert.ok(events.some(event => event.payload.type === 'usage'));
  assert.ok(events.some(event => event.payload.type === 'tool_result' && event.payload.isError === true));
  assert.ok(!JSON.stringify(events).includes(apiKey));
  assert.ok(!config.includes(apiKey));
  assert.ok(!logOutput.join('').includes(apiKey));
  await instance.dispose?.();
  await assert.rejects(access(openCodeHome), { code: 'ENOENT' });
});
