import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentHarness } from '../src/opencode.js';
import type { AgentHarnessOptions } from '../src/contracts.js';

// The launcher passes "serve" first, which Node runs as a script. It records itself and never becomes ready.
const neverReady = `
  require('node:fs').writeFileSync('child.tmp', JSON.stringify({ pid: process.pid, env: process.env }));
  require('node:fs').renameSync('child.tmp', 'child.json');
  setInterval(() => {}, 1000);
`;

async function startingEngine(t: TestContext, options: Partial<AgentHarnessOptions> = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-startup-test-'));
  await writeFile(join(cwd, 'serve'), neverReady);
  const agent = createAgentHarness({ cwd, provider: 'openai-compatible', model: 'fake-model', apiKey: 'fake-key-for-startup-tests',
    baseUrl: 'http://127.0.0.1:9/v1', loadUserConfig: false, openCodeBinaryPath: process.execPath, ...options });
  const stop = new AbortController();
  const turn = agent.run({ prompt: 'Hello', signal: stop.signal });
  let child: { pid: number; env: Record<string, string> } | undefined;
  t.after(async () => {
    if (child && alive(child.pid)) process.kill(child.pid, 'SIGKILL');
    await agent.dispose?.();
    await rm(cwd, { recursive: true, force: true });
  });
  const file = join(cwd, 'child.json');
  while (!existsSync(file)) await delay(20);
  child = JSON.parse(await readFile(file, 'utf8')) as NonNullable<typeof child>;
  return { agent, turn, stop, child };
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

for (const [name, end] of [
  ['Stop', async ({ stop }: Awaited<ReturnType<typeof startingEngine>>) => stop.abort()],
  ['dispose', async ({ agent }: Awaited<ReturnType<typeof startingEngine>>) => agent.dispose?.()],
] as const) {
  test(`${name} ends a turn whose engine is still starting`, { timeout: 15_000 }, async t => {
    const starting = await startingEngine(t);
    await end(starting);
    assert.deepEqual(await starting.turn, { reason: 'cancelled' });
    assert.equal(alive(starting.child.pid), false);
    assert.equal(existsSync(starting.child.env.OPENCODE_TEST_HOME!), false);
  });
}

test('an explicit environment replaces the host process environment for the engine', { timeout: 15_000 }, async t => {
  process.env.AGENT_HARNESS_AMBIENT = 'ambient';
  t.after(() => { delete process.env.AGENT_HARNESS_AMBIENT; });
  const { child, stop, turn } = await startingEngine(t, { env: { AGENT_HARNESS_EXPLICIT: 'explicit' } });
  stop.abort();
  await turn;
  assert.equal(child.env.AGENT_HARNESS_EXPLICIT, 'explicit');
  assert.equal(child.env.AGENT_HARNESS_AMBIENT, undefined);
});
