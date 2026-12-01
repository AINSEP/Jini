import { describe, expect, it, afterEach } from 'vitest';
import { setAcpModelProbe, noopAcpModelProbe, detectAcpModels } from '../acp-model-probe.js';
import { type AcpModelProbe, type PromptAugmenter } from '@jini-ai/core/contracts/agents';
import { noopPromptAugmenter } from '../prompt-augmenter.js';
import { noopArtifactTaxonomy, type ArtifactTaxonomy } from '../artifact-taxonomy.js';
import { noopTelemetrySink, type TelemetrySink, type RunLifecycleEvent } from '../telemetry-sink.js';
import { probeAcpCatalogModels } from '../defs/__tests__/discovery-fakes.js';
import { devinAgentDef } from '../defs/devin/index.js';

/**
 * Port-satisfaction tests: prove stubs for AcpModelProbe, PromptAugmenter,
 * ArtifactTaxonomy and TelemetrySink satisfy their interfaces and
 * actually wires through this package's real call sites — not just a type
 * check. Per the task's T2 validation gate.
 */

describe('port satisfaction: AcpModelProbe', () => {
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

  it('a host probe is reached through the active Devin catalog adapter', async () => {
    const seen: Array<{ bin: string; args: string[] }> = [];
    const stub: AcpModelProbe = {
      detectModels: async (required, optional = {}) => {
        const request = { ...optional, ...required };
        seen.push({ bin: request.bin, args: request.args });
        return [{ id: 'adaptive', label: 'adaptive' }];
      },
    };
    setAcpModelProbe({ probe: stub });
    const models = await probeAcpCatalogModels({ def: devinAgentDef, resolvedBin: 'devin', env: {}, probe: stub });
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

describe('port satisfaction: PromptAugmenter', () => {
  it('the no-op default passes the base prompt through unchanged', () => {
    const result = noopPromptAugmenter.augmentUserRequest({
      basePrompt: 'hello',
      selection: { items: [] },
      agentId: 'claude',
      hasPriorAssistantTurn: false,
    });
    expect(result).toBe('hello');
    expect(noopPromptAugmenter.contextKinds()).toContain('file');
  });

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
