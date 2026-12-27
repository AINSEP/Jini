import { describe, expect, it, vi } from 'vitest';
import { createAgentRuntimeState } from '@jini-ai/agent-runtime';
import { buildAgentBuildArgsOptions, resolveSystemPromptOverlayDelivery, defaultPermissionMode, grantsCliParity } from '../launch-arguments.js';
import { computeRuntimeContext } from '../launch-configuration.js';

describe('launch characterization before W5 extraction', () => {
  it.each([undefined, null, '', 'resume'])('combines staged paths with session identity %s', resumeSessionId => {
    const cleanup = vi.fn(async () => {});
    expect(computeRuntimeContext({
      preparedPromptFile: { path: '/scratch/prompt', cleanup },
      preparedLogFile: { path: '/scratch/log', cleanup },
      mcpBridge: { kind: 'claude-mcp-json', mcpJsonPath: '/scratch/mcp', serverEntry: { command: 'bridge', args: [], env: { JINI_RUN_ID: 'run-w5', JINI_DAEMON_URL: 'http://localhost' } } },
    }, { ...(resumeSessionId === undefined ? {} : { resumeSessionId }), newSessionId: 'new' })).toEqual({
      promptFilePath: '/scratch/prompt', agentLogFilePath: '/scratch/log', mcpJsonPath: '/scratch/mcp',
      ...(resumeSessionId ? { resumeSessionId } : {}), newSessionId: 'new',
    });
    expect(cleanup).not.toHaveBeenCalled();
  });

  it.each(['', undefined])('omits an empty new session identity %s', newSessionId => {
    expect(computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: null, mcpBridge: { kind: 'acp-merge', mcpServers: [] } }, { ...(newSessionId === undefined ? {} : { newSessionId }) })).toBeUndefined();
  });

  it.each([
    { permissionMode: 'restricted' as const, nativeToolAccess: true, cliParity: true },
    { permissionMode: 'bypass' as const, nativeToolAccess: false, cliParity: true },
    { permissionMode: 'bypass' as const, nativeToolAccess: true, cliParity: false },
    { permissionMode: 'bypass' as const, nativeToolAccess: true, cliParity: true },
  ])('keeps option presence and parity restrictions: %j', policy => {
    const input = { ...policy, model: '', reasoning: '', nativeCapabilities: {}, disallowedTools: [], allowedTools: [], settingSources: [], settings: '' };
    const { cliParity: _cliParity, ...forwarded } = input;
    const expected = policy.permissionMode === 'bypass' && policy.nativeToolAccess && policy.cliParity;
    expect(buildAgentBuildArgsOptions({ input, systemPromptOverlay: '' })).toEqual({ ...forwarded, ...(expected ? { cliParity: true } : {}), systemPromptOverlay: '' });
  });

  it.each([
    { input: {}, mode: 'bypass', parity: true },
    { input: { agentBehavior: { allowBuiltInTools: false } }, mode: 'restricted', parity: false },
    { input: { agentBehavior: { allowBuiltInTools: true } }, mode: 'bypass', parity: true },
    { input: { nativeToolAccess: false }, mode: 'restricted', parity: false },
    { input: { disableNativeBuiltins: true }, mode: 'restricted', parity: false },
    { input: { permissionMode: 'restricted' as const }, mode: 'restricted', parity: false },
    { input: { cliParity: false }, mode: 'bypass', parity: false },
  ])('gives full access only when nothing turned it off: %j', ({ input, mode, parity }) => {
    const permissionMode = defaultPermissionMode(input);
    expect(permissionMode).toBe(mode);
    expect(grantsCliParity({ ...input, permissionMode })).toBe(parity);
  });

  it('rejects an invalid permission mode before returning options', () => {
    const input = JSON.parse('{"permissionMode":"invalid"}') as { permissionMode: 'restricted' };
    expect(() => buildAgentBuildArgsOptions({ input, systemPromptOverlay: undefined })).toThrow('permissionMode must be restricted or bypass');
  });

  const base = { systemPromptDelivery: undefined, resumesSessionViaCli: undefined, resumesSessionViaAcpLoad: undefined, overlay: 'rules', prompt: 'question', resumeSessionId: undefined };
  it.each([false, true, undefined])('append flags honor only explicit capability denial: %s', capability => {
    const capabilities = { ...(capability === undefined ? {} : { appendSystemPrompt: capability }) };
    expect(resolveSystemPromptOverlayDelivery({ ...base, systemPromptDelivery: { strategy: 'append-flag', flag: '--rules', capabilityKey: 'appendSystemPrompt' } }, { capabilities }))
      .toEqual(capability === false
        ? { promptPrefix: '<system-instructions>\nrules\n</system-instructions>\n\n', prompt: '<system-instructions>\nrules\n</system-instructions>\n\nquestion', extraArgs: [], envOverrides: {}, warning: 'The agent cannot accept its system prompt flag; sending system instructions before the user message instead.' }
        : { promptPrefix: '', prompt: 'question', extraArgs: ['--rules', 'rules'], envOverrides: {} });
  });
  it.each([undefined, null, ''])('does not deliver an absent overlay: %s', overlay => {
    expect(resolveSystemPromptOverlayDelivery({ ...base, overlay }, { capabilities: undefined })).toEqual({ promptPrefix: '', prompt: 'question', extraArgs: [], envOverrides: {} });
  });
  it('keeps declared delivery distinct from a resumed-session prefix fallback', () => {
    expect(resolveSystemPromptOverlayDelivery({ ...base, systemPromptDelivery: { strategy: 'append-flag', flag: '--rules' } }, { capabilities: undefined }).extraArgs).toEqual(['--rules', 'rules']);
    expect(resolveSystemPromptOverlayDelivery({ ...base, systemPromptDelivery: { strategy: 'env-var', varName: 'RULES' }, }, { capabilities: undefined }))
      .toEqual({ promptPrefix: '', prompt: 'question', extraArgs: [], envOverrides: { RULES: 'rules' } });
    expect(resolveSystemPromptOverlayDelivery({ ...base, systemPromptDelivery: { strategy: 'config-instructions-file', varName: 'CONFIG' } }, { capabilities: undefined }))
      .toEqual({ promptPrefix: '', prompt: 'question', extraArgs: [], envOverrides: {} });
    expect(resolveSystemPromptOverlayDelivery({ ...base, }, { capabilities: undefined }).prompt).toBe('<system-instructions>\nrules\n</system-instructions>\n\nquestion');
    expect(resolveSystemPromptOverlayDelivery({ ...base, }, { capabilities: undefined }).prompt).toBe('<system-instructions>\nrules\n</system-instructions>\n\nquestion');
    expect(resolveSystemPromptOverlayDelivery(base, { capabilities: undefined }).prompt).toBe('<system-instructions>\nrules\n</system-instructions>\n\nquestion');
  });
});
