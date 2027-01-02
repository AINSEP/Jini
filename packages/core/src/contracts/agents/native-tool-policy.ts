/** @file Native tool policy vocabulary: capability dimensions, the run's policy input and the launch plan,
 * plus the one pure predicate every launch stage shares for the personal-MCP switch. */
/** Independent native CLI dimensions; hosts own identity, defaults and persistence. */
export interface NativeCapabilities {
  shell: boolean;
  fileWrite: boolean;
  userMcp: boolean;
  subagents: boolean;
  userSettings: boolean;
  web: boolean;
  workflows: boolean;
  loginEnvironment: boolean;
}

/** Current run limits, shared by launch enforcement and browser preflight. */
export interface NativeToolPolicyInput {
  /** Explicit host grant for shell/direct edits. false must be enforced or launch refused.
   * Does not lift environment, MCP, path, approval or sandbox security controls. */
  nativeToolAccess?: boolean;
  /** Host-verified per-run overrides; false dimensions must be enforced or launch refused. */
  nativeCapabilities?: Partial<NativeCapabilities>;
  /** Explicit trusted-host grant for hand-run CLI configuration and capabilities. */
  cliParity?: boolean;
  // Every def that has one auto-approves its CLI's own permission prompts by default
  // (`bypassPermissions` / `--yolo` / `--dangerously-skip-permissions`, depending on the CLI) —
  // there is no TTY on a spawned subprocess to answer an interactive prompt, so a caller that
  // never sets this gets exactly today's behavior unchanged. Pass `'restricted'` to opt a run
  // OUT of that auto-approval; the def then omits its bypass flag, which typically means the
  // underlying CLI denies/blocks actions that would otherwise need approval rather than prompting
  // (still non-interactive-safe — just conservative instead of permissive). Not every def reads
  // this: Codex already has its own distinct sandbox model (`workspace-write` by default,
  // escalating to full access only via explicit env/platform conditions) and is unaffected either
  // way; see `defs/codex/index.ts`'s `codexNeedsDangerFullAccessSandbox`.
  permissionMode?: 'bypass' | 'restricted';
}

/** Host-owned configuration used to launch a new restricted run in a private home.
 * A new `bypass` run is launched with it too. */
export interface AgentConfigHomeOptions {
  /**
   * OpenCode only. Explicit, host-admitted provider map for a new run with a private config home.
   * In `restricted`, a tool that is on still asks, and nobody answers. In `bypass`, a tool that is on
   * runs; one switched off (`nativeCapabilities`, `disallowedTools`) is denied, and deletes still wait
   * for the delete approval card. Of the person's own configuration only what a switch stated on
   * asks for is loaded: their MCP servers for `userMcp`, their settings for `userSettings`. Their
   * permission rules, plugins, providers and sign-ins never are.
   */
  readonly openCodeIsolatedProviders?: Readonly<Record<string, unknown>>;
}

export interface AgentConfigHomePolicy extends AgentConfigHomeOptions, NativeToolPolicyInput {
  readonly resumeSessionId?: string | null | undefined;
  readonly allowedTools?: readonly string[];
  readonly disallowedTools?: readonly string[];
}

/** Staged host directory. The launcher registers it for cleanup before composing the child environment. */
export interface AgentConfigHome {
  readonly home: string;
  readonly providers: Readonly<Record<string, unknown>>;
  readonly policy: AgentConfigHomePolicy;
}

/** Legacy option detection lets older runtime bindings fail closed when a host requests isolation. */
export function requestsAgentConfigHome(input: AgentConfigHomeOptions): boolean {
  return input.openCodeIsolatedProviders !== undefined;
}

/** Consent keys are the existing master switch and independently stored native capabilities. */
export type RunConsentKey = 'enabled' | keyof NativeCapabilities;
export type RunPlan =
  | { verdict: 'RUN'; loadsOwn: boolean; bridged: boolean }
  | { verdict: 'ASK'; keys: RunConsentKey[]; why?: 'isolation_blocked' }
  | { verdict: 'SETUP'; reason: 'not_installed' | 'not_signed_in' | 'host_locked'; keys?: RunConsentKey[]; lock?: string };

export interface RunPlanHost {
  installed?: boolean;
  auth?: 'ok' | 'missing' | 'unknown';
  locked?: string;
  isolationBlocked?: boolean;
  /** The executor owns the fresh per-run config home and enforces this run’s tool policy in it. */
  isolatedConfigHome?: boolean;
}

/** True when the host turned personal MCP off for this run: the master switch is off, or `userMcp` is
 * explicitly false. Unset is NOT off (owner decision 2026-11-30: unset inherits personal MCP).
 * The single source shared by the run planner, a definition's argument builder and the daemon's MCP
 * config stagers, so a per-run isolation claim cannot drift from what the launch really does
 * (security review C, 2026-11-16). Pure, O(1). */
export function personalMcpExplicitlyOff({ nativeToolAccess, nativeCapabilities }: {
  readonly nativeToolAccess?: boolean | undefined; readonly nativeCapabilities?: Partial<NativeCapabilities> | undefined;
}, _optional: Record<string, never> = {}): boolean {
  return nativeToolAccess === false || nativeCapabilities?.userMcp === false;
}
