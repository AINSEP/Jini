import { describe, expect, it } from 'vitest';
import { createMcpOnlyToolPolicy, resolveNativeToolDenies, resolveNativeToolPolicy } from '../../native-tool-policy.js';
import { claudeAgentDef } from '../claude/index.js';
import { codexAgentDef } from '../codex/index.js';

describe('explicit native fallback grant', () => {
  it('lifts shell/edit denies only; path, scheduling and subagent denies survive', () => {
    const denied = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'BashOutput', 'KillShell', 'Read(//**/.host-app/**)', 'Agent', 'CronCreate'];
    expect(resolveNativeToolDenies({ enabled: true, denied }, {})).toEqual(['Read(//**/.host-app/**)', 'Agent', 'CronCreate']);
    expect(denied).toContain('Bash');
    expect(resolveNativeToolDenies({ enabled: undefined, denied }, {})).toBe(denied);
    expect(resolveNativeToolDenies({ enabled: false }, {})).toContain('Bash');
  });
  it('opts into disabling all Claude built-ins while retaining the scoped MCP config', () => {
    const required = { prompt: 'hello', imagePaths: [] };
    const runtimeContext = { mcpJsonPath: '/run/bridge.json' };
    const options = { nativeToolAccess: false, allowedTools: ['mcp__jini__lookup'] };
    const args = claudeAgentDef.buildArgs(required, { runtimeContext, options: { ...options, disableNativeBuiltins: true } });
    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual(['--tools', '']);
    expect(args.slice(args.indexOf('--mcp-config'), args.indexOf('--mcp-config') + 2)).toEqual(['--mcp-config', '/run/bridge.json']);
    expect(args).toContain('--strict-mcp-config');
    expect(args).toContain('mcp__jini__lookup');
    expect(claudeAgentDef.buildArgs(required, { runtimeContext, options })).not.toContain('--tools');
  });

  it('Claude actually enforces both grants in argv', () => {
    const locked = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { options: { nativeToolAccess: false } });
    expect(locked).toContain('--disallowedTools');
    expect(locked).toContain('NotebookEdit');
    const granted = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { options: { nativeToolAccess: true, disallowedTools: ['Bash', 'Read(/secret)'] } });
    expect(granted).not.toContain('Bash');
    expect(granted).toContain('Read(/secret)');
  });
  it.each([undefined, 'existing-thread'])('Codex locks shells and file patches on create/resume (%s)', resumeSessionId => {
    const args = codexAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, {
      options: { nativeToolAccess: false }, runtimeContext: resumeSessionId ? { resumeSessionId } : {},
    });
    expect(args).toContain('sandbox_mode="read-only"');
    expect(args).toContain('features.shell_tool=false');
    expect(args).toContain('features.unified_exec=false');
    expect(args).toContain('features.code_mode=false');
    expect(args).toContain('approval_policy="never"');
    expect(args).not.toContain('danger-full-access');
  });
  it('Codex grant keeps its existing workspace sandbox security boundary', () => {
    const args = codexAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { options: { nativeToolAccess: true } });
    expect(args).not.toContain('features.shell_tool=false');
  });
});

describe('trusted CLI parity vs explicit locked provider policy', () => {
  it('inherits user MCP servers only for a trusted bypass grant, keeping explicit bridge config', () => {
    const runtimeContext = { mcpJsonPath: '/run/bridge.json' };
    const granted = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { runtimeContext,
      options: { cliParity: true, permissionMode: 'bypass', nativeToolAccess: true } });
    expect(granted).toContain('--mcp-config'); expect(granted).toContain('/run/bridge.json');
    expect(granted).not.toContain('--strict-mcp-config');
    for (const permissionMode of ['bypass', 'restricted'] as const) {
      const locked = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { runtimeContext,
        options: { cliParity: true, permissionMode, nativeToolAccess: false,
          disallowedTools: ['Bash', 'Edit', 'Write', 'Task', 'Agent'] } });
      expect(locked).toContain('--strict-mcp-config');
      for (const tool of ['Bash', 'Edit', 'Write', 'Task', 'Agent']) expect(locked).toContain(tool);
    }
  });
  it.each([undefined, 'existing-thread'])('Codex grants danger-full-access for parity on create/resume (%s), with locks winning', resumeSessionId => {
    const runtimeContext = resumeSessionId ? { resumeSessionId } : {};
    const granted = codexAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { runtimeContext,
      options: { cliParity: true, permissionMode: 'bypass', nativeToolAccess: true } });
    expect(granted).toContain(resumeSessionId ? 'sandbox_mode="danger-full-access"' : 'danger-full-access');
    const locked = codexAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { runtimeContext,
      options: { cliParity: true, permissionMode: 'restricted', nativeToolAccess: false } });
    expect(locked).toContain('sandbox_mode="read-only"');
    expect(locked).toContain('features.shell_tool=false');
    expect(locked).toContain('features.multi_agent=false');
    expect(locked).not.toContain('sandbox_mode="danger-full-access"');
  });
});

