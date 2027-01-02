/**
 * @module types
 *
 * The central, product-neutral contract for this package: `RuntimeAgentDef`
 * declaratively describes how to detect, authenticate, and spawn a single
 * coding-agent CLI (Claude Code, Codex, Cursor, Aider, AMR, …). Everything
 * else in `@jini-ai/agent-runtime` — the registry, detection, launch, and
 * stream-parsing modules — operates on this type or on `DetectedAgent`, its
 * runtime-probed sibling.
 *
 * Ported from OD's `apps/daemon/src/runtimes/types.ts`. Product-neutral
 * as found — see `archived provenance ledger` for the full provenance table.
 */
import type { AgentModelDiscoveryPort, ModelCatalogSnapshot, RuntimeEnv, RuntimeModelOption, RuntimeReasoningOption } from './model-catalog.js';
import type { NativeToolPolicyInput } from './native-tool-policy.js';
import type { LiveChatCapability } from './live-chat.js';
import type { AgentServiceFailureCode } from './launch.js';

export type RuntimeModelSource = 'live' | 'fallback';

export type McpBridgeMechanism = 'config-file' | 'acp-merge' | 'env-content' | 'staged-home' | 'env-passthrough';

/**
 * Declares that a runtime carries its reasoning-effort choice INSIDE the model
 * id — as a trailing `-<level>` on the slug — rather than in a flag of its own.
 *
 * The distinction is not cosmetic, and it is why this is a separate field from
 * `RuntimeAgentDef.reasoningOptions` rather than another shape of it:
 *
 *   - A `reasoningOptions` def (claude, codex) has ONE effort vocabulary that
 *     applies to every model it can run, and the chosen level travels to the
 *     CLI as its own argv (`--effort high`, `-c model_reasoning_effort="high"`)
 *     via `RuntimeBuildOptions.reasoning`.
 *   - A `reasoningInModelId` def (antigravity) has NO effort flag at all. Its
 *     level is already part of `--model`'s value, so `buildArgs` emits nothing
 *     extra, and — critically — **the available levels differ per base model**.
 *     Verified live against `agy models` (v1.1.25): `gemini-3.8-flash` has
 *     high/medium/low, `gemini-3.1-pro` has ONLY high and low,
 *     `gpt-oss-120b` has only medium, and `claude-sonnet-4-6` has none.
 *     `agy --model gemini-3.1-pro-medium` is rejected outright.
 *
 * So this field declares only the suffix VOCABULARY — which trailing tokens
 * are effort levels at all, in the order a picker should offer them. Which of
 * them exist for a given base model is DERIVED from that runtime's own model
 * list (live or fallback), never listed here: a hand-written per-model table
 * would be a second copy of the CLI's catalog, free to drift the moment
 * upstream adds a variant.
 *
 * `levels` doubles as the guard against over-parsing: `claude-opus-4-6-thinking`
 * ends in `-thinking`, which is NOT an effort level, so it must stay part of
 * the base id. Only a trailing token that appears in `levels` is a level.
 */
export type RuntimeReasoningInModelId = {
  /** The recognized effort suffixes, in picker display order. */
  levels: readonly RuntimeReasoningOption[];
};

export type RuntimeBuildOptions = NativeToolPolicyInput & {
  /** First line from the last successful version probe for this host and executable. */
  cliVersion?: string;
  /** Executor-created per-run CLAUDE_CODE_TMPDIR; its /claude-<uid> child must fit 44 bytes. Absent grants no runtime scratch. */
  filesystemRuntimeTempBase?: string;
  /** Host folder boundary, independent of native grants; unsupported providers disclose the exception. */
  filesystemRoot?: string;
  /** Executor-created private temporary directory inside the host root; never a shared temp root. */
  filesystemTempDir?: string;
  /** Shared host/login temp roots denied even when child TMPDIR is replaced. */
  filesystemSharedTempRoots?: readonly string[];
  /** Executor-resolved CLI/runtime files; read-only exceptions for sandboxed commands. */
  filesystemRuntimeReadPaths?: readonly string[];
  /** Filesystem access level for a run with `filesystemRoot`. Omitted or `'restricted'` is the strict
   * hosted policy. `'local-full'` is for owner-only local chats: reads and writes anywhere, unfiltered
   * network, `open`/`osascript`, but credential stores stay denied and the agent's own settings and MCP
   * config stay write-denied. Never use it for hosted or shared sessions. */
  filesystemAccess?: 'restricted' | 'local-full';
  /** Host-validated owner-picked folders outside filesystemRoot: natively readable, never writable. */
  filesystemReadOnlyDirs?: readonly string[];
  /** Host-scoped capability flags; absent retains the published compatibility cache. */
  capabilities?: RuntimeCapabilityMap;
  /** Discovery supplied the entire selection. Neither a model nor an effort was requested. */
  selectionSource?: 'discovery';
  model?: string | null;
  reasoning?: string | null;
  // Text appended to the spawned CLI's own default system prompt (never replacing it), computed
  // by the caller's `PromptAugmenter.systemOverlay()` (the core port) if one is
  // configured. Delivery is centralized, not per-def: `@jini-ai/daemon`'s
  // `resolveSystemPromptOverlayDelivery` reads this value directly (not via a def's own `buildArgs`
  // options argument) and dispatches on the target def's `RuntimeAgentDef.systemPromptDelivery`
  // declaration — an `'append-flag'` def (e.g. `claude`) gets it as its own native argv flag; every
  // other def gets it prefixed onto the composed prompt text instead, so no def needs to read this
  // field itself to receive the overlay. `null`/`undefined`/empty means no overlay for this run —
  // identical to today's behavior.
  systemPromptOverlay?: string | null;
  /**
   * Tool names this run's CLI should refuse to execute, forwarded to whichever def-native flag
   * expresses a deny-list — today, `claude`'s own `--disallowedTools` (verified against installed
   * Claude Code 2.1.263: `--disallowedTools, --disallowed-tools <tools...>`, "Comma or
   * space-separated list of tool names to deny"). This is a `@jini-ai/agent-runtime`-level
   * *mechanism* only: no product's tool policy is baked in here (not one host's Bash-forbid opinion,
   * not anyone else's) — the caller decides which names to pass. A def whose CLI has no equivalent
   * flag simply ignores this field, same as `systemPromptOverlay` on a def with no overlay
   * delivery. `undefined`/empty means no restriction — byte-identical to today's behavior (every
   * tool the CLI's own grant already allows stays allowed).
   */
  disallowedTools?: readonly string[];
  /**
   * Same mechanism as {@link disallowedTools}, for a def-native explicit allow-list flag — today,
   * `claude`'s own `--allowedTools`. Rarely set alongside `disallowedTools` at once; the underlying
   * CLI decides how an allow-list and a deny-list interact when both are present.
   * `undefined`/empty means no restriction, same as today.
   */
  allowedTools?: readonly string[];
  /** Claude Code only. Disable all built-in tools for an MCP-only launch. */
  disableNativeBuiltins?: boolean;
  /**
   * Which of the CLI's own settings layers to load — today `claude`'s `--setting-sources`
   * (`user`, `project`, `local`). An EMPTY list loads none: no settings-file hooks, no plugins the
   * operator enabled for themselves, no personal model/effort defaults. For a host that embeds the
   * CLI as a product assistant, so the operator's personal setup (e.g. SessionStart hooks that
   * inject their own instructions) never reaches the product's runs. Unlike staging a separate
   * `CLAUDE_CONFIG_DIR`, this keeps the CLI's Keychain login. `undefined` = the CLI's default (all).
   */
  settingSources?: readonly string[];
  /**
   * Extra settings for this run — today `claude`'s `--settings <file-or-json>`, which the CLI applies
   * on top of (and independently of) {@link settingSources}. Lets a host that loads no settings layers
   * still hand the run the few it wants, e.g. one PreToolUse hook. `undefined`/empty = no flag.
   */
  settings?: string;
  /**
   * Browser integration for this run — today `claude`'s `--chrome` (true) / `--no-chrome` (false),
   * "Enable/Disable Claude in Chrome integration" in Claude Code 2.1.307's `-p --help`. A mechanism
   * only: the host decides. Probe-gated like `--effort`, so a CLI without the flag gets neither.
   * `undefined` = no flag, byte-identical to before; defs without `supportsChromeIntegration` ignore it.
   */
  chromeIntegration?: boolean;
};

