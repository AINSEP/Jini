import { describe, expect, it } from 'vitest';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { kiroAgentDef } from '../kiro/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

describe('kiroAgentDef.buildArgs', () => {
  it('always returns the ACP argv, ignoring any input params', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = kiroAgentDef.buildArgs;
    expect(buildArgs({ prompt: 'prompt', imagePaths: ['img.png'] }, { extraAllowedDirs: ['/extra'], options: { model: 'x' }, runtimeContext: { cwd: '/a' } })).toEqual(['acp']);
  });
});

describe('kiroAgentDef shape', () => {
  it('declares the expected static metadata', () => {
    expect(kiroAgentDef.id).toBe('kiro');
    expect(kiroAgentDef.bin).toBe('kiro-cli');
    expect(kiroAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
    expect(kiroAgentDef.streamFormat).toBe('acp-json-rpc');
    expect(kiroAgentDef.externalMcpInjection).toBe('acp-merge');
  });
});

describe('kiroAgentDef.discoverModels', () => {
  it('offline discovery yields an empty catalog: the only static fallback is the \'default\' sentinel, which the catalog strips', async () => {
    const catalog = await kiroAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(catalog.freshness).toBe('offline-fallback');
    expect(catalog.models).toEqual([]);
  });
});
