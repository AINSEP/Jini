import { describe, expect, it } from 'vitest';
import { createAcpDiscoveryAdapter } from '../../model-discovery-adapters.js';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import { type AcpModelProbe } from '@jini-ai/core/contracts/agents';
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

describe('devinAgentDef.discoverModels', () => {
  it('uses the active catalog adapter with the same fixed ACP argv and a 15s timeout', async () => {
    const seen: Array<{ bin: string; args: string[]; timeoutMs?: number | undefined }> = [];
    const stub: AcpModelProbe = {
      detectModels: async (required, optional = {}) => {
        const request = { ...optional, ...required };
        seen.push({ bin: request.bin, args: request.args, timeoutMs: request.timeoutMs });
        return [{ id: 'adaptive', label: 'adaptive' }];
      },
    };

    const catalog = await devinAgentDef.discoverModels({ context: { ...discoveryContext, executable: 'devin', env: {} } }, { deps: { ...offlineDiscoveryDeps(), acp: createAcpDiscoveryAdapter({ probe: stub }) } });
    expect(catalog.freshness).toBe('fresh');
    const models = catalog.models.map(({ id, label }) => ({ id, label }));

    expect(models).toEqual([{ id: 'adaptive', label: 'adaptive' }]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({
      bin: 'devin',
      args: ['--permission-mode', 'dangerous', '--respect-workspace-trust', 'false', 'acp'],
      timeoutMs: 15_000,
    });
  });

  it('propagates whatever the resolved bin path is through to the probe request', async () => {
    const seen: string[] = [];
    const stub: AcpModelProbe = {
      detectModels: async (required, optional = {}) => {
        const request = { ...optional, ...required };
        seen.push(request.bin);
        return [];
      },
    };

    await devinAgentDef.discoverModels({ context: { ...discoveryContext, executable: '/abs/path/to/devin', env: {} } }, { deps: { ...offlineDiscoveryDeps(), acp: createAcpDiscoveryAdapter({ probe: stub }) } });

    expect(seen).toEqual(['/abs/path/to/devin']);
  });
});
