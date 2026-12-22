import { describe, expect, it } from 'vitest';
import { resolveNativeToolPolicy } from '../native-tool-policy.js';

const preset = { preset: 'mcp-only-personal' } as const;

describe('mcp-only-personal preset', () => {
  it.each(['claude', 'codex'])('keeps personal MCP and settings on %s, with shell, write and web off', id => {
    const policy = resolveNativeToolPolicy({ def: { id }, policy: { disallowedTools: ['Read(/secret)'] } }, preset);
    expect(policy).toMatchObject({
      nativeToolAccess: true, cliParity: false, chromeIntegration: false,
      nativeCapabilities: { shell: false, fileWrite: false, web: false, workflows: false, subagents: false, userMcp: true, userSettings: true },
    });
    expect(policy.disallowedTools).toEqual(['Read(/secret)', 'PowerShell', 'Monitor', 'REPL']);
  });

  it('keeps an explicit caller OFF and refuses a runtime it cannot enforce', () => {
    const policy = resolveNativeToolPolicy({ def: { id: 'claude' }, policy: { nativeCapabilities: { userMcp: false } } }, preset);
    expect(policy.nativeCapabilities?.userMcp).toBe(false);
    expect(() => resolveNativeToolPolicy({ def: { id: 'gemini' }, policy: {} }, preset)).toThrow('mcp-only-personal');
  });
});
