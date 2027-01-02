import type { NativeCapabilities, NativeToolPolicyInput, RunConsentKey, RunPlan, RunPlanHost } from '@jini-ai/core/contracts/agents';
import { personalMcpExplicitlyOff } from '@jini-ai/core/contracts/agents';
import { NATIVE_CAPABILITY_LABELS } from './native-capability-labels.js';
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

/** Whether the adapter starts a run with this switch off, as far as its CLI can honor it. The master
 * switch off is a promise about every native tool, so it is not one of these. */
function limitsSwitch(def: { limitsNativeCapabilities?: boolean }, policy: NativeToolPolicyInput, key: string): boolean {
  return def.limitsNativeCapabilities === true && policy.nativeToolAccess !== false && Object.hasOwn(NATIVE_CAPABILITY_LABELS, key);
}

function limitsEverySwitch(def: { limitsNativeCapabilities?: boolean }, policy: NativeToolPolicyInput): boolean {
  const off = Object.entries(policy.nativeCapabilities ?? {}).filter(([, value]) => value === false);
  return off.length > 0 && off.every(([key]) => limitsSwitch(def, policy, key));
}

/** The same fail-closed assessment at selection and spawn; no CLI-name allowlist.
 * Unknown explicit OFF switches stay blocked. O(c) over declared limits, without effects.
 */
export function assessNativeToolPolicy({ def, policy }: {
  def: { name: string; supportsNativeToolAccess?: boolean; limitsNativeCapabilities?: boolean; fullCliAccessOnly?: boolean };
  policy: NativeToolPolicyInput;
}, _options: Record<string, never> = {}): string | null {
  if (def.supportsNativeToolAccess === true || limitsEverySwitch(def, policy)) return null;
  const parity = policy.cliParity === true && policy.permissionMode === 'bypass' && policy.nativeToolAccess !== false;
  const offSwitches = Object.entries(policy.nativeCapabilities ?? {}).filter(([, value]) => value === false).map(([key]) => key);
  if ((policy.nativeToolAccess !== undefined && !parity) || offSwitches.length > 0) {
    return nativeToolPolicyRefusal({ cliName: def.name, offSwitches });
  }
  return null;
}


type PlanningDef = { name: string; supportsNativeToolAccess?: boolean; limitsNativeCapabilities?: boolean; supportsIsolatedNativeToolAccess?: boolean; mcpIsolation?: 'none' | 'no-client' | { readonly perRun: string }; externalMcpInjection?: string; mcpHttp?: boolean };

function loadsOwnSources(def: PlanningDef, policy: NativeToolPolicyInput, blocked: boolean): boolean {
  const isolation = blocked ? 'none' : def.mcpIsolation;
  if (isolation === 'no-client') return false;
  if (!blocked && policy.nativeCapabilities?.userMcp === false && limitsSwitch(def, policy, 'userMcp')) return false;
  // A per-run claim isolates exactly when the shared predicate says personal MCP is off. Unset inherits
  // personal MCP (owner 2026-11-30), so it loads own sources and still asks for consent.
  if (typeof isolation === 'object' && typeof isolation.perRun === 'string' && isolation.perRun.length > 0) {
    return !personalMcpExplicitlyOff(policy);
  }
  return true;
}

function consentKeys(def: PlanningDef, policy: NativeToolPolicyInput, loadsOwn: boolean): RunConsentKey[] {
  const keys: RunConsentKey[] = def.supportsNativeToolAccess === true ? [] :
    Object.entries(policy.nativeCapabilities ?? {}).filter(([key, value]) => key !== 'userMcp' && value === false && !limitsSwitch(def, policy, key)).map(([key]) => key as RunConsentKey);
  if (def.supportsNativeToolAccess !== true && policy.nativeToolAccess === false) keys.unshift('enabled');
  if (loadsOwn && policy.nativeCapabilities?.userMcp !== true) keys.push('userMcp');
  return keys;
}

/** A private config home loads the person's servers only when the run states the switch on. */
function personalMcpStatedOn(policy: NativeToolPolicyInput): boolean {
  return policy.nativeToolAccess !== false && policy.nativeCapabilities?.userMcp === true;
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
  const loadsOwn = isolated ? personalMcpStatedOn(policy) : loadsOwnSources(def, policy, host.isolationBlocked === true);
  const keys = isolated ? [] : consentKeys(def, policy, loadsOwn);
  if (keys.length > 0) return planConsent({ host, keys });
  return { verdict: 'RUN', loadsOwn, bridged: Boolean(def.externalMcpInjection || def.mcpHttp) };
}

function planConsent({ host, keys }: { host: RunPlanHost; keys: RunConsentKey[] }): RunPlan {
  if (host.locked) return { verdict: 'SETUP', reason: 'host_locked', keys, lock: host.locked };
  return { verdict: 'ASK', keys, ...(host.isolationBlocked ? { why: 'isolation_blocked' as const } : {}) };
}

const READ_ONLY_LAUNCH_POLICY = Object.freeze({
  nativeToolAccess: false,
  permissionMode: 'restricted',
  cliParity: false,
  nativeCapabilities: Object.freeze({
    shell: false,
    fileWrite: false,
    subagents: false,
    workflows: false,
    userMcp: false,
    userSettings: false,
  }),
} as const satisfies NativeToolPolicyInput);

export type ReadOnlyLaunchCheck =
  | { readonly supported: true; readonly policy: typeof READ_ONLY_LAUNCH_POLICY }
  | { readonly supported: false; readonly reason: 'full_cli_access_required' | 'scoped_bridge_unavailable' }
  | { readonly supported: false; readonly reason: 'launch_unavailable'; readonly plan: Exclude<RunPlan, { verdict: 'RUN' }> };

/** Preflight for a launch that blocks native writes and keeps host-scoped tools available.
 * Use the returned policy for launch. The host still supplies and authorizes the bridge,
 * and the executor validates and stages isolation before it starts the runtime.
 */
export function checkReadOnlyLaunch({ def, host = {} }: {
  def: PlanningDef & { fullCliAccessOnly?: boolean };
  host?: RunPlanHost;
}, _optional: Record<string, never> = {}): ReadOnlyLaunchCheck {
  // A full-access requirement vetoes even a runtime that advertises individual capabilities.
  if (def.fullCliAccessOnly) return { supported: false, reason: 'full_cli_access_required' };
  const plan = planRun({ def, host, policy: READ_ONLY_LAUNCH_POLICY });
  // An approval to relax this policy would defeat the requested read-only launch.
  if (plan.verdict !== 'RUN') return { supported: false, reason: 'launch_unavailable', plan };
  // Personal servers can expose write tools outside the host's scoped tool policy.
  if (!plan.bridged || plan.loadsOwn) return { supported: false, reason: 'scoped_bridge_unavailable' };
  return { supported: true, policy: READ_ONLY_LAUNCH_POLICY };
}

export { createMcpOnlyToolPolicy, LOCAL_HOST_DEFAULT_PERMISSIONS, resolveNativeToolPolicy } from './core/native-tool-presets.js';
export * from './native-delete-policy.js';