describe('MCP-only tool policy', () => {
  it('uses the explicit bridge and denies native reads, editing and delegation', () => {
    const options = createMcpOnlyToolPolicy({ allowedTools: ['mcp__bridge__*'] }, {
      disallowedTools: ['Read', 'ExtraNativeTool'],
    });
    const args = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, {
      options, runtimeContext: { mcpJsonPath: '/run/bridge.json' },
    });
    const denied = args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--allowedTools'));
    expect(denied).toEqual(expect.arrayContaining(['Read', 'Glob', 'Bash', 'Write', 'Agent', 'ExtraNativeTool']));
    expect(denied.filter(tool => tool === 'Read')).toEqual(['Read']);
    const start = args.indexOf('--allowedTools') + 1;
    const end = args.findIndex((arg, index) => index >= start && arg.startsWith('--'));
    expect(args.slice(start, end === -1 ? undefined : end)).toEqual(['mcp__bridge__*']);
    expect(args).toContain('--strict-mcp-config');
    expect(args).toContain('/run/bridge.json');
    expect(args).toContain('--disable-slash-commands');
  });

  it('can allow delegation without allowing any other native tool', () => {
    const denied = (subagents: boolean) => {
      const options = createMcpOnlyToolPolicy({ allowedTools: ['mcp__bridge__*'] }, { subagents });
      const args = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, {
        options, runtimeContext: { mcpJsonPath: '/run/bridge.json' },
      });
      return args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--allowedTools'));
    };
    const lifted = ['Task', 'Agent', 'SubagentHandback'];
    expect(denied(false)).toEqual(expect.arrayContaining(lifted));
    expect(denied(false)).toContain('ReadMcpResourceDirTool');
    expect(denied(true)).toContain('ReadMcpResourceDirTool');
    expect(new Set(denied(true))).toEqual(new Set(denied(false).filter(tool => !lifted.includes(tool))));
  });

  it.each([undefined, 'existing-thread'])('enforces MCP-only on start and resume (%s)', resumeSessionId => {
    const policy = { model: 'sonnet', allowedTools: ['mcp__bridge__*'], disallowedTools: ['Read(/private)'] };
    const options = resolveNativeToolPolicy({ def: claudeAgentDef, policy }, { preset: 'mcp-only' });
    const args = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, {
      options, runtimeContext: { mcpJsonPath: '/run/bridge.json', ...(resumeSessionId ? { resumeSessionId } : {}) },
    });
    const denied = args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--allowedTools'));
    expect(denied).toEqual(expect.arrayContaining([
      'Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'PowerShell', 'Monitor', 'REPL',
      'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool', 'WebFetch', 'WebSearch', 'Agent', 'Read(/private)',
    ]));
    expect(args).toContain('--strict-mcp-config');
    expect(args).toContain('--disable-slash-commands');
    expect(JSON.parse(args[args.indexOf('--settings') + 1]!)).toEqual({
      disableAllHooks: true, disableClaudeAiConnectors: true, disableSkillShellExecution: true,
      disableBundledSkills: true, autoMemoryEnabled: false, permissions: { defaultMode: 'dontAsk' },
    });
    expect(options.settingSources).toEqual([]);
    expect(options.model).toBe('sonnet');
  });

  it('refuses the preset for an unsupported runtime and preserves the default policy', () => {
    const input = { def: codexAgentDef, policy: { nativeToolAccess: true } };
    expect(resolveNativeToolPolicy(input)).toBe(input.policy);
    expect(() => resolveNativeToolPolicy(input, { preset: 'mcp-only' })).toThrow('does not support');
  });

  it('rejects native tools in the bridge preapproval list', () => {
    expect(() => createMcpOnlyToolPolicy({ allowedTools: ['Bash'] })).toThrow('Expected MCP tool selectors');
  });
});
