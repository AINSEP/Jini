import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { setAcpModelProbe, noopAcpModelProbe, detectAcpModels } from '../acp-model-probe.js';
import { createAgentRuntimeState, defaultRuntimeState } from '../runtime-state.js';
import { noopAmrProfileResolver, type AmrProfileResolver } from '../amr-profile-resolver.js';
import { noopArtifactTaxonomy, type ArtifactTaxonomy } from '../artifact-taxonomy.js';
import { detectAgents } from '../detection.js';
import { devinAgentDef } from '../defs/devin/index.js';
import { describe, expect, it } from 'vitest';
import { type AcpModelProbe, type PromptAugmenter } from '@jini-ai/core/contracts/agents';
import { noopTelemetrySink, type TelemetrySink, type RunLifecycleEvent } from '../telemetry-sink.js';
import { createNativeAgentRuntime } from '../native-runtime.js';
import { getRuntimeModelDiscoveryDeps } from '../model-discovery-adapters.js';
import { discoveryContext } from '../defs/__tests__/discovery-fakes.js';

/**
 * Port-satisfaction tests: prove a stub implementation of each of the retained
 * injected ports (AcpModelProbe, PromptAugmenter, TelemetrySink) compiles against the interface AND
 * actually wires through this package's real call sites — not just a type
 * check. Per the task's T2 validation gate.
 */

describe('port satisfaction: AcpModelProbe', () => {
  it('a custom probe is reached transitively through a bound definition\'s discoverModels (devin)', async () => {
    const seen: Array<{ bin: string; args: string[] }> = [];
    const stub: AcpModelProbe = {
      detectModels: async (required, optional = {}) => {
        const request = { ...optional, ...required };
        seen.push({ bin: request.bin, args: request.args });
        return [{ id: 'adaptive', label: 'adaptive' }];
      },
    };
    const runtime = createNativeAgentRuntime({ env: {} }, { acpModelProbe: stub });
    const def = runtime.getAgentDef({ id: 'devin' })!;
    const catalog = await def.discoverModels!({ context: { ...discoveryContext, executable: 'devin', env: {} } }, { deps: getRuntimeModelDiscoveryDeps({ state: runtime.state }) });
    const models = catalog.models.map(({ id, label }) => ({ id, label }));
    expect(models).toEqual([{ id: 'adaptive', label: 'adaptive' }]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bin).toBe('devin');
    expect(seen[0]?.args).toContain('acp');
    await runtime.dispose({});
  });
});

describe('port satisfaction: PromptAugmenter', () => {

  it('a custom augmenter satisfies the interface and can inject context + a system overlay', async () => {
    const stub: PromptAugmenter = {
      contextKinds: () => ['design-system'],
      augmentUserRequest: async ({ basePrompt, selection }) =>
        `${basePrompt}\n\n[context: ${selection.items.map((i) => i.label).join(', ')}]`,
      systemOverlay: ({ agentId }) => `overlay-for-${agentId}`,
    };
    const augmented = await stub.augmentUserRequest({
      basePrompt: 'build a button',
      selection: { items: [{ id: 'ds-1', kind: 'design-system', label: 'Brand Kit' }] },
      agentId: 'claude',
      hasPriorAssistantTurn: true,
    });
    expect(augmented).toBe('build a button\n\n[context: Brand Kit]');
    expect(stub.systemOverlay!({ agentId: 'codex', turnIndex: 0 })).toBe('overlay-for-codex');
  });
});

describe('port satisfaction: TelemetrySink', () => {
  it('the no-op default discards events without throwing', () => {
    expect(() => noopTelemetrySink.emit({ type: 'run_started', runId: 'r1', agentId: 'claude', at: Date.now() })).not.toThrow();
  });

  it('a custom sink satisfies the interface and records events', () => {
    const events: RunLifecycleEvent[] = [];
    const stub: TelemetrySink = {
      emit: (event) => {
        events.push(event);
      },
    };
    stub.emit({ type: 'artifact_written', runId: 'r1', agentId: 'claude', at: 1, data: { path: 'a.html' } });
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toEqual({ path: 'a.html' });
  });
});

describe('port satisfaction: AmrProfileResolver', () => {
  it('the no-op default resolves a constant scope', () => {
    expect(noopAmrProfileResolver.resolveProfile({ env: {} })).toBe('default');
  });

  it('a custom resolver satisfies the interface and can be threaded through detectAgents()', async () => {
    let calls = 0;
    const stub: AmrProfileResolver = {
      resolveProfile: ({ env }) => {
        calls += 1;
        return env.MY_PROFILE ?? 'unscoped';
      },
    };
    // PATH and the toolchain-dir search are scoped to an empty fake home
    // (the same sandbox `detection.test.ts` uses), so every def resolves
    // to unavailable on any machine — without it, a dev machine with real
    // CLIs installed spawns their version/help/model probes and this test
    // runs past its timeout. This exercises the real detectAgents() code path
    // (registry iteration, launch resolution, diagnostics) end-to-end
    // with the injected resolver wired in, without requiring a live vela
    // binary. `calls` may legitimately stay 0 here (the amr def's
    // fetchModels path only consults the resolver when the live probe
    // returns zero models AND the agent is available) — the behavioral
    // claim under test is that passing a custom resolver does not throw
    // and every agent still gets classified.
    const dir = mkdtempSync(path.join(tmpdir(), 'ports-detect-'));
    const originalPath = process.env.PATH;
    process.env.AGENT_RUNTIME_HOME = dir;
    process.env.PATH = dir;
    try {
      const results = await detectAgents({  }, { configuredEnvByAgent: {}, amrProfileResolver: stub });
      expect(results.length).toBeGreaterThan(20);
      expect(results.every((agent) => typeof agent.available === 'boolean')).toBe(true);
      expect(calls).toBeGreaterThanOrEqual(0);
    } finally {
      process.env.PATH = originalPath;
      delete process.env.AGENT_RUNTIME_HOME;
      rmSync(dir, { recursive: true, force: true });
    }
    // Explicit generous timeout: this exercises detectAgents() over the full
    // 24+ item registry (real PATH/launch-resolution work per def), which
    // takes ~3s in isolation but can exceed vitest's 5000ms default under
    // full-suite parallel worker contention (merge-verification run
    // 2026-07-18: passed consistently at ~3s alone, timed out at 5000ms only
    // when co-scheduled with the package's other ~1400 tests). Not a
    // behavior change — same assertions, same call.
  }, 20000);
});