export type RuntimeContext = {
  cwd?: string;
  /** Daemon-staged per-run CLI config directory. The `local-full` filesystem level denies the whole
   * directory to the agent's tools (it may hold a copied credential); the CLI process itself still reads it. */
  stagedConfigDir?: string;
  /** The host's own CLI config directory when an env override points it away from the default home location. */
  sourceConfigDir?: string;
  // True when the current chat run has at least one prior persisted
  // assistant message in the same conversation — i.e. this isn't the
  // first user turn. Plain-streaming adapters that support a "continue
  // the most recent conversation" CLI flag read this to decide whether to
  // resume the upstream agent's own session state instead of spawning a
  // fresh, context-free turn. Adapters that either have no resume flag or
  // recompose history into the prompt themselves ignore this field.
  hasPriorAssistantTurn?: boolean;
  // Daemon-owned path to a temp file where the adapter should write its
  // diagnostic log. Some adapters are silent on stdout/stderr for both
  // missing-auth AND quota-exhausted failures, so post-exit log inspection
  // is the only way to tell them apart. Adapters that don't have an
  // equivalent flag ignore this field; the caller cleans the file up after
  // reading.
  agentLogFilePath?: string;
  // Daemon-owned path to a temp file containing the composed prompt.
  // Adapters with `promptViaFile: true` read this instead of receiving the
  // prompt via argv or stdin. The caller creates the file before buildArgs
  // and removes it after the child exits.
  promptFilePath?: string;
  // Resume-capable adapters (resumesSessionViaCli) read these to decide
  // whether to continue the CLI's own session. `resumeSessionId` is the
  // stored id for this (conversation, agent) when a prior session exists;
  // the adapter passes it to the CLI's resume flag and the caller sends
  // only the latest user turn. When it is null/absent the adapter starts a
  // new session using `newSessionId` (a freshly minted id the caller also
  // persists) and the caller seeds it with the full transcript.
  resumeSessionId?: string | null;
  newSessionId?: string;
  // Absolute path to the `.mcp.json` `agent-executor.ts` is about to write for this run, set only
  // when `mcpJsonInjection` is configured AND `def.externalMcpInjection === 'claude-mcp-json'` —
  // i.e. only when the file is actually going to exist by spawn time. A `'claude-mcp-json'` def's
  // `buildArgs` reads this to pass `--strict-mcp-config --mcp-config <path>` explicitly instead of
  // relying on Claude Code's auto-discovery of `.mcp.json` from cwd, which requires an interactive
  // trust prompt neither a headless spawn nor this daemon can ever answer — confirmed live
  // (2026-07-30): auto-discovery left the MCP server connection stuck at `"pending"` forever, while
  // the identical config passed explicitly via `--mcp-config` connected immediately. Passing it
  // explicitly also implies `--strict-mcp-config`, which as a side effect closes the previously
  // separate "spawned CLI inherits the interactive user's own unrelated MCP servers" leak, since
  // Claude Code then uses ONLY the passed config. Absent (not just falsy) for every def other than
  // `'claude-mcp-json'` ones and for any run where `mcpJsonInjection` was never configured, so
  // `buildArgs` implementations that ignore unknown `RuntimeContext` fields see no behavior change.
  mcpJsonPath?: string;
};

