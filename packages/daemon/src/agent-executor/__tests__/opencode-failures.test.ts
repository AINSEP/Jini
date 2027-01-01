import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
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

async function runFake(base: RuntimeAgentDef, input: Partial<AgentExecutorRunInput>, fault: NonNullable<NonNullable<Parameters<typeof scriptedOpenCode>[0]>['fault']>, atPrompt = false) {
  let probes = 0;
  const cli = scriptedOpenCode(atPrompt ? { promptFault: fault } : { fault });
  const def: RuntimeAgentDef = { ...base, async discoverModels() {
    const models = ++probes === 1 ? [paid, gone] : [paid, free];
    return { models: models.map(id => ({ id, label: id, identityKind: 'concrete' })),
      source: 'cli', freshness: 'fresh', coverage: 'account', diagnostics: [],
      fetchedAt: '', expiresAt: '', launchFingerprint: 'fixture', defaultSelectionId: paid };
  } };
  const agentRuntime = agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => launch,
    applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {} }, { env: {} });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const executor = createAgentExecutor({ lifecycle, agentRuntime, hostEnv: {},
    runtime: runtimeFixture({ spawn: cli.spawn as unknown as typeof import('node:child_process').spawn }) },
  { readAgentBehavior: readWaivedDeleteCard });
  const { run } = await lifecycle.start({ contextRef: 'fixture' });
  const runId = run.id;
  const failure = await executor.run({ runId, agentId: def.id, prompt: 'hello', cwd: tmpdir() },
    { cliParity: true, ...input }).catch((error: Error) => error.message);
  const terminal = await lifecycle.waitForTerminal({ runId });
  const events: RunProtocolEvent[] = [];
  await lifecycle.stream({ runId, onEvent: event => events.push(event) });
  const facts = events.flatMap(event => event.kind === 'agent' ? [event.payload] : []);
  return { cli, failure, facts, events, terminal, probes };
}

const gone = 'opencode/beam-free';
for (const def of [opencodeAgentDef, opencodeAcpAgentDef]) {
  it(def.id + ' lets a short retry finish without surfacing a quota error', async () => {
    const result = await runFake(def, {}, child => {
      child.diagnostics.write('ERROR message="stream error" providerID=opencode modelID=beam-free small=false error.error="Too many requests"\nINFO message=retry\n');
      return false;
    });
    expect(JSON.stringify(result.terminal)).toContain('succeeded');
    expect(result.events.some(e => e.kind === 'error')).toBe(false);
  });
  it(def.id + ' stops a first-turn quota stall from its own diagnostic pipe', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    let stopped = false;
    try {
      const result = await runFake(def, {}, child => {
        const kill = child.kill;
        child.kill = () => { stopped = true; return kill(); };
        child.diagnostics.write('ERROR message="stream error" providerID=opencode modelID=beam-free small=false agent=build mode=primary error.error="AI_APICallError: Free usage limit reached. private-tail"\n');
        setImmediate(async () => { await vi.advanceTimersByTimeAsync(14000); child.exit(1); });
        return true;
      });
      expect(stopped).toBe(true);
      expect(JSON.stringify(result.events)).toMatch(/Free usage limit reached.*beam-free.*another model.*key.*reset/i);
      expect(JSON.stringify(result.events)).not.toContain('private-tail');
      expect(JSON.stringify(result.terminal)).toContain('failed');
      expect(result.cli.environments).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
}
for (const def of [opencodeAgentDef, opencodeAcpAgentDef]) {
  for (const picked of [false, true]) {
    it(def.id + ' refreshes on local rejection and retries only Default (picked ' + picked + ')', async () => {
      const result = await runFake(def, picked ? { model: gone } : {}, (child, model, id) => {
        if (model !== gone) return false;
        const message = 'model not found: ' + model;
        if (id !== undefined) child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message } }) + '\n');
        else { child.diagnostics.write('Error: ' + message + '\n'); child.exit(1); }
        return true;
      });
      expect(result.probes).toBeGreaterThan(1);
      expect(result.cli.turns.map(t => t.model)).toEqual(picked ? [] : [free]);
      if (picked) expect(JSON.stringify(result.events)).toMatch(/beam-free.*choose/i);
      else {
        expect(result.events.some(e => e.kind === 'error')).toBe(false);
        expect(JSON.stringify(result.terminal)).toContain('succeeded');
      }
    });
  }
}


it.each(['provider', 'tool', 'twice'])('limits a CLI retry after %s', async activity => {
  const result = await runFake(opencodeAgentDef, {}, (child, model) => {
    if (activity === 'provider') child.diagnostics.write('INFO message=stream providerID=opencode modelID=beam-free small=false\n');
    if (activity === 'tool') child.stdout.write('{"type":"tool_use","part":{"type":"tool","tool":"example"}}\n');
    child.diagnostics.write('Error: model not found: ' + model + '\n');
    child.exit(1);
    return true;
  });
  expect(result.cli.environments).toHaveLength(activity === 'twice' ? 2 : 1);
  expect(result.probes).toBeGreaterThan(1);
  expect(result.terminal.state).toBe('failed');
});

it('revalidates a recorded automatic choice on resume', async () => {
  const saved = { resumeSessionId: 'ses_saved', resumedModelId: 'opencode/retired-free', resumedModelWasDefault: true };
  const result = await runFake(opencodeAgentDef, saved, () => false);
  expect(result.cli.turns[0]).toMatchObject({ session: 'load', model: gone });
});

it('refreshes after a missing model reply to an ACP prompt without repeating the prompt', async () => {
  const result = await runFake(opencodeAcpAgentDef, {}, (child, model, id) => {
    child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'model not found: ' + model } }) + '\n');
    return true;
  }, true);
  expect(result.probes).toBeGreaterThan(1);
  expect(result.cli.environments).toHaveLength(1);
  expect(result.terminal.state).toBe('failed');
  expect(JSON.stringify(result.events)).toMatch(/beam-free.*choose/i);
});

it('keeps case-sensitive model identity when the CLI capitalizes the refusal', async () => {
  const result = await runFake(opencodeAgentDef, {}, (child, model) => {
    if (model !== gone) return false;
    child.diagnostics.write('Error: Model not found: ' + model + '\n');
    child.exit(1);
    return true;
  });
  expect(result.cli.turns.map(turn => turn.model)).toEqual([free]);
});

it('asks for another choice if discovery already knows the picked model is gone', async () => {
  const result = await runFake(opencodeAgentDef, { model: 'opencode/removed-free' }, () => false);
  expect(result.cli.environments).toHaveLength(0);
  expect(result.failure).toMatch(/removed-free.*choose/i);
});
