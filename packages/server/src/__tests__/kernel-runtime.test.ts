/** The shipped kernel composition owns runtime state and uses it for real executor argument binding. */
import { expect, it } from 'vitest';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { createJiniKernelBase } from '../kernel-base.js';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentRuntimeBindings, createNativeAgentRuntime } from '@jini-ai/agent-runtime';
import type { AgentRuntimePort } from '@jini-ai/daemon/ports/agent-runtime';
import { createLocalNodeDaemon } from '../create-local-node-daemon.js';
import { createSpawnPort, nodeCommandShell, type SpawnFunction } from '@jini-ai/node-adapters/process';
import { hostEgressPorts } from './fixtures/host-egress-ports.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';

it('gives each kernel a separate state, shares it with its executor, and clears it on close', async () => {
  const def = getAgentDef({ id: 'codex' })!;
  const makeBase = () => {
    const captured: string[][] = [];
    return { captured, boot: createJiniKernelBase({ osPorts: nodeOsPorts, storage: { kind: 'memory' }, agentExecutor: {
      hostEnv: { PATH: '/fake/bin' }, codexDisablePlugins: true,
      bindAgentRuntime: ({ runtime }) => {
        const bound = createAgentRuntimeBindings({ runtime }) satisfies AgentRuntimePort;
        return { ...bound,
          // This host shows no delete card and the test reads argv bytes, which the user's waiver would change.
          // It runs as a CLI that cannot hold deletes; approval-cards.test.ts covers the refusal.
          strategies: { ...bound.strategies, for: required => {
            const strategies = bound.strategies.for(required);
            if (!strategies.liveChatWire) return strategies;
            const { nativeDeleteApproval: _held, ...liveChatWire } = strategies.liveChatWire;
            return { ...strategies, liveChatWire };
          } },
          // The runtime's own `bind` closes the definition over this kernel's state: that is how `hostFlag` reaches `buildArgs`.
          // The fixture captures argv without starting a real CLI or loading MCP configuration.
          defs: { ...bound.defs, get: () => bound.defs.bind({ def: { ...def, mcpIsolation: 'no-client', buildArgs: (_required, { options } = {}) =>
            options?.capabilities?.hostFlag ? ['--host-flag'] : [] } }), ensureCapabilities: async () => {} },
          launch: { ...bound.launch, resolve: () => ({ selectedPath: '/fake/cli', pathResolvedPath: '/fake/cli', configuredOverridePath: null,
            launchPath: '/fake/cli', launchKind: 'selected', childPathPrepend: [], diagnostic: null }), applyEnv: ({ env }) => env },
          models: { ...bound.models, resolveForLaunch: async () => ({ model: 'fixture-model',
            resolution: { status: 'resolved', id: 'fixture-model', source: 'rpc', resolvedAt: '2026-10-13T00:00:00.000Z', launchFingerprint: 'fixture' },
            catalog: { models: [{ id: 'fixture-model', label: 'fixture-model', identityKind: 'concrete' }], source: 'rpc', freshness: 'fresh', fetchedAt: '2026-10-13T00:00:00.000Z', expiresAt: '2026-10-13T01:00:00.000Z', coverage: 'account', launchFingerprint: 'fixture', diagnostics: [] },
          }) } };
      },
      runtime: {
        ...nodeOsPorts,
        spawn: createSpawnPort({ spawn: ((_command: string, argv: readonly string[]) => { captured.push([...argv]); throw new Error('fixture spawn stop'); }) as SpawnFunction }),
        commandShell: nodeCommandShell({ env: {} }),
      },
    } }) };
  };
  const aFixture = makeBase(); const bFixture = makeBase();
  const a = await aFixture.boot; const b = await bFixture.boot;
  try {
    expect(a.agentRuntime.state).not.toBe(b.agentRuntime.state);
    a.agentRuntime.state.capabilities.set('codex', { hostFlag: true });
    b.agentRuntime.state.capabilities.set('codex', { hostFlag: false });
    const aRun = await a.lifecycle.start({ contextRef: 'kernel-a' });
    const bRun = await b.lifecycle.start({ contextRef: 'kernel-b' });
    const fixtureRun = { agentId: 'codex', prompt: 'question', cwd: '/work' };
    const runA = a.agentExecutor.run({ ...fixtureRun, runId: aRun.run.id });
    await expect(runA).rejects.toThrow('fixture spawn stop');
    await expect(runA).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
    const runB = b.agentExecutor.run({ ...fixtureRun, runId: bRun.run.id });
    await expect(runB).rejects.toThrow('fixture spawn stop');
    await expect(runB).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
    // Codex runs also carry the runtime's built-in abilities as developer instructions.
    const abilities = ['-c', 'developer_instructions="Built-in abilities of this runtime: imageGeneration, webSearch, fileWrite, shell. Prefer these before paid provider tools when they fit and the current permissions allow them."'];
    expect(aFixture.captured).toEqual([['--host-flag', ...abilities]]);
    expect(bFixture.captured).toEqual([abilities]);
    await a.close();
    expect(a.agentRuntime.state.capabilities.size).toBe(0);
    expect(b.agentRuntime.state.capabilities.get('codex')).toEqual({ hostFlag: false });
  } finally { await Promise.all([a.close(), b.close()]); }
});


it('forwards explicit executor options through the local preset and disposes its supplied state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jini-runtime-preset-'));
  const env = { PATH: '/fake/bin', JINI_DISABLE_API_AUTH: '1' };
  let lookups = 0;
  const runtime = createNativeAgentRuntime({ env });
  runtime.state.capabilities.set('owned', { feature: true });
  const daemon = await createLocalNodeDaemon({ ...hostEgressPorts, osPorts: nodeOsPorts, dataDir: dir, packs: [], discoveryFile: false, env,
    open: (file, settings = {}) => new Database(file, settings),
    agentExecutor: { runtimeState: runtime.state, bindAgentRuntime: ({ runtime: native }) => {
      const bound = createAgentRuntimeBindings({ runtime: native }) satisfies AgentRuntimePort;
      return { ...bound, defs: { ...bound.defs, get: (required) => { lookups++; return bound.defs.get(required); } } };
    } },
    resolveRunInput: () => ({ agentId: 'host-only-fixture', prompt: 'question', cwd: '/work' }),
  });
  try {
    const response = await fetch(`${daemon.url}/api/runs`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contextRef: 'preset-owned-runtime', agentId: 'host-only-fixture' }),
    });
    // The default run handler waits for the real executor's pre-spawn failure; no process launches.
    await response.text();
    expect(lookups).toBe(1);
    await daemon.stop();
    expect(runtime.state.capabilities.size).toBe(0);
  } finally {
    await daemon.stop();
    await runtime.dispose({});
    rmSync(dir, { recursive: true, force: true });
  }
});
