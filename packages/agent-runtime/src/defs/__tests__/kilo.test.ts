import { describe, expect, it } from 'vitest';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { kiloAgentDef } from '../kilo/index.js';
import { DEFAULT_MODEL_OPTION } from '../shared.js';

describe('kiloAgentDef.buildArgs', () => {
  it('always returns the ACP argv, ignoring any input params', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = kiloAgentDef.buildArgs;
    expect(buildArgs({ prompt: 'prompt', imagePaths: ['img.png'] }, { extraAllowedDirs: ['/extra'], options: { model: 'x' }, runtimeContext: { cwd: '/a' } })).toEqual(['acp']);
  });
});

describe('kiloAgentDef shape', () => {
  it('declares the expected static metadata', () => {
    expect(kiloAgentDef.id).toBe('kilo');
    expect(kiloAgentDef.bin).toBe('kilo');
    expect(kiloAgentDef.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
    expect(kiloAgentDef.streamFormat).toBe('acp-json-rpc');
    expect(kiloAgentDef.externalMcpInjection).toBe('acp-merge');
  });
});
