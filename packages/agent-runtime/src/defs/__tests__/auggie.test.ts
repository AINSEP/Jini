import { describe, expect, it } from 'vitest';
import { createAcpDiscoveryAdapter } from '../../model-discovery-adapters.js';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import { type AcpModelProbe } from '@jini-ai/core/contracts/agents';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { getAgentDef } from '../../registry.js';
import { auggieAgentDef } from '../auggie/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

describe('auggieAgentDef.discoverModels', () => {
  it('uses the active catalog adapter with the ACP handshake args for the resolved binary', async () => {
    const seen: Array<{ bin: string; args: string[] }> = [];
    const stub: AcpModelProbe = {
      detectModels: async (required, optional = {}) => {
        const request = { ...optional, ...required };
        seen.push({ bin: request.bin, args: request.args });
        return [{ id: 'x', label: 'x' }];
      },
    };
    const deps = { ...offlineDiscoveryDeps(), acp: createAcpDiscoveryAdapter({ probe: stub }) };
    const catalog = await auggieAgentDef.discoverModels({ context: { ...discoveryContext, executable: 'auggie' } }, { deps });
    expect(catalog.models).toEqual([{ id: 'x', label: 'x', identityKind: 'concrete' }]);
    expect(seen).toEqual([{ bin: 'auggie', args: ['--acp'] }]);
  });
});

describe('auggieAgentDef.buildArgs', () => {
  it('always returns the ACP argv, ignoring any input params', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = auggieAgentDef.buildArgs;
    expect(buildArgs({ prompt: 'prompt', imagePaths: ['img.png'] }, { extraAllowedDirs: ['/extra'], options: { model: 'x', permissionMode: 'restricted' }, runtimeContext: { cwd: '/a' } })).toEqual(['--acp']);
  });
});

describe('auggieAgentDef shape', () => {
  it('declares the expected static metadata', () => {
    expect(auggieAgentDef.id).toBe('auggie');
    expect(auggieAgentDef.bin).toBe('auggie');
    expect(auggieAgentDef.versionArgs).toEqual(['--version']);
    expect(auggieAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
    expect(auggieAgentDef.streamFormat).toBe('acp-json-rpc');
    expect(auggieAgentDef.externalMcpInjection).toBe('acp-merge');
    expect(auggieAgentDef.imageDelivery).toBe('native');
  });

  it('is registered in the built-in catalog', () => {
    expect(getAgentDef({ id: 'auggie' })).toBe(auggieAgentDef);
  });
});
