import { describe, expect, it } from 'vitest';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { vibeAgentDef } from '../vibe/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

describe('vibeAgentDef.buildArgs', () => {
  it('always returns an empty argv, ignoring any input params', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = vibeAgentDef.buildArgs;
    expect(buildArgs({ prompt: 'prompt', imagePaths: ['img.png'] }, { extraAllowedDirs: ['/extra'], options: { model: 'x' }, runtimeContext: { cwd: '/a' } })).toEqual([]);
  });
});

describe('vibeAgentDef shape', () => {
  it('declares the expected static metadata', () => {
    expect(vibeAgentDef.id).toBe('vibe');
    expect(vibeAgentDef.bin).toBe('vibe-acp');
    expect(vibeAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
    expect(vibeAgentDef.streamFormat).toBe('acp-json-rpc');
    expect(vibeAgentDef.externalMcpInjection).toBe('acp-merge');
  });
});

describe('vibeAgentDef.discoverModels', () => {
  it('offline discovery yields an empty catalog: the only static fallback is the \'default\' sentinel, which the catalog strips', async () => {
    const catalog = await vibeAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(catalog.freshness).toBe('offline-fallback');
    expect(catalog.models).toEqual([]);
  });
});
