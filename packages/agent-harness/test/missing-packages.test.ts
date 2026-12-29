import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createAgentHarness as createRootHarness } from '../src/index.js';
import { createAgentHarness, type AgentHarnessEvent } from '../src/opencode.js';

const options = { provider: 'openai' as const, model: 'fake-model', apiKey: 'fake-missing-package-key' };
const nowhere = pathToFileURL(join(tmpdir(), 'jini-no-packages', 'entry.js')).href;
let hidden: string | undefined;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const missing = hidden && (specifier === hidden || specifier.startsWith(`${hidden}/`));
    // Resolving from a directory with no node_modules gives Node's own missing-package error.
    return nextResolve(specifier, missing ? { ...context, parentURL: nowhere } : context);
  },
});

// Each case hides a package that no earlier case has resolved, so no cached resolution can answer.
for (const name of ['@opencode-ai/plugin', '@opencode-ai/sdk', 'opencode-ai']) {
  test(`a missing ${name} names the packages to install`, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-missing-test-'));
    const agent = createAgentHarness({ ...options, cwd, loadUserConfig: false });
    hidden = name;
    t.after(async () => {
      hidden = undefined;
      await agent.dispose?.();
      await rm(cwd, { recursive: true, force: true });
    });
    const events: AgentHarnessEvent[] = [];
    const result = await agent.run({ prompt: 'hello', onEvent: event => events.push(event) });
    assert.deepEqual(result, { reason: 'error' });
    assert.deepEqual(events, [{ event: 'agent', payload: { type: 'error', message:
      'The OpenCode engine (needs @opencode-ai/sdk@1.19.6, @opencode-ai/plugin@1.19.6 and opencode-ai@1.19.6) '
      + `could not load ${name}. It is not installed. Install ${name} to enable this feature.` } }]);
  });
}

test('the root entry names the engine subpath and its packages', () => {
  assert.throws(() => createRootHarness(options), {
    message: 'Import @jini-ai/agent-harness/opencode to select OpenCode, and install @opencode-ai/sdk, @opencode-ai/plugin and opencode-ai.',
  });
  assert.throws(() => createRootHarness({ ...options, engine: 'pi' }), {
    message: 'Import @jini-ai/agent-harness/pi to select Pi, and install @earendil-works/pi-ai and @earendil-works/pi-coding-agent.',
  });
});