export type RuntimeCapabilityMap = Record<string, boolean>;

export type RuntimeListModels = {
  args: string[];
  // Required, not optional: every real def that declares `listModels`
  // (codex, cursor-agent, grok-build, opencode) sets this explicitly, so an
  // `?? 5000` fallback in `detection.ts#fetchModels` was dead code for every
  // real caller. Making the field mandatory removes that branch instead of
  // padding a test around data that never occurs (see
  // `detection.ts`'s 2026-07-22 archived provenance ledger entry).
  timeoutMs: number;
  parse: (requiredArgs: { stdout: string }) => RuntimeModelOption[] | null;
};

export type RuntimePromptBudgetError = {
  code: 'AGENT_PROMPT_TOO_LARGE';
  message: string;
  bytes?: number;
  commandLineLength?: number;
  limit: number;
};

/**
 * How the caller should treat an adapter's raw stdout before text forwarding or structured parsing.
 *
 * Declared as a discriminated union rather than two independent flags
 * (`stdoutBuffering` + `sanitizeStdout`) on purpose: a sanitizer is only
 * *meaningful* on the buffered path, because a pattern to be redacted can
 * straddle two `'data'` chunks — the exact case that motivates buffering at
 * all. Two flat fields would let a def declare `sanitize` alongside live
 * streaming, where the caller could not honor it; the confidentiality gap
 * would then *look* closed in the def while leaking at runtime. The union
 * makes that combination unrepresentable.
 *
 * `undefined` on a def means `{buffering: 'live'}` — today's behavior for
 * every adapter, and the only sane default: a CLI that streams tokens should
 * reach the user as it streams.
 */
export type RuntimeStdoutPolicy =
  /**
   * Forward every stdout chunk to the client as it arrives. The default;
   * what a streaming CLI's own output cadence implies.
   */
  | { readonly buffering: 'live' }
  /** Sanitize complete stdout lines before live delivery; partial lines remain bounded by the host. */
  | { readonly buffering: 'line'; readonly sanitize: (requiredArgs: { fullText: string }) => string }
  /**
   * Accumulate every stdout chunk and forward the whole thing exactly once,
   * after the child process closes. For adapters that can print a secret
   * (e.g. an interactive OAuth URL) to stdout and *still exit 0*, where the
   * only safe moment to decide what the user sees is after the output is
   * complete.
   */
  | {
      readonly buffering: 'until-close';
      /**
       * Last transform applied to the fully-accumulated stdout before it is
       * emitted. Receives the concatenation of every chunk; returns what the
       * client may see. Must be pure and must not throw — the caller has
       * nothing better to fall back on than the unsanitized text, so a
       * throwing sanitizer is the leak it was added to prevent.
       */
      readonly sanitize?: (requiredArgs: { fullText: string }) => string;
    };

/**
 * Context for {@link RuntimeLock.acquire}, so a def can decide whether the
 * side effect its lock guards will happen for *this* spawn at all — and skip
 * serializing when it will not.
 */
export type RuntimeLockAcquireContext = {
  /**
   * The model id the caller is about to pass to `buildArgs` as
   * `RuntimeBuildOptions.model`; `undefined` when the caller selected none.
   */
  readonly model: string | undefined;
};

/**
 * Context for {@link RuntimeLockHold.waitForHandoff} — everything a def needs
 * to observe the spawned process confirming it consumed the guarded side
 * effect, without the caller handing over a `ChildProcess` (which would couple
 * `RuntimeAgentDef` to `node:child_process`'s process model for a concern that
 * is really just "did the child read the file yet").
 */
export type RuntimeLockHandoffContext = {
  /**
   * The temp path the caller staged into `RuntimeContext.agentLogFilePath`
   * for this spawn — `undefined` when the def did not declare
   * `needsAgentLogFile`, or the caller could not stage one.
   */
  readonly logFilePath: string | undefined;
  /** The same value {@link RuntimeLockAcquireContext.model} carried. */
  readonly model: string | undefined;
  /**
   * Aborts once the spawned process has exited. A def that polls for its
   * handoff signal should pass this straight into its poller so the poll
   * stops promptly instead of running out its own timeout against a log file
   * that will never grow again.
   */
  readonly processExited: AbortSignal;
};

/** A held {@link RuntimeLock}. See that type's doc for the release contract. */
export type RuntimeLockHold = {
  /**
   * Releases the lock. **Must be idempotent** — the caller invokes it on
   * whichever of `waitForHandoff` settling or process exit happens first, and
   * makes no attempt to suppress the second.
   */
  readonly release: () => void;
  /**
   * Resolves once the spawned process has demonstrably consumed the guarded
   * side effect, at which point the caller releases. Rejecting is treated
   * exactly like resolving (the caller releases either way — a lock held
   * forever because a watcher threw is worse than an early release).
   *
   * Omit it to hold the lock for the child's entire lifetime: the caller then
   * releases only on process exit.
   */
  readonly waitForHandoff?: (context: RuntimeLockHandoffContext) => Promise<void>;
};

/** One named value a provider needs, such as its API key or its region. */
export interface RuntimeProviderKeyField {
  /** The exact variable the CLI reads this value from. */
  readonly envName: string;
  readonly label: string;
  /** False for plain settings such as a region, resource name or host. */
  readonly secret: boolean;
  readonly required: boolean;
  readonly alsoReadFrom?: readonly string[];
}

/** One provider a CLI can use with its own API key. */
export interface RuntimeProviderKey {
  readonly providerId: string;
  /** The exact variable the CLI reads the key from. */
  readonly envName: string;
  readonly label: string;
  /** Where a person gets a key. */
  readonly helpUrl: string;
  /** Set when `helpUrl` is only the provider's documentation, not the page that makes a key. */
  readonly helpKind?: 'docs';
  /** Other names a host may already forward for this key. The CLI does not read them, so their value
   *  is passed under `envName` too when `envName` is absent. */
  readonly alsoReadFrom?: readonly string[];
  /** Only for a provider that needs more than one value. `envName` is then one of these. */
  readonly fields?: readonly RuntimeProviderKeyField[];
  /** Alternative credentials: at least one group of variable names must be filled in. */
  readonly requiredOneOf?: readonly (readonly string[])[];
}

