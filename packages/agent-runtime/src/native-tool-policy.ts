import type { NativeCapabilities, NativeToolPolicyInput, RuntimeBuildOptions, RunConsentKey, RunPlan, RunPlanHost } from '@jini-ai/core/contracts/agents';
import { personalMcpExplicitlyOff } from '@jini-ai/core/contracts/agents';
/** Native fallback tools, independent of a host's catalog and identity policy. */
export const NATIVE_FALLBACK_TOOLS: readonly string[] = Object.freeze([
  'Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'BashOutput', 'KillShell',
]);


const CAPABILITY_TOOLS = {
  shell: ['Bash', 'BashOutput', 'KillShell'],
  fileWrite: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
  subagents: ['Task', 'Agent'],
  web: ['WebFetch', 'WebSearch'],
  workflows: ['CronCreate', 'CronDelete', 'CronList', 'EnterWorktree', 'ExitWorktree', 'RemoteTrigger', 'Workflow'],
} as const;

/** Append explicit capability denies AFTER resolving the legacy all-or-nothing grant.
 * An unrelated ON permission must never erase an individual OFF. Pure, bounded tool list.
 */
export function resolveNativeCapabilityDenies(required: {
  capabilities?: Partial<NativeCapabilities>; denied: readonly string[];
}, _optional: Record<string, never> = {}): readonly string[] {
  const denied = new Set(required.denied);
  for (const key of Object.keys(CAPABILITY_TOOLS) as (keyof typeof CAPABILITY_TOOLS)[]) {
    if (required.capabilities?.[key] === false) for (const tool of CAPABILITY_TOOLS[key]) denied.add(tool);
  }
  return [...denied];
}

/** Hosts explicitly grant native fallbacks; omitted preserves the standalone CLI contract.
 * Pure, O(t) for t configured denies. Security/path denies always survive the grant.
 * @example resolveNativeToolDenies({ enabled: true, denied: ['Bash', 'Read(/secret)'] }, {});
 */
export function resolveNativeToolDenies(required: {
  enabled: boolean | undefined; denied?: readonly string[];
}, _optional: Record<string, never> = {}): readonly string[] {
  const denied = required.denied ?? [];
  if (required.enabled === undefined) return denied;
  if (required.enabled) return denied.filter(tool => !NATIVE_FALLBACK_TOOLS.includes(tool));
  return [...new Set([...denied, ...NATIVE_FALLBACK_TOOLS])];
}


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

/** Switch names a person sees for each native capability (the host's settings use the same words). */
const NATIVE_CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  shell: 'Bash/shell', fileWrite: 'File edit/write', userMcp: 'Your MCP servers', subagents: 'Subagents/Task',
  userSettings: 'Your skills and settings', web: 'Web fetch/search', workflows: 'Workflows', loginEnvironment: 'Your shell environment',
};

/** The refusal a person reads when a CLI without a native-tool policy cannot honor this run's switches:
 * it names the CLI and the switch to turn on. Owner 2026-10-27: the old "no native-tool policy and
 * audit adapter" told a Gemini user nothing. Pure, O(c) for c OFF switches.
 * @example nativeToolPolicyRefusal({ cliName: 'Antigravity', offSwitches: ['userMcp'] }, {});
 */
function nativeToolPolicyRefusal({ cliName, offSwitches }: { cliName: string; offSwitches: readonly string[] }, _options = {}): string {
  const switches = offSwitches.map(key => `'${NATIVE_CAPABILITY_LABELS[key] ?? key}'`);
  const blocked = switches.length > 0 ? `with ${new Intl.ListFormat('en', { type: 'conjunction' }).format(switches)} off` : `with this chat's CLI tool limits`;
  const pronoun = switches.length === 1 ? 'it' : 'them';
  const action = switches.length === 0 ? `Turn on 'Full CLI access'` : `Turn ${pronoun} on`;
  return `${cliName} can't run ${blocked}. ${action} in gear → More settings → Agent permissions, or choose an available agent that supports these limits.`;
}

/** The owner's Full CLI grant: the one rule under which a CLI may approve its own tool calls.
 * Every launch form of a CLI asks here, so one form can't allow what another refuses. O(1), pure.
 * @example hasCliParity({ cliParity: true, permissionMode: 'bypass' }); // true
 */
export function hasCliParity(policy: {
  cliParity?: boolean | undefined;
  permissionMode?: NativeToolPolicyInput['permissionMode'] | undefined;
  nativeToolAccess?: boolean | undefined;
}, _options: Record<string, never> = {}): boolean {
  return policy.cliParity === true && policy.permissionMode === 'bypass' && policy.nativeToolAccess !== false;
}

