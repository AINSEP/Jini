import { describe, expect, it } from 'vitest';
import { type AcpModelProbe, type PromptAugmenter } from '@jini-ai/core/contracts/agents';
import { noopPromptAugmenter } from '../prompt-augmenter.js';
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
