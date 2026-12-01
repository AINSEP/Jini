import { describe, expect, it } from 'vitest';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { hermesAgentDef } from '../hermes/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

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
