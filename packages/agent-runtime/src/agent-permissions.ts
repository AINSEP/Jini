/** @file The Agent permissions (Full CLI access) switches a host offers: their words, their default,
 * how a change applies and the run options they mean. Browser-safe and pure; hosts own storage. */
import type { NativeCapabilities, RuntimeBuildOptions } from '@jini-ai/core/contracts/agents';
import { NATIVE_CAPABILITY_LABELS } from './native-capability-labels.js';
import { createMcpOnlyToolPolicy, LOCAL_HOST_DEFAULT_PERMISSIONS, resolveNativeToolPolicy } from './core/native-tool-policy-presets.js';

/** What a host stores. A switch the user never changed is absent and counts as on. */
export type SavedAgentPermissions = Readonly<Partial<NativeCapabilities>>;

export interface AgentPermissionSwitch {
  readonly key: keyof NativeCapabilities;
  readonly label: string;
  readonly description: string;
}

const DESCRIPTIONS: Readonly<Record<keyof NativeCapabilities, string>> = {
  shell: 'Run commands on this computer.',
  fileWrite: 'Create and edit files directly.',
  userMcp: 'Use the MCP servers set up in the CLI.',
  subagents: 'Delegate work, on CLIs that support it.',
  userSettings: 'Load your own skills and CLI settings.',
  web: 'Use the web tools built into the CLI.',
  workflows: 'Use the workflows built into the CLI.',
  loginEnvironment: 'Use the environment of your login shell.',
};

/** Every switch in the order a settings screen lists them, with English copy to pass through `t`. */
export const AGENT_PERMISSION_SWITCHES: readonly AgentPermissionSwitch[] = Object.freeze(
  (Object.keys(DESCRIPTIONS) as (keyof NativeCapabilities)[]).map(key =>
    Object.freeze({ key, label: NATIVE_CAPABILITY_LABELS[key]!, description: DESCRIPTIONS[key] })),
);

/** The eight switch names by capability, for a host that draws its own settings screen. */
export const AGENT_PERMISSION_LABELS = Object.freeze({ ...NATIVE_CAPABILITY_LABELS }) as
  Readonly<Record<keyof NativeCapabilities, string>>;

/** The full set a saved record means. Absent switches take the local default (on); a stored value
 * that is not literally `true` stays off. Pure, O(1) over the fixed switch list.
 * @example grantedAgentCapabilities({ saved: { shell: false } }).shell === false
 */
export function grantedAgentCapabilities({ saved }: { saved?: SavedAgentPermissions | undefined },
  _optional: Record<string, never> = {}): NativeCapabilities {
  return Object.fromEntries(AGENT_PERMISSION_SWITCHES.map(({ key }) => {
    const value: unknown = saved?.[key];
    return [key, value === undefined ? LOCAL_HOST_DEFAULT_PERMISSIONS.capabilities[key] : value === true];
  })) as unknown as NativeCapabilities;
}

/** Apply one switch change, or every switch when `key` is omitted (the Full CLI access switch).
 * @returns The full record to store.
 * @throws TypeError naming an unknown key and the known ones.
 */
export function changeAgentPermissions({ saved, enabled, key }: {
  saved?: SavedAgentPermissions | undefined; enabled: boolean; key?: string | undefined;
}, _optional: Record<string, never> = {}): NativeCapabilities {
  const known = AGENT_PERMISSION_SWITCHES.map(item => item.key);
  if (key !== undefined && !known.some(item => item === key)) {
    throw new TypeError(`Unknown Agent permission ${JSON.stringify(key)}. Use one of: ${known.join(', ')}.`);
  }
  const current = grantedAgentCapabilities({ saved });
  return Object.fromEntries(known.map(item =>
    [item, key === undefined || key === item ? enabled : current[item]])) as unknown as NativeCapabilities;
}

/**
 * The run options the switches mean; spread them into a daemon run or pass them as a chat pane's
 * `nativeToolPolicy`. With any switch on, the CLI runs like a hand-run one and each off switch is
 * enforced. With every switch off, native tools are denied and only `mcpToolSelectors` are allowed.
 * A host whose settings read failed must fail the run, not pass no `saved`: that means all on.
 * @param optional.mcpToolSelectors Host tools allowed when everything is off; the default tool server.
 * @param optional.disallowedTools Host denies that apply whatever the switches say.
 */
export function agentPermissionRunOptions({ agentId, saved }: {
  agentId?: string | undefined; saved?: SavedAgentPermissions | undefined;
}, { mcpToolSelectors = ['mcp__jini__*'], disallowedTools = [] }: {
  mcpToolSelectors?: readonly string[]; disallowedTools?: readonly string[];
} = {}): RuntimeBuildOptions {
  const granted = grantedAgentCapabilities({ saved });
  if (Object.values(granted).some(Boolean)) {
    return { permissionMode: 'bypass', nativeToolAccess: true, cliParity: true, nativeCapabilities: granted,
      ...(disallowedTools.length > 0 ? { disallowedTools: [...disallowedTools] } : {}) };
  }
  const locked = { allowedTools: [...mcpToolSelectors], disallowedTools: [...disallowedTools] };
  // Only Claude takes the locked-down settings document; other CLIs get the same denies without it.
  return agentId === 'claude'
    ? resolveNativeToolPolicy({ def: { id: agentId }, policy: locked }, { preset: 'mcp-only' })
    : createMcpOnlyToolPolicy(locked, { disallowedTools: locked.disallowedTools });
}
