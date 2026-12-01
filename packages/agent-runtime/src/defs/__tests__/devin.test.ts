import { describe, expect, it } from 'vitest';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { devinAgentDef } from '../devin/index.js';

describe('devinAgentDef shape', () => {
  it('declares the expected identity and transport fields', () => {
    expect(devinAgentDef.id).toBe('devin');
    expect(devinAgentDef.bin).toBe('devin');
    expect(devinAgentDef.streamFormat).toBe('acp-json-rpc');
    expect(devinAgentDef.externalMcpInjection).toBe('acp-merge');
    expect(devinAgentDef.fallbackModels.map((m) => m.id)).toEqual([
      'default',
      'adaptive',
      'swe',
      'opus',
      'sonnet',
      'codex',
      'gpt',
      'gemini',
    ]);
  });
});

describe('devinAgentDef.buildArgs', () => {
  it('returns the fixed dangerous-mode ACP argv regardless of prompt/image/dir/model inputs', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = devinAgentDef.buildArgs;
    const args = buildArgs({ prompt: 'any prompt', imagePaths: ['/img.png'] }, { extraAllowedDirs: ['/extra'], options: { model: 'sonnet' }, runtimeContext: { cwd: '/x' } });
    expect(args).toEqual(['--permission-mode', 'dangerous', '--respect-workspace-trust', 'false', 'acp']);
  });

  it('omits --permission-mode dangerous and --respect-workspace-trust false when permissionMode is "restricted"', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = devinAgentDef.buildArgs;
    const args = buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'restricted' } });
    expect(args).not.toContain('dangerous');
    expect(args).not.toContain('--respect-workspace-trust');
    expect(args).toEqual(['acp']);
  });

  it('still emits the dangerous-mode flags when permissionMode is explicitly "bypass"', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = devinAgentDef.buildArgs;
    expect(buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: { permissionMode: 'bypass' } })).toEqual([
      '--permission-mode',
      'dangerous',
      '--respect-workspace-trust',
      'false',
      'acp',
    ]);
  });
});
