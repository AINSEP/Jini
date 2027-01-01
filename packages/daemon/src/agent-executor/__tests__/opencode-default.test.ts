import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { opencodeAgentDef, opencodeAcpAgentDef } from '@jini-ai/agent-runtime';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createAgentExecutor } from '../index.js';
import type { AgentExecutorRunInput } from '../contracts.js';
import { agentRuntimeFixture, runtimeFixture } from './runtime-fixture.js';
import { scriptedOpenCode } from './opencode-scripted-child.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

const free = 'opencode/big-pickle';
const paid = 'provider/paid';
const launch = { selectedPath: '/fake', pathResolvedPath: '/fake', configuredOverridePath: null,
  launchPath: '/fake', launchKind: 'selected' as const, childPathPrepend: [], diagnostic: null };

async function runFake(base: RuntimeAgentDef, input: Partial<AgentExecutorRunInput>, {
  models = [paid, free], openCodeDefaultModel, controls = true, delegate = false,
}: { delegate?: boolean; models?: string[]; openCodeDefaultModel?: string; controls?: boolean | 'ignore' | 'reject' } = {}) {
  const cli = scriptedOpenCode({ controls });
  const def: RuntimeAgentDef = { ...base, async discoverModels() {
    return { models: models.map(id => ({ id, label: id, identityKind: 'concrete' })),
      source: 'cli', freshness: 'fresh', coverage: 'account', diagnostics: [],
      fetchedAt: '', expiresAt: '', launchFingerprint: 'fixture', defaultSelectionId: paid };
  } };
  const agentRuntime = agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => launch,
    applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {} }, { env: {} });
  if (delegate) {
    const original = agentRuntime.models;
    Object.assign(agentRuntime, { models: { ...original, resolveForLaunch: async () => ({
      model: 'default', resolution: { status: 'unresolved', reason: 'No list' },
    }) } });
  }
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const executor = createAgentExecutor({ lifecycle, agentRuntime, hostEnv: {},
    runtime: runtimeFixture({ spawn: cli.spawn as unknown as typeof import('node:child_process').spawn }) },
  { readAgentBehavior: readWaivedDeleteCard, ...(openCodeDefaultModel ? { openCodeDefaultModel } : {}) });
  const { run } = await lifecycle.start({ contextRef: 'fixture' });
  const runId = run.id;
  const failure = await executor.run({ runId, agentId: def.id, prompt: 'hello', cwd: tmpdir() },
    { cliParity: true, ...input }).catch((error: Error) => error.message);
  await lifecycle.waitForTerminal({ runId });
  const events: RunProtocolEvent[] = [];
  await lifecycle.stream({ runId, onEvent: event => events.push(event) });
  const facts = events.flatMap(event => event.kind === 'agent' ? [event.payload] : []);
  return { cli, failure, facts, events };
}

for (const def of [opencodeAgentDef, opencodeAcpAgentDef]) {
  it(def.id + ' pins a free default even in CLI parity and saves the model', async () => {
    const { cli, failure, facts } = await runFake(def, { model: 'default' });
    expect(failure).toBeUndefined();
    expect(cli.turns[0]?.model).toBe(free);
    expect(facts).toContainEqual(expect.objectContaining({ label: 'starting_model', model: free }));
    expect(facts).toContainEqual(expect.objectContaining({ label: 'observed_model', model: free }));
  });
  it(def.id + ' stops a legacy resolver from delegating the default to the CLI', async () => {
    const { cli, failure } = await runFake(def, {}, { delegate: true });
    expect(failure).toMatch(/no free.*model.*pick/i);
    expect(cli.environments).toHaveLength(0);
  });
  it(def.id + ' refuses before spawn when the live list only has paid models', async () => {
    const { cli, failure } = await runFake(def, {}, { models: [paid] });
    expect(failure).toMatch(/no free.*model.*pick/i);
    expect(cli.environments).toHaveLength(0);
  });
  it(def.id + ' sends the selected model on resume and honors a host default', async () => {
    const resumeSessionId = 'ses_fixture';
    for (const [input, expected] of [[{ resumedModelId: paid }, paid], [{ resumedModelId: 'default' }, free],
      [{ model: paid, resumedModelId: free }, paid]] as const) {
      const { cli, failure } = await runFake(def, { ...input, resumeSessionId });
      expect(failure).toBeUndefined();
      expect(cli.turns[0]).toMatchObject({ session: 'load', sessionId: resumeSessionId, model: expected });
    }
    expect((await runFake(def, {}, { openCodeDefaultModel: paid })).cli.turns[0]?.model).toBe(paid);
  });
}

it.each([false, 'ignore', 'reject'] as const)('does not prompt when ACP cannot apply a free model (%s)', async controls => {
  const { cli, events } = await runFake(opencodeAcpAgentDef, { resumeSessionId: 'ses_fixture' }, { controls });
  expect(cli.turns).toHaveLength(0);
  expect(events.some(event => event.kind === 'error')).toBe(true);
});
