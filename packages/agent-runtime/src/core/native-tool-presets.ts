import type { NativeCapabilities, RuntimeBuildOptions } from '@jini-ai/core/contracts/agents';

/** Apply a host-selected launch preset. Omitted preserves the caller's existing policy. */
export function resolveNativeToolPolicy({ def, policy }: {
  def: { id?: string; name?: string; fullCliAccessOnly?: boolean }; policy: RuntimeBuildOptions;
}, { preset }: { preset?: 'mcp-only' | 'mcp-only-personal' } = {}): RuntimeBuildOptions {
  if (!preset) return policy;
  if (preset === 'mcp-only-personal') return mcpOnlyPersonalPolicy({ def, policy });
  // Refuse a preset the selected runtime cannot enforce.
  if (def.id !== 'claude') throw new TypeError('This runtime does not support the MCP-only preset');
  return {
    ...policy,
    ...createMcpOnlyToolPolicy({ allowedTools: policy.allowedTools ?? [] }, {
      disallowedTools: policy.disallowedTools ?? [],
    }),
    settings: JSON.stringify({
      disableAllHooks: true,
      disableClaudeAiConnectors: true,
      disableSkillShellExecution: true,
      disableBundledSkills: true,
      autoMemoryEnabled: false,
      permissions: { defaultMode: 'dontAsk' },
    }),
  };
}

// Claude tools that run commands but are not listed under the `shell` capability.
const EXTRA_COMMAND_TOOLS = ['PowerShell', 'Monitor', 'REPL'] as const;

/** The operator's own MCP servers and settings stay; shell, file write, web, subagents and workflows are off.
 * `nativeToolAccess` stays true because Codex inherits personal settings and MCP only then, so each
 * capability is turned off on its own. An explicit caller OFF for personal MCP or settings is kept.
 */
function mcpOnlyPersonalPolicy({ def, policy }: { def: { id?: string }; policy: RuntimeBuildOptions }): RuntimeBuildOptions {
  if (def.id !== 'claude' && def.id !== 'codex') throw new TypeError('This runtime does not support the mcp-only-personal preset');
  return {
    ...policy,
    cliParity: false,
    nativeToolAccess: true,
    nativeCapabilities: {
      ...policy.nativeCapabilities,
      shell: false, fileWrite: false, web: false, workflows: false, subagents: false,
      userMcp: policy.nativeCapabilities?.userMcp ?? true,
      userSettings: policy.nativeCapabilities?.userSettings ?? true,
    },
    disallowedTools: [...new Set([...(policy.disallowedTools ?? []), ...EXTRA_COMMAND_TOOLS])],
    chromeIntegration: false,
  };
}

/** Shared consumer contract for a fresh local owner: every capability defaults ON
 * (owner decision 2026-11-30). Explicit host isolation remains separate. No settings I/O.
 */
export const LOCAL_HOST_DEFAULT_PERMISSIONS = Object.freeze({
  enabled: true,
  capabilities: Object.freeze({ shell: true, fileWrite: true, userMcp: true, subagents: true,
    userSettings: true, web: true, workflows: true, loginEnvironment: true }),
});

const MCP_ONLY_NATIVE_DENIES = [
  'Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'LSP', 'PowerShell', 'Monitor', 'REPL', 'Skill',
  'TaskOutput', 'TaskStop', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TodoWrite',
  'EnterPlanMode', 'ExitPlanMode', 'AskUserQuestion', 'ScheduleWakeup', 'SendMessage', 'ListAgents',
  'TeamCreate', 'TeamDelete', 'SubagentHandback', 'Artifact', 'CodeHost', 'PushNotification',
  'SendFeedback', 'SendUserFile', 'ShareOnboardingGuide', 'ReportFindings', 'ListPlugins', 'ListSkills',
  'SearchPlugins', 'SearchSkills', 'SuggestPluginInstall', 'SuggestSkills', 'propose_skills',
  'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool', 'McpEvents', 'ToolSearch', 'WaitForMcpServers',
] as const;

function validMcpSelector(tool: string): boolean {
  // The first separator ends the server name. Inspect each segment without backtracking.
  const separator = tool.indexOf('__', 'mcp__'.length);
  if (!tool.startsWith('mcp__') || separator < 0) return false;
  return /^[\w-]+$/u.test(tool.slice('mcp__'.length, separator)) && /^[\w*-]+$/u.test(tool.slice(separator + 2));
}

/** Build restricted launch options for a runtime that supports native tool deny selectors.
 * The host supplies the explicit MCP bridge config and enforces its own tool authorization.
 * `subagents: true` lets the main agent delegate and read the result. Every other native tool stays
 * denied, for subagents too, because they inherit the deny list. */
export function createMcpOnlyToolPolicy(
  { allowedTools }: { allowedTools: readonly string[] },
  { disallowedTools = [], subagents = false }: { disallowedTools?: readonly string[]; subagents?: boolean } = {},
) {
  // Only bridge selectors belong on the preapproval list.
  if (!allowedTools.every(tool => validMcpSelector(tool))) {
    throw new TypeError('Expected MCP tool selectors');
  }
  return {
    permissionMode: 'restricted',
    cliParity: false,
    nativeToolAccess: false,
    nativeCapabilities: {
      shell: false, fileWrite: false, web: false, workflows: false, subagents,
      userMcp: false, userSettings: false, loginEnvironment: false,
    } satisfies NativeCapabilities,
    allowedTools: [...allowedTools],
    disallowedTools: [...new Set([
      ...MCP_ONLY_NATIVE_DENIES.filter(tool => !(subagents && tool === 'SubagentHandback')), ...disallowedTools,
    ])],
    chromeIntegration: false,
    settingSources: [],
  } as const;
}
