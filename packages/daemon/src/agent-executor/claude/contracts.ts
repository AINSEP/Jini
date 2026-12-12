import type { AgentRuntimeStrategies } from '../../ports/agent-runtime.js';

type ConfigDirSlot = NonNullable<AgentRuntimeStrategies['configDir']>;
/** Match the injected config-directory staging slot, including exact optional seam semantics. */
export type ClaudeConfigDirIsolationOptions = NonNullable<NonNullable<Parameters<ConfigDirSlot['stage']>[1]>['seams']>;

/** Staged directory returned by the injected configuration strategy. */
export type PreparedClaudeConfigDir = Awaited<ReturnType<ConfigDirSlot['stage']>>;
/** Filesystem seams accepted by that same strategy. */
export type ClaudeConfigDirSeams = Required<ClaudeConfigDirIsolationOptions>;

export interface ConfigIsolationOptions {
  /**
   * Finding 1 of SEC-assistant-env-isolation-2026-09-07's injectable filesystem seams — see
   * {@link ClaudeConfigDirIsolationOptions}'s own doc. This bag itself is still NOT a gate (supplying
   * it only lets a test observe/replace the real filesystem calls); whether staging happens AT ALL is
   * now {@link claudeConfigDirIsolationEnabled}'s job — see that field's doc for why the two were
   * split apart instead of overloading this one's presence as the switch.
   * @default the real `fs.promises.mkdtemp`/`readFile`/`rm` — no real disk I/O for every def other
   * than `claude`, matching this factory's "no real filesystem by default in tests" convention.
   */
  readonly claudeConfigDirIsolation?: ClaudeConfigDirIsolationOptions;
  /**
   * The actual on/off switch for Finding 1's `CLAUDE_CONFIG_DIR` isolation (see
   * {@link prepareClaudeConfigDirIfNeeded}'s doc for the staging behavior this gates). Split out as
   * its own boolean rather than reusing {@link claudeConfigDirIsolation}'s presence, because that bag
   * is a test-seam-injection convention shared with every other `*IsolationOptions`/`*Seams` field in
   * this file (see `mcpJsonInjection`'s own "NOT a gate" precedent) — overloading it here would mean a
   * host that only wants to override `mkdtemp` for a test silently also flips production behavior.
   *
   * @default `false`. This DEFAULTS OFF, which reopens the leak Finding 1 closed (the spawned
   * `claude` child again reads the operator's real `~/.claude` — skills, plugins, memory index, and
   * whatever tool grant that directory carries) — **not a regression discovered later, a deliberate
   * rollback landed the same day as the isolation fix itself.** Reason: on macOS the Keychain login
   * `claude auth status` reports is keyed to `CLAUDE_CONFIG_DIR` (see {@link
   * prepareClaudeConfigDirForRun}'s doc), and no caller of this factory was passing a credential of
   * its own (`AgentExecutorRunInput.credentialEnv`) when Finding 1 landed unconditionally — so every
   * isolated child ran unauthenticated and the assistant reported "Not logged in" on its default
   * runtime. A host that provisions a real `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN` via
   * `credentialEnv` (both outrank Keychain login in Claude Code's own auth precedence, so an isolated,
   * still-logged-in child needs no access to the operator's personal Keychain entry at all) should
   * flip this back on — the mechanism itself is unchanged and was already proven live
   * (2026-09-07); only the default changed.
   */
  readonly claudeConfigDirIsolationEnabled?: boolean;
}

/** Keep the host-facing option type available to callers of the definition module. */
export type ClaudeExecutorOptions = ConfigIsolationOptions;
