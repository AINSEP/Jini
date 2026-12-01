import { describe, expect, it } from 'vitest';
import { createAcpDiscoveryAdapter } from '../../model-discovery-adapters.js';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import { type AcpModelProbe } from '@jini-ai/core/contracts/agents';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { hermesAgentDef } from '../hermes/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

describe('hermesAgentDef.discoverModels', () => {
  it('delegates to detectAcpModels with the ACP handshake args for the resolved binary', async () => {
    const seen: Array<{ bin: string; args: string[]; env?: unknown; timeoutMs?: number }> = [];
    const stub: AcpModelProbe = {
      detectModels: async (required, optional = {}) => {
        const request = { ...optional, ...required };
        seen.push(request);
        return [{ id: 'grok-4.3', label: 'grok-4.3' }];
      },
    };
    const catalog = await hermesAgentDef.discoverModels({ context: { ...discoveryContext, executable: 'hermes', env: { FOO: 'bar' } } }, { deps: { ...offlineDiscoveryDeps(), acp: createAcpDiscoveryAdapter({ probe: stub }) } });
    expect(catalog.freshness).toBe('fresh');
    const models = catalog.models.map(({ id, label }) => ({ id, label }));
    expect(models).toEqual([{ id: 'grok-4.3', label: 'grok-4.3' }]);
    const offline = await hermesAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(offline.freshness).toBe('offline-fallback');
    expect(offline.models.map(({ id }) => id)).toEqual(hermesAgentDef.fallbackModels.filter(model => model.id !== DEFAULT_MODEL_OPTION.id).map(({ id }) => id));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      bin: 'hermes',
      args: ['acp', '--accept-hooks'],
      env: { FOO: 'bar' },
      timeoutMs: 15_000,
    });
  });
});

describe('hermesAgentDef.buildArgs', () => {
  it('always returns the ACP handshake argv, ignoring any input params', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = hermesAgentDef.buildArgs;
    expect(buildArgs({ prompt: 'prompt', imagePaths: ['img.png'] }, { extraAllowedDirs: ['/extra'], options: { model: 'x' }, runtimeContext: { cwd: '/a' } })).toEqual([
      'acp',
      '--accept-hooks',
    ]);
    expect(buildArgs({ prompt: '', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).toEqual(['acp', '--accept-hooks']);
  });
});

describe('hermesAgentDef shape', () => {
  it('declares the expected static metadata', () => {
    expect(hermesAgentDef.id).toBe('hermes');
    expect(hermesAgentDef.bin).toBe('hermes');
    expect(hermesAgentDef.fallbackModels).toContainEqual(DEFAULT_MODEL_OPTION);
    expect(hermesAgentDef.fallbackModels.length).toBeGreaterThan(1);
    expect(hermesAgentDef.streamFormat).toBe('acp-json-rpc');
    expect(hermesAgentDef.mcpDiscovery).toBe('mature-acp');
    expect(hermesAgentDef.externalMcpInjection).toBe('acp-merge');
  });
});