/** The same fail-closed assessment at selection and spawn; no CLI-name allowlist.
 * Unknown explicit OFF switches stay blocked. O(c) over declared limits, without effects.
 */
export function assessNativeToolPolicy({ def, policy }: {
  def: { name: string; supportsNativeToolAccess?: boolean; fullCliAccessOnly?: boolean };
  policy: NativeToolPolicyInput;
}, _options: Record<string, never> = {}): string | null {
  if (def.supportsNativeToolAccess === true) return null;
  const parity = hasCliParity(policy);
  const offSwitches = Object.entries(policy.nativeCapabilities ?? {}).filter(([, value]) => value === false).map(([key]) => key);
  if ((policy.nativeToolAccess !== undefined && !parity) || offSwitches.length > 0) {
    return nativeToolPolicyRefusal({ cliName: def.name, offSwitches });
  }
  return null;
}


type PlanningDef = { name: string; supportsNativeToolAccess?: boolean; supportsIsolatedNativeToolAccess?: boolean; mcpIsolation?: 'none' | 'no-client' | { readonly perRun: string }; externalMcpInjection?: string; mcpHttp?: boolean };

function loadsOwnSources(def: PlanningDef, policy: NativeToolPolicyInput, blocked: boolean): boolean {
  const isolation = blocked ? 'none' : def.mcpIsolation;
  if (isolation === 'no-client') return false;
  // A per-run claim isolates exactly when the shared predicate says personal MCP is off. Unset inherits
  // personal MCP (owner 2026-11-30), so it loads own sources and still asks for consent.
  if (typeof isolation === 'object' && typeof isolation.perRun === 'string' && isolation.perRun.length > 0) {
    return !personalMcpExplicitlyOff(policy);
  }
  return true;
}

function consentKeys(def: PlanningDef, policy: NativeToolPolicyInput, loadsOwn: boolean): RunConsentKey[] {
  const keys: RunConsentKey[] = def.supportsNativeToolAccess === true ? [] :
    Object.entries(policy.nativeCapabilities ?? {}).filter(([key, value]) => key !== 'userMcp' && value === false).map(([key]) => key as RunConsentKey);
  if (def.supportsNativeToolAccess !== true && policy.nativeToolAccess === false) keys.unshift('enabled');
  if (loadsOwn && policy.nativeCapabilities?.userMcp !== true) keys.push('userMcp');
  return keys;
}

function plansIsolatedConfig(def: PlanningDef, host: RunPlanHost): boolean {
  return def.supportsIsolatedNativeToolAccess === true && host.isolatedConfigHome === true && host.isolationBlocked !== true;
}

/** Pure launch decision, before credentials, config repair or spawn. Unknown auth proceeds;
 * unknown isolation requires consent. Fixed capability work, no filesystem or credential reads.
 *
 * `ASK` pauses admission. The listed keys need consent from an authenticated user authorized
 * to change them. Replan with the newly authorized policy before staging credentials or starting
 * the child. Hosts without a consent prompt can set `host.locked` to turn `ASK` into a refusal.
 */
export function planRun({ def, policy, host = {} }: {
  def: PlanningDef; policy: NativeToolPolicyInput; host?: RunPlanHost;
}, _optional: Record<string, never> = {}): RunPlan {
  if (host.installed === false) return { verdict: 'SETUP', reason: 'not_installed' };
  if (host.auth === 'missing') return { verdict: 'SETUP', reason: 'not_signed_in' };
  const isolated = plansIsolatedConfig(def, host);
  const loadsOwn = !isolated && loadsOwnSources(def, policy, host.isolationBlocked === true);
  const keys = isolated ? [] : consentKeys(def, policy, loadsOwn);
  if (keys.length > 0) return planConsent({ host, keys });
  return { verdict: 'RUN', loadsOwn, bridged: Boolean(def.externalMcpInjection || def.mcpHttp) };
}

function planConsent({ host, keys }: { host: RunPlanHost; keys: RunConsentKey[] }): RunPlan {
  if (host.locked) return { verdict: 'SETUP', reason: 'host_locked', keys, lock: host.locked };
  return { verdict: 'ASK', keys, ...(host.isolationBlocked ? { why: 'isolation_blocked' as const } : {}) };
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
  'ListMcpResourcesTool', 'ReadMcpResourceTool', 'McpEvents', 'ToolSearch', 'WaitForMcpServers',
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
export * from './native-delete-policy.js';