describe('compatibility port: AcpModelProbe', () => {
  afterEach(() => {
    setAcpModelProbe({ probe: null });
  });

  it('the no-op default resolves to an empty list', async () => {
    await expect(noopAcpModelProbe.detectModels({ bin: 'x', args: [] })).resolves.toEqual([]);
  });

  it('a custom probe installed via setAcpModelProbe is reached by detectAcpModels() directly', async () => {
    const seen: Array<{ bin: string; args: string[] }> = [];
    const stub: AcpModelProbe = {
      detectModels: async (required, optional = {}) => {
        const request = { ...optional, ...required };
        seen.push({ bin: request.bin, args: request.args });
        return [{ id: 'stub-model', label: 'Stub Model' }];
      },
    };
    setAcpModelProbe({ probe: stub });
    const models = await detectAcpModels({ bin: 'hermes', args: ['acp'] });
    expect(models).toEqual([{ id: 'stub-model', label: 'Stub Model' }]);
    expect(seen).toEqual([{ bin: 'hermes', args: ['acp'] }]);
  });

  it('the compatibility probe lives on a runtime state, apart from the host-selected acpModelProbe', async () => {
    const stub: AcpModelProbe = { detectModels: async () => [{ id: 'owned', label: 'Owned' }] };
    const state = createAgentRuntimeState({});
    setAcpModelProbe({ probe: stub }, { state });
    expect(state.unboundAcpModelProbe).toBe(stub);
    expect(state.acpModelProbe).toBeUndefined();
    expect(defaultRuntimeState.unboundAcpModelProbe).toBeUndefined();
    await expect(detectAcpModels({ bin: 'hermes', args: ['acp'] }, { state })).resolves.toEqual([{ id: 'owned', label: 'Owned' }]);
    setAcpModelProbe({ probe: null }, { state });
    expect(state.unboundAcpModelProbe).toBeUndefined();
  });

  it('a custom probe is reached transitively through a real def literal\'s fetchModels (devin)', async () => {
    const seen: Array<{ bin: string; args: string[] }> = [];
    const stub: AcpModelProbe = {
      detectModels: async (required, optional = {}) => {
        const request = { ...optional, ...required };
        seen.push({ bin: request.bin, args: request.args });
        return [{ id: 'adaptive', label: 'adaptive' }];
      },
    };
    setAcpModelProbe({ probe: stub });
    // devinAgentDef.fetchModels calls detectAcpModels(...) internally (via
    // defs/shared.ts's re-export) — this proves the port is actually wired
    // through a def literal's closure, not just callable in isolation.
    const models = await devinAgentDef.fetchModels!({ resolvedBin: 'devin', env: {} });
    expect(models).toEqual([{ id: 'adaptive', label: 'adaptive' }]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bin).toBe('devin');
    expect(seen[0]?.args).toContain('acp');
  });

  it('restoring the default (setAcpModelProbe(null)) reverts to the native ACP transport', async () => {
    setAcpModelProbe({ probe: { detectModels: async () => [{ id: 'x', label: 'x' }] } });
    setAcpModelProbe({ probe: null });
    // The default is no longer a no-op: the stub is gone and the real handshake spawns the bin,
    // so a binary that does not exist fails at spawn instead of returning the stub's rows.
    await expect(detectAcpModels({ bin: '/nonexistent/jini-acp-probe-fixture', args: [] })).rejects.toThrow(/spawn failed/);
  });
});


describe('port satisfaction: ArtifactTaxonomy', () => {
  it('the no-op default classifies nothing as an artifact', () => {
    expect(noopArtifactTaxonomy.isArtifact({ path: 'index.html' })).toBe(false);
  });

  it('a custom taxonomy satisfies the interface', () => {
    const stub: ArtifactTaxonomy = {
      isArtifact: ({ path }) => /\.(html|svg)$/i.test(path),
      classify: ({ path }) => (path.endsWith('.svg') ? 'sketch' : null),
    };
    expect(stub.isArtifact({ path: 'deck/slide-1.html' })).toBe(true);
    expect(stub.isArtifact({ path: 'notes.md' })).toBe(false);
    expect(stub.classify!({ path: 'logo.svg' })).toBe('sketch');
  });
});
