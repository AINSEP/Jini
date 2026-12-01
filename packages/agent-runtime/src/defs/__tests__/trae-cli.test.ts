import { describe, expect, it } from 'vitest';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { traeCliAgentDef } from '../trae-cli/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

describe('traeCliAgentDef.buildArgs', () => {
  it('always returns the ACP serve --yolo argv, ignoring prompt/images/dirs/model/cwd', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = traeCliAgentDef.buildArgs;
    expect(buildArgs({ prompt: 'prompt', imagePaths: ['img.png'] }, { extraAllowedDirs: ['/extra'], options: { model: 'x' }, runtimeContext: { cwd: '/a' } })).toEqual([
      'acp',
      'serve',
      '--yolo',
    ]);
  });

  it('omits --yolo when permissionMode is "restricted"', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = traeCliAgentDef.buildArgs;
    expect(buildArgs({ prompt: 'prompt', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'restricted' } })).toEqual(['acp', 'serve']);
  });
});

describe('traeCliAgentDef shape', () => {
  it('declares the expected static metadata', () => {
    expect(traeCliAgentDef.id).toBe('trae-cli');
    expect(traeCliAgentDef.bin).toBe('traecli');
    expect(traeCliAgentDef.versionProbeTimeoutMs).toBe(10_000);
    expect(traeCliAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
    expect(traeCliAgentDef.streamFormat).toBe('acp-json-rpc');
    expect(traeCliAgentDef.mcpDiscovery).toBe('mature-acp');
    expect(traeCliAgentDef.externalMcpInjection).toBe('acp-merge');
  });
});

describe('traeCliAgentDef.discoverModels', () => {
  it('offline discovery yields an empty catalog: the only static fallback is the \'default\' sentinel, which the catalog strips', async () => {
    const catalog = await traeCliAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(catalog.freshness).toBe('offline-fallback');
    expect(catalog.models).toEqual([]);
  });
});
