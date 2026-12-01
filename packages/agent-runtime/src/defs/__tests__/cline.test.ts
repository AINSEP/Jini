import { describe, expect, it } from 'vitest';
import { createAcpDiscoveryAdapter } from '../../model-discovery-adapters.js';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import { type AcpModelProbe } from '@jini-ai/core/contracts/agents';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { getAgentDef } from '../../registry.js';
import { clineAgentDef } from '../cline/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

describe('clineAgentDef.discoverModels', () => {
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
    const catalog = await clineAgentDef.discoverModels({ context: { ...discoveryContext, executable: 'cline' } }, { deps });
    expect(catalog.models).toEqual([{ id: 'x', label: 'x', identityKind: 'concrete' }]);
    expect(seen).toEqual([{ bin: 'cline', args: ['--acp'] }]);
  });
});

describe('clineAgentDef.buildArgs', () => {
  it('always returns the ACP argv, ignoring any input params', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = clineAgentDef.buildArgs;
    expect(buildArgs({ prompt: 'prompt', imagePaths: ['img.png'] }, { extraAllowedDirs: ['/extra'], options: { model: 'x', permissionMode: 'restricted' }, runtimeContext: { cwd: '/a' } })).toEqual(['--acp']);
  });
});

describe('clineAgentDef shape', () => {
  it('declares the expected static metadata', () => {
    expect(clineAgentDef.id).toBe('cline');
    expect(clineAgentDef.bin).toBe('cline');
    expect(clineAgentDef.versionArgs).toEqual(['--version']);
    expect(clineAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
    expect(clineAgentDef.streamFormat).toBe('acp-json-rpc');
    expect(clineAgentDef.externalMcpInjection).toBe('acp-merge');
    expect(clineAgentDef.imageDelivery).toBe('native');
  });

  it('is registered in the built-in catalog', () => {
    expect(getAgentDef({ id: 'cline' })).toBe(clineAgentDef);
  });
});