/**
 * A def-declared mutex around a *process-global* side effect its `buildArgs`
 * performs — the case that exists today being an adapter with no `--model`
 * flag, whose model choice must instead be written into a single shared
 * settings file that the spawned CLI reads on its own startup. Two concurrent
 * runs of such an adapter race: run A writes model A, A spawns, B writes
 * model B, and *then* A's CLI reads the file — so A silently executes on B's
 * model.
 *
 * The caller's contract, in order:
 *   1. `acquire(...)` before `buildArgs` runs (which is what performs the
 *      side effect), awaiting the returned hold.
 *   2. spawn.
 *   3. `hold.waitForHandoff?.(...)` — and `hold.release()` on whichever of
 *      that settling or process exit comes first.
 *
 * Releasing on process exit is not a fallback, it is load-bearing: a
 * `waitForHandoff` that gives up polling means "I stopped watching", never
 * "the child definitely didn't read the file". Only exit proves the child can
 * no longer read it.
 */
export type RuntimeLock = {
  readonly acquire: (context: RuntimeLockAcquireContext) => Promise<RuntimeLockHold>;
};

// Static host definitions predate native model discovery; both ports remain opt-in.
export type RuntimeAgentDef = Partial<AgentModelDiscoveryPort> & {
  /** Native skill locations for discovery. Paths are relative to the named root, and reading them
   *  remains subject to the host's workspace and personal-settings policy. */
  readonly nativeSkills?: {
    readonly label: string;
    readonly locations: readonly { readonly root: 'workspace' | 'home'; readonly path: string }[];
  };
  /** Built-ins the adapter's CLI supports, subject to the run's permissions. */
  readonly runtimeCapabilities?: readonly ('imageGeneration' | 'webSearch' | 'webFetch' | 'fileWrite' | 'shell')[];
  /** This adapter enforces nativeToolAccess and emits normalized shell/edit tool_use events.
   * A host requesting the policy must fail closed when this capability is absent. */
  supportsNativeToolAccess?: boolean;
  /** A run with one native capability off starts without a private config home: the adapter turns off
   * what its CLI lets it and reports the rest. It promises less than `supportsNativeToolAccess`, so a
   * run with `nativeToolAccess: false` still needs that, a private home or consent. */
  limitsNativeCapabilities?: boolean;
  /** Missing/unknown isolation needs consent. A per-run claim must identify a verified CLI version and date
   * (`<cli>@<version>@<date>`) and carry `isolatedArgs`, which the daemon runs on the final argv of every
   * launch with personal MCP off: a false answer refuses the spawn (security review C, 2026-11-16). */
  mcpIsolation?: 'none' | 'no-client' | { readonly perRun: string; readonly isolatedArgs: (args: readonly string[]) => boolean };
  /** A fresh host-owned config home can enforce both MCP isolation and native capabilities for this definition. */
  supportsIsolatedNativeToolAccess?: boolean;
  /** The CLI protects explicit local access at or above this version. Absent means unsupported. */
  readonly localAccessProtection?: { readonly displayName: string; readonly minimumVersion: string };
  /** Native tools cannot be limited per run; the host must obtain explicit consent. */
  fullCliAccessOnly?: boolean;
  /** Translation key explaining this runtime’s full-access requirement to the user. */
  fullCliAccessNote?: string;
  /** The CLI ships a native subagent tool (e.g. Claude Code's Task/Agent) a run can delegate to.
   * Declarative only: hosts read it through `runtimeSupportsSubagents`, never by model name.
   * Absent = no native subagents. */
  supportsSubagents?: boolean;
  /** `buildArgs` honors `RuntimeBuildOptions.chromeIntegration` (today Claude Code's
   * `--chrome`/`--no-chrome`). Read through `runtimeSupportsChromeIntegration`; absent = unsupported. */
  supportsChromeIntegration?: boolean;
  id: string;
  name: string;
  bin: string;
  versionArgs: string[];
  fallbackModels: RuntimeModelOption[];
  /** False when the native CLI exposes only routing modes and cannot pin a concrete ID. */
  supportsConcreteModelSelection?: boolean;
  // Original freshness contract for the packaged lists.
  /**
   * `YYYY-MM-DD` — when this def's hardcoded `fallbackModels` list was last checked against the
   * vendor's own current list.
   *
   * Required (by `scripts/check-model-fallback-freshness.ts`, not by this type) of any def whose
   * fallback array is what a picker RENDERS when no live source answers. It exists because a
   * hand-written list of vendor model ids has no other way to fail: it drifts from reality the day
   * a model ships, and before this marker nothing anywhere went red when it did.
   *
   * Bump it only after actually comparing the list against a live source — the guard's MF3 rule
   * does that comparison for you whenever the relevant CLI is installed.
   */

  /**
   * `YYYY-MM-DD` — when this def's hardcoded `fallbackModels` list was last checked against the
   * vendor's own current list.
   *
   * Only for a def that hand-writes vendor model ids in `fallbackModels`; the shipped definitions
   * list only the CLI default and omit it. It exists because a hand-written list has no other way
   * to fail: it drifts from reality the day a model ships, and before this marker nothing anywhere
   * went red when it did.
   *
   * Bump it only after actually comparing the list against a live source — the guard's MF3 rule
   * does that comparison for you whenever the relevant CLI is installed.
   */
  fallbackModelsAssertedAt?: string;
  buildArgs: (
    requiredArgs: { prompt: string; imagePaths: string[] },
    optionalArgs?: { extraAllowedDirs?: string[]; options?: RuntimeBuildOptions; runtimeContext?: RuntimeContext },
  ) => string[];
  streamFormat: string;
  /** Reported money spans a session or one run; absent preserves per-run adapter behavior. */
  usageCostBasis?: 'session' | 'run';
  fallbackBins?: string[];
  versionProbeTimeoutMs?: number;
  helpArgs?: string[];
  capabilityFlags?: Record<string, string>;
  // Adapter reads the composed prompt from a caller-created temp file. This
  // is intentionally opt-in: stdin-capable adapters keep using
  // `promptViaStdin`, and argv-only adapters keep their argv budget guard
  // unless their CLI exposes an explicit prompt-file flag.
  promptViaFile?: boolean;
  promptViaStdin?: boolean;
  // Format for the user prompt fed via stdin. Default is plain text (the
  // entire prompt buffer goes in raw, then stdin is closed). When set to
  // 'stream-json' the caller writes a single JSONL line wrapping the prompt
  // as an Anthropic user message (so tool_result blocks can later be
  // injected into the same stdin without re-spawning the child). Only
  // honored for adapters that also set `promptViaStdin: true`.
  promptInputFormat?: 'text' | 'stream-json';
  eventParser?: string;
  /** Persist startup timing marks in the run event log. */
  recordStartupTimings?: boolean;
  env?: Record<string, string>;
  /** Providers whose API key a person can save for this CLI. Only these exact names receive a saved key. */
  providerKeys?: readonly RuntimeProviderKey[];
  listModels?: RuntimeListModels;
  fetchModels?: (
    requiredArgs: { resolvedBin: string; env: RuntimeEnv },
    optionalArgs?: { acpModelProbe?: AcpModelProbe },
  ) => Promise<RuntimeModelOption[] | null>;
  reasoningOptions?: RuntimeReasoningOption[];
  /**
   * The `reasoningOptions` level this CLI runs at when it is given no effort flag, for models whose
   * catalog row has no `RuntimeModelOption.defaultReasoning` of its own. Pickers preselect it and
   * `buildArgs` passes it explicitly when a launch names no level, so there is no "Default" entry
   * whose real level the user cannot see.
   */
  defaultReasoning?: string;
  /**
   * Narrows `reasoningOptions` to what the runtime's LIVE model list actually supports.
   *
   * Pure, and deliberately a function of the fetched models rather than a second network/CLI probe:
   * the data it reads (`RuntimeModelOption.reasoning`) was already parsed out of the same catalog
   * response `listModels`/`fetchModels` produced, so there is no extra I/O and no second source that
   * could disagree with the first.
   *
   * `detection.ts` calls it once per probe and, when it returns a non-empty list, that list replaces
   * the def's static `reasoningOptions` on the resulting `DetectedAgent`. Returning `null` (no live
   * model carried levels — an older CLI, a fallback list, an offline probe) leaves the static list
   * exactly as declared, so this can only ever ADD accuracy, never take the picker's effort choices
   * away.
   *
   * Stripped from `DetectedAgent` alongside the other closures — see `detection.ts#stripFns`.
   */
  deriveReasoningOptions?: (requiredArgs: { models: readonly RuntimeModelOption[] }) => RuntimeReasoningOption[] | null;
  /**
   * See {@link RuntimeReasoningInModelId}. Mutually exclusive with
   * `reasoningOptions` in practice: a def declaring both would tell a picker
   * that the same choice lives in two different places at once.
   *
   * Survives `detection.ts#stripFns` (plain data, no closure), so a UI reading
   * a `DetectedAgent` off the wire gets the vocabulary it needs to do the
   * per-base-model derivation itself.
   */
  reasoningInModelId?: RuntimeReasoningInModelId;
  /**
   * How this def's CLI/protocol receives user-supplied image attachments.
   * Supersedes the old `supportsImagePaths: boolean` field (which was never
   * actually read anywhere outside its own two defs' tests — a pure
   * documentation flag, not a gate on any real behavior): that boolean could
   * not express *how* a def receives an image, so a caller had no way to
   * apply the right mechanism per def, or to avoid applying two at once.
   *
   *   'native'      — the def's own protocol/CLI already carries the image
   *                    reference or bytes directly (an ACP `resource_link`
   *                    prompt block, pi-rpc's base64 `images` field, a
   *                    dedicated CLI flag like qoder's `--attachment`, …).
   *                    The daemon must NOT also augment the prompt text or
   *                    widen `extraAllowedDirs` for these — the def's own
   *                    code path already delivers the image, and doing both
   *                    would deliver the same image twice.
   *   'prompt-path'  — the CLI has no dedicated image mechanism, but CAN
   *                    read a local file once its path is named in the
   *                    prompt text (confirmed for Claude Code by a live
   *                    `claude -p` probe — see `defs/claude/index.ts`'s module
   *                    doc). The caller (`@jini-ai/daemon`'s
   *                    `image-prompt-delivery.ts`) appends an
   *                    attachment-naming section to the prompt and widens
   *                    `extraAllowedDirs` with each image's containing
   *                    directory before `buildArgs` runs.
   *   'unsupported'  — the CLI has no way to receive an image at all.
   *                    Distinct from `undefined` on purpose: `undefined`
   *                    means "not yet audited for image support", not "this
   *                    CLI genuinely cannot do it" — a caller must not treat
   *                    the two as equivalent.
   *
   * `undefined` (the default for most defs today) is the same as before this
   * field existed: no def-specific image handling is applied, and images are
   * silently dropped exactly as they were previously — unchanged behavior.
   */
  imageDelivery?: 'native' | 'prompt-path' | 'unsupported';
  maxPromptArgBytes?: number;
  /**
   * Declares that `buildArgs` emits the composed prompt verbatim as its LAST argv element. Only an
   * argv-bound def (no `promptViaStdin`/`promptViaFile`) may declare it; an executor uses it to fit a
   * host-supplied shorter prompt variant into the same argument slot without rebuilding the argv.
   * `undefined` means the prompt's argv position is not promised, so no variant is ever substituted.
   */
  readonly argvPromptPosition?: 'last';
  // RESTORED (merge-fix 1202): the restored ACP MCP assembly (`agent-runtime/src/mcp.ts`) reads this.
  mcpDiscovery?: string;
  // How the caller forwards the user's external MCP servers to this
  // runtime at spawn time. The shape of the injection is one of a small
  // set of strategies, each of which the spawn pipeline knows how to apply:
  //
  //   'claude-mcp-json'      — write `.mcp.json` into the managed
  //                            project cwd (Claude Code auto-loads it).
  //   'acp-merge'            — merge stdio entries into the existing
  //                            `mcpServers` array of an ACP launch
  //                            descriptor.
  //   'opencode-env-content' — serialise to OpenCode's `mcp` config
  //                            schema and hand it through
  //                            `OPENCODE_CONFIG_CONTENT` in the spawn env.
  //   'mimo-env-content'     — same schema as opencode-env-content but
  //                            emitted under MiMo's own env namespace.
  //   'codex-toml'           — Codex CLI has no per-run `--mcp-config`-shaped
  //                            flag; its own native MCP config is a
  //                            `[mcp_servers.<name>]` TOML table under
  //                            `CODEX_HOME` (`~/.codex/config.toml` by
  //                            default). The caller relocates `CODEX_HOME`
  //                            to a fresh, run-scoped scratch directory
  //                            (never the real one) carrying a TOML config
  //                            seeded from the real install plus this run's
  //                            bridge table, and a best-effort copy of the
  //                            real `auth.json` so the spawned CLI is still
  //                            logged in. See `@jini-ai/daemon`'s
  //                            `agent-executor.ts` (`prepareCodexHomeForRun`)
  //                            for why a relocated `CODEX_HOME` — not
  //                            `codex mcp add`, which mutates the operator's
  //                            real global config — is the mechanism, and for
  //                            the live verification that this never blocks
  //                            on an interactive trust/login prompt.
  //   'env-passthrough'      — for a CLI whose MCP client is a GLOBAL,
  //                            statically pre-registered stdio server (no
  //                            per-run `--mcp-config` flag, no relocatable
  //                            home directory), but which DOES inherit its
  //                            spawning parent's process environment down to
  //                            that stdio child. There is nothing to write or
  //                            relocate per run — the operator registers the
  //                            bridge server once, out of band, into the
  //                            CLI's own persistent global config (verified
  //                            live for `agy`/Antigravity: `~/.gemini/
  //                            config/mcp_config.json`, unrelated to and
  //                            never touched by this strategy) — so the
  //                            caller's only per-run job is delivering the
  //                            bridge entry's `env` (the same
  //                            `JINI_RUN_ID`/`JINI_DAEMON_URL`/
  //                            `JINI_DAEMON_TOKEN` triple every other
  //                            strategy carries) directly onto the spawned
  //                            CLI's own OS environment, for the CLI's own
  //                            child to inherit in turn. See `packages/agent-runtime/src/defs/antigravity/index.ts`'s own doc
  //                            for the live
  //                            evidence this inheritance chain actually
  //                            works end to end (`server/discover` →
  //                            `initialize` → `tools/list` observed against
  //                            a real spawn). Distinct from
  //                            `'opencode-env-content'`/`'mimo-env-content'`:
  //                            those pack a serialized config *document*
  //                            into one named env var; this strategy sets
  //                            the flat credential vars themselves, with no
  //                            document and no CLI-specific schema.
  //
  // Leave undefined for adapters that have no native MCP transport wired
  // yet.
  externalMcpInjection?:
    | 'external-driver' // Test-only in-process client of the run's authenticated bridge routes.
    | 'claude-mcp-json'
    | 'acp-merge'
    | 'opencode-env-content'
    | 'mimo-env-content'
    | 'codex-toml'
    | 'env-passthrough';
  /** CLI explicitly supports authenticated Streamable HTTP MCP; independent of stdio delivery. */
  mcpHttp?: boolean;

  // How a caller-supplied `RuntimeBuildOptions.systemPromptOverlay` reaches this def's CLI — same
  // "declare a strategy, dispatched centrally" shape as `externalMcpInjection` above, keyed off
  // this field by `@jini-ai/daemon`'s `resolveSystemPromptOverlayDelivery` (the single dispatch
  // point; see its own doc), never by `def.id`.
  //
  // Leave undefined (the default, and every def's behavior before this field existed) for the
  // universal fallback: the caller prefixes the overlay directly onto the composed prompt text,
  // inside <system-instructions> before the user's request on EVERY turn, including resumes.
  // This fallback has user-message priority; native system/developer delivery is preferred. No def code
  // change needed to receive it. The one thing a def with no declared strategy must still get
  // right in its own semantics is unaffected: this only changes what `buildArgs`'s `prompt`
  // argument already contains, not how the def uses it.
  //
  //   'append-flag' — the CLI has its own append-only system-prompt argv flag (appends to the
  //                   CLI's own default instructions, never replaces them — a def whose only
  //                   native mechanism *replaces* the CLI's baked-in instructions instead should
  //                   NOT declare this strategy; leave it undefined and take the prefix fallback,
  //                   which is strictly safer than silently discarding the CLI's own defaults).
  //                   `flag` names the argv flag. `capabilityKey`, when present, names the
  //                   `capabilityFlags`/`agentCapabilities` key gating it (an older CLI build
  //                   rejects an unknown flag with exit 1 — see `defs/claude/index.ts`'s own doc on this
  //                   exact hazard); omit it only for a flag already confirmed unconditionally
  //                   present (e.g. `pi`'s pre-existing, already-in-use `--append-system-prompt`).
  //   'config-override' — a CLI config flag accepts key=<TOML string> for native instructions.
  //                   The daemon quotes the overlay and sends it on every run, including resumes
  //                   (Codex: -c developer_instructions=...). This adds developer instructions
  //                   without replacing the runtime's built-in system prompt.
  //   'env-var'     — the CLI reads a dedicated env var as its own system-prompt-append hook
  //                   (`reasonix`'s `REASONIX_ACP_SYSTEM_APPEND` — see `defs/reasonix/index.ts`'s own
  //                   doc for why this shape, distinct from `append-flag`, exists at all: the
  //                   original OD source read this env var directly and there is no argv
  //                   equivalent). `varName` is set verbatim to the overlay text — never merged
  //                   with an existing value, since this is a dedicated single-purpose var, not a
  //                   shared config channel like `externalMcpInjection`'s env-content strategies.
  //                   Delivered on every turn like `append-flag` (an env var read at spawn time is
  //                   no more "stored history" than an argv flag is), and with no capability gate:
  //                   an unrecognized env var is inert to a CLI, not a fatal "unknown option".
  //
  //   'config-instructions-file' — the CLI reads a config document's `instructions` array (file
  //                   paths or remote URLs — never inline text; confirmed live an inline string is
  //                   silently ignored) and appends each file's content to its own defaults, never
  //                   replacing them (`opencode` — see `defs/opencode/index.ts`'s own doc for the full
  //                   live-verification transcript: honored, append-not-replace, and coexists with
  //                   the `mcp` key the same document may already carry, all confirmed against a
  //                   real installed CLI, not inferred from docs). `varName` names the env var
  //                   carrying the config document (the SAME var `externalMcpInjection`'s
  //                   `'*-env-content'` strategies use — duplicated here rather than cross-read from
  //                   that field, so this strategy stays self-contained: a def wanting this
  //                   mechanism without also using the MCP env-content strategy needs no unrelated
  //                   declaration just to make the dispatch work). The daemon stages the overlay to
  //                   a temp file per run (an inline string will not do — see above) and merges its
  //                   path into the array, never clobbering an existing entry (`@jini-ai/daemon`'s
  //                   `mergeEnvContentInstructions`, mirroring `mergeEnvContentMcpConfig`'s "merge,
  //                   never clobber" discipline for the sibling `mcp` key in the same document).
  //                   Delivered on every turn like `append-flag`/`env-var` — confirmed live that
  //                   `instructions` is re-read fresh from the env on every spawn, even a
  //                   `-s <id>`-resumed turn, so nothing here is ever baked into the CLI's own
  //                   persisted session state.
  systemPromptDelivery?:
    | { readonly strategy: 'append-flag'; readonly flag: string; readonly capabilityKey?: string }
    | { readonly strategy: 'config-override'; readonly flag: string; readonly key: string }
    | { readonly strategy: 'env-var'; readonly varName: string }
    | { readonly strategy: 'config-instructions-file'; readonly varName: string };
  /** Supports a command hook supplying short child startup context. */
  subagentStartHook?: boolean;
  installUrl?: string;
  docsUrl?: string;
  // When `false`, a model picker should hide the "Custom (fill below)"
  // option and the associated free-text input. Use this for agents whose
  // CLI does not actually accept a free-form model id (e.g. a CLI whose
  // model is chosen server-side, or one that routes model selection
  // through advertised ACP model choices and rejects free-form ids).
  // Defaults to allowing custom input (undefined === true) so most
  // adapters keep today's UX.
  supportsCustomModel?: boolean;
  /**
   * When `true`, a saved model id is kept and passed to the CLI although the catalog does not list
   * it, while `supportsCustomModel: false` still offers no free-text entry. For a CLI that refuses
   * an unknown model id itself, so a stale saved id fails there with the CLI's own message.
   */
  keepsSavedModel?: boolean;
  /** A definition may require scoped catalog evidence before accepting an explicit model. */
  validateLaunchModel?: (required: { model: string; catalog: ModelCatalogSnapshot }) => string | null;
  /** The model the CLI's own record says a session last ran on, for a host that saved none.
   * Reads that one field within fixed bounds; `undefined` when the record does not say. Rejects when it cannot be read. */
  readSessionModel?: (required: { sessionId: string; env: RuntimeEnv }) => Promise<string | undefined>;
  // When `true`, the caller trusts this adapter's CLI to carry its own
  // multi-turn conversation memory across spawn invocations. A chat
  // composer built on this package should skip resending the rendered
  // transcript on follow-up turns and send just the latest user message —
  // see the RuntimeContext.hasPriorAssistantTurn comment for why
  // double-context can otherwise loop a discovery-form-shaped protocol.
  resumesSessionViaCli?: boolean;
  // "Always on" support (design 2026-12-14 §12). Absent: derived by `resolveLiveChatCapability`
  // (`resume` + `record-only` for `resumesSessionViaCli` defs, else `none` + `record-only`).
  // Only a def whose live transport can disable every tool for one turn may declare `peerTurns: 'gated'`.
  liveChat?: LiveChatCapability;
  // How the resumable session id is obtained, for `resumesSessionViaCli`
  // adapters. The default (undefined/false) is "specify-style": the caller
  // mints `RuntimeContext.newSessionId` and the CLI is told to use it, so
  // the id the caller stores is the id it generated. When `true` the
  // adapter is "capture-style": the CLI generates its OWN session id and
  // reports it on the stream, so the caller must capture that id from the
  // parsed stream (surfaced as a `status` event's `sessionId`) and persist
  // THAT as the resume handle — `newSessionId` is not passed to the CLI.
  capturesSessionIdFromStream?: boolean;
  /**
   * Recognizes the CLI's own report that the session it was asked to resume is gone. `line` is one
   * line of the CLI's error output, without terminal control sequences; `sessionId` is the handle
   * the run tried to resume. Callers ask only for resumed runs, and never pass assistant text.
   * A match tags the run error `details.kind: 'resume_failed'`, as ACP adapters already do.
   * Absent: this adapter's lost-session errors stay unclassified.
   */
  isLostSessionError?: (required: { line: string; sessionId: string }) => boolean;
  /**
   * For a CLI that can fail without saying why on its streams: looks the reason up where the CLI
   * did record it. Called synchronously at close, only for a failed run with no error yet, with
   * the environment the child was launched with, its session id and its start time (epoch ms).
   * Return null unless the reason is certainly this run's; the caller redacts `message`.
   */
  readRunFailure?: (required: { env: Readonly<Record<string, string | undefined>>; sessionId: string; since: number }) =>
    { code: AgentServiceFailureCode; message: string } | null;
  /** A provider error still at the end of a quiet session log. Later activity invalidates it. */
  readQuietFailure?: (required: { env: Readonly<Record<string, string | undefined>>; sessionId: string; since: number; before: number }) =>
    { code: AgentServiceFailureCode; message: string } | null;
  // ACP-runtime analogue of capture-style resume: the agent talks an
  // ACP-shaped JSON-RPC protocol and can restore sessions when its handshake
  // advertises `session/resume` or `session/load`. The caller persists the
  // durable upstream handle and supplies the full fallback prompt alongside a
  // resume attempt. A structured `resume_failed` error lets the caller reseed
  // when a saved session could not be restored. Kept distinct from `resumesSessionViaCli` /
  // `capturesSessionIdFromStream` because the capture + resume transport
  // is the ACP result, not a `--session-id` flag or a stream `status`
  // event.
  resumesSessionViaAcpLoad?: boolean;
  // Optional name of a caller-process environment variable that overrides
  // the default model id when the chat run reaches the spawn layer with
  // null or the synthetic 'default'. Used by adapters whose CLI rejects
  // 'default' so an operator can swap the hardcoded fallback without a
  // code change. The value must be present in the caller's `process.env`;
  // per-agent configured env values that only reach the spawned child are
  // NOT consulted here.
  defaultModelEnvVar?: string;
  // Agent-recommended override for a chat-run inactivity watchdog the
  // caller may run. The watchdog observes child stdout/stderr/SSE
  // activity, not real CPU progress, so agents whose CLIs go silent for
  // long stretches during legitimate work need a longer ceiling than
  // whatever global default the caller applies. Callers may still allow an
  // operator override via their own env var — that wins.
  inactivityTimeoutMs?: number;
  // Declarative authentication probe. When set, detection spawns
  // `<bin> <args>` after the version check and classifies the combined
  // stdout/stderr to derive `authStatus`. An adapter opts in by declaring
  // a cheap, side-effect-free status/whoami command. Adapters WITHOUT this
  // field are never actively probed for auth — their auth status is only
  // inferred later from a real chat failure's error text (see
  // `classifyAgentServiceFailure`).
  authProbe?: {
    args: string[];
    timeoutMs?: number;
  };
  // Format for the `env` field in ACP `session/new` → `mcpServers[].env`.
  // `'array'` (default) emits `[{name, value}]`. `'map'` emits
  // `{"KEY": "val"}` — used by ACP implementations that expect the
  // standard MCP `map[string]string` shape. Leave `undefined` (defaults to
  // 'array') for all other agents.
  acpMcpEnvFormat?: 'array' | 'map';
  // Asks the caller to stage a temp file and hand its path over as
  // `RuntimeContext.agentLogFilePath` before `buildArgs` runs — the exact
  // opt-in shape `promptViaFile` already uses for the prompt file, for the
  // same reason: `buildArgs` cannot invent a path the caller must also be
  // able to read and delete. Only useful for adapters whose CLI takes a
  // diagnostic-log flag (`agy --log-file <path>`); every other def leaves
  // this unset and its `runtimeContext.agentLogFilePath` stays `undefined`.
  //
  // The caller owns the file's whole lifetime and removes it after the child
  // exits, on every path — a leaked log can hold whatever the CLI chose to
  // write into it, including auth material.
  needsAgentLogFile?: boolean;
  // How the caller must treat this adapter's raw stdout — see
  // {@link RuntimeStdoutPolicy}. `undefined` means live per-chunk forwarding,
  // which is what every adapter did before this field existed.
  //
  // Previously consulted only for plain output: parsed protocols were assumed to need no
  // byte buffering. Structured errors can also contain sign-in URLs, so child stdout honors
  // this before parsing. ACP/pi-rpc still own their transport framing.
  stdoutPolicy?: RuntimeStdoutPolicy;
  // A mutex the caller must hold across this adapter's `buildArgs` →
  // spawn → CLI-reads-the-side-effect window — see {@link RuntimeLock} for
  // the full contract and the concrete race it exists to close. Left unset
  // by every adapter whose `buildArgs` is pure.
  runtimeLock?: RuntimeLock;
};

export interface AcpModelProbeRequest {
  bin: string;
  args: string[];
  cwd?: string;
  env?: RuntimeEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  clientName?: string;
  clientVersion?: string;
  defaultModelOption?: RuntimeModelOption;
}

export interface AcpModelProbe {
  detectModels(requiredArgs: Pick<AcpModelProbeRequest, 'bin' | 'args'>,
    optionalArgs?: Omit<AcpModelProbeRequest, 'bin' | 'args'>): Promise<RuntimeModelOption[]>;
  /** Optional metadata capability preserves a native current selection without guessing from order. */
  detectMetadata?(requiredArgs: Pick<AcpModelProbeRequest, 'bin' | 'args'>,
    optionalArgs?: Omit<AcpModelProbeRequest, 'bin' | 'args'>): Promise<{ models: RuntimeModelOption[]; currentModelId: string | null }>;
}
