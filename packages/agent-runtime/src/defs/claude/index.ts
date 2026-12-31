import { loadMmdRouteModels } from '../../mmd-routes.js';
import { loadAnthropicLiveModels, mergeLiveModels } from '../../anthropic-live-models.js';
import { loadClaudeCodeModels } from '../../claude-code-models.js';
import { resolveNativeCapabilityDenies, resolveNativeToolDenies } from '../../native-tool-policy.js';
import { CLAUDE_FILESYSTEM_MINIMUM_VERSION } from './filesystem-version.js';
import { claudeFilesystemSettings, validateFilesystemLaunch, validateReadOnlyExtraDirs } from '../../claude-filesystem-policy.js';
import { createAgentModelDiscovery } from '../../model-discovery-native.js';
// Reasoning's synthetic Default keeps its own label, separate from the model default: that was
// the old picker. The picker levels and per-model defaults now live in effort.ts, with no Default.
import { CLAUDE_DEFAULT_EFFORT, CLAUDE_REASONING_OPTIONS, claudeDefaultEffort } from './effort.js';
/**
 * Claude Code has no dedicated image-attachment flag. imageDelivery: 'prompt-path' makes the
 * executor append local image paths to the prompt and add their directories to extraAllowedDirs;
 * buildArgs then grants --add-dir access so the CLI can read them itself. Native-delivery defs
 * must not also receive this augmentation; see RuntimeAgentDef.imageDelivery for that contract.
 * A filesystemRoot launch instead validates these directories and omits --add-dir entirely;
 * hosts must stage attachments inside that root (owner boundary introduced 2026-10-23).
 */
import { addDirArgs, permissionModeArgs, resolveCapabilities, sessionArgs } from '../claude-compatible-args.js';
import { buildClaudeMcpConfigArgs, claudeArgsIsolateMcp, DEFAULT_MODEL_OPTION, nonDefaultFlag } from '../shared.js';
import type {
  RuntimeAgentDef,
  RuntimeBuildOptions,
  RuntimeCapabilityMap,
  RuntimeContext,
  RuntimeModelOption,
} from '@jini-ai/core/contracts/agents';

/**
 * The levels `buildArgs` forwards to `claude --effort`, as the CLI itself reports them when given an
 * unknown one. Anything outside this set is replaced by the model's default level rather than
 * forwarded: the CLI answers an unrecognized level with a stderr warning and then runs at its
 * default, so passing one through would look like the setting applied while silently doing nothing.
 */
const CLAUDE_EFFORT_LEVELS: ReadonlySet<string> = new Set(CLAUDE_REASONING_OPTIONS.map(option => option.id));

/**
 * The list a picker renders when nothing live is available — no `~/.config/mms/model-routes.json`,
 * the CLI's own picker catalog unreadable (see `claude-code-models.ts`), and no `ANTHROPIC_API_KEY`
 * in the agent's environment or a failed live call. Native discovery owns the live sources.
 * Historically every live source was unioned on top of this list. Packaged hints are now
 * offline-only: successful native discovery can remove retired models.
 *
 * Ordered current-first, then the still-active-but-superseded generations, which are KEPT rather
 * than dropped — an installed CLI may be pinned to one via its own config, and removing a working
 * selection out from under a user is worse than listing it last.
 *
 * The current picker cache was rechecked on 2026-10-07; its four newer selectable IDs are
 * included first. Opus 5.6 and Sonnet 5.6 were added above them on 2026-12-21, after Claude Code's
 * model-config documentation listed both. The previous verification below still explains why older IDs remain.
 * Every older id below is verified present in the installed Claude Code binary's own embedded model
 * table (2.1.261), and `claude-fable-5-1` is additionally the value in `~/.claude.json`'s
 * server-fetched `additionalModelOptionsCache`. `claude-fable-5-mythos-5` appears in the binary but
 * NOT in that server-fetched picker list, so it is deliberately omitted: an id in the binary is not
 * evidence it is a selectable model.
 *
 * The `[1m]` long-context suffix the server-fetched cache carries on `claude-fable-5-1` is dropped
 * here on purpose — `models.ts#sanitizeCustomModel` rejects brackets, and `claude --help` documents
 * the bare full name as the accepted `--model` form.
 *
 * **This list WILL go stale, and that is now a detectable event rather than a silent one** — see
 * `fallbackModelsAssertedAt` on the def below and `scripts/check-model-fallback-freshness.ts`.
 */
const CLAUDE_FALLBACK_MODELS: RuntimeModelOption[] = [
  DEFAULT_MODEL_OPTION,
  { id: 'fable', label: 'Fable (alias)' },
  { id: 'sonnet', label: 'Sonnet (alias)' },
  { id: 'opus', label: 'Opus (alias)' },
  { id: 'haiku', label: 'Haiku (alias)' },
  // Current picker cache additions; older selectable IDs remain below for pinned installs.
  { id: 'claude-opus-5-6', label: 'claude-opus-5-6' },
  { id: 'claude-sonnet-5-6', label: 'claude-sonnet-5-6' },
  { id: 'claude-opus-5-5', label: 'claude-opus-5-5' },
  { id: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5' },
  { id: 'claude-haiku-5-5', label: 'claude-haiku-5-5' },
  { id: 'claude-haiku-4-5-20251001', label: 'claude-haiku-4-5-20251001' },
  { id: 'claude-fable-5-2', label: 'claude-fable-5-2' },
  { id: 'claude-fable-5-1', label: 'claude-fable-5-1' },
  { id: 'claude-fable-5', label: 'claude-fable-5' },
  { id: 'claude-opus-5', label: 'claude-opus-5' },
  { id: 'claude-sonnet-5', label: 'claude-sonnet-5' },
  { id: 'claude-haiku-4-5', label: 'claude-haiku-4-5' },
  { id: 'claude-opus-4-8', label: 'claude-opus-4-8' },
  { id: 'claude-opus-4-7', label: 'claude-opus-4-7' },
  { id: 'claude-opus-4-6', label: 'claude-opus-4-6' },
  { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6' },
  { id: 'claude-opus-4-5', label: 'claude-opus-4-5' },
  { id: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
].map(row => {
  // Each row carries the level Claude Code runs it at with no `--effort`, for the picker to preselect.
  const level = claudeDefaultEffort({ modelId: row.id });
  return level ? { ...row, defaultReasoning: level } : row;
});

// `--effort` is newer than `--model`, so it gets the same probe gate as
// `--include-partial-messages`: an older build rejects an unknown option
// with exit 1, which kills the chat rather than degrading it.
// A launch with no level, or with a legacy one ('default', 'max'), still names the level it gets:
// the model's own default, so the run behaves as it did when the flag was omitted.
function claudeEffortArgs({ options, caps }: { options: RuntimeBuildOptions; caps: RuntimeCapabilityMap }): string[] {
  if (!caps.effort || options.selectionSource === 'discovery') return [];
  const reasoning = options.reasoning;
  if (typeof reasoning === 'string' && CLAUDE_EFFORT_LEVELS.has(reasoning)) return ['--effort', reasoning];
  const model = options.model && options.model !== DEFAULT_MODEL_OPTION.id ? options.model : '';
  if (!model && !reasoning) return [];
  return ['--effort', claudeDefaultEffort({ modelId: model }) ?? CLAUDE_DEFAULT_EFFORT];
}

// Finding 2 (SEC-assistant-env-isolation-2026-09-07): `RuntimeBuildOptions.disallowedTools`/
// `allowedTools` are a `@jini-ai/agent-runtime`-level *mechanism* only — no product policy is
// baked in here (see `types.ts`'s own doc on those fields). Verified against installed Claude
// Code 2.1.263's own `-p --help`: `--disallowedTools, --disallowed-tools <tools...>` /
// `--allowedTools, --allowed-tools <tools...>`. Placed last, after every other flag, so an
// omitted (default) value is a true no-op — every existing call site that never passes these
// options sees byte-identical argv to before this change.
function claudeToolPolicyArgs(options: RuntimeBuildOptions): string[] {
  const deniedTools = resolveNativeCapabilityDenies({
    ...(options.nativeCapabilities !== undefined ? { capabilities: options.nativeCapabilities } : {}),
    denied: resolveNativeToolDenies({ enabled: options.nativeToolAccess,
      ...(options.disallowedTools !== undefined ? { denied: options.disallowedTools } : {}) }, {}) }, {});
  const allowedTools = options.allowedTools ?? [];
  return [
    // Disable the entire built-in catalog so new tools cannot escape a static deny list.
    ...(options.disableNativeBuiltins ? ['--tools', ''] : []),
    ...(deniedTools.length > 0 ? ['--disallowedTools', ...deniedTools] : []),
    ...(allowedTools.length > 0 ? ['--allowedTools', ...allowedTools] : []),
  ];
}

/** Share the blank-source policy with explicit personal MCP staging. */
export function claudeSettingSourcesAreBlank({ options }: { options: RuntimeBuildOptions }, _optional = {}): boolean {
  return options.nativeCapabilities?.userSettings === false || Boolean(options.filesystemRoot) || options.settingSources?.length === 0;
}

// See `RuntimeBuildOptions.settingSources`. Probe-gated like `--effort`: an older build
// rejects an unknown option with exit 1, which would kill the chat rather than degrade it.
function claudeSettingSourcesArgs({ options, caps }: { options: RuntimeBuildOptions; caps: RuntimeCapabilityMap }): string[] {
  if (options.nativeCapabilities?.userSettings === false) {
    // This is an explicit restriction, not an optional enhancement: do not probe it away.
    return ['--setting-sources', '', '--disable-slash-commands'];
  }
  // An explicit empty source list is a host isolation policy, not an optional enhancement.
  if (claudeSettingSourcesAreBlank({ options })) return ['--setting-sources', ''];
  if (options.settingSources !== undefined && caps.settingSources) {
    return ['--setting-sources', options.settingSources.join(',')];
  }
  return [];
}

// See `RuntimeBuildOptions.chromeIntegration`. Probe-gated like `--effort`: `--chrome`/`--no-chrome`
// are newer than `--model`, and an older build rejects an unknown option with exit 1, which would
// kill the chat rather than degrade it. Undefined emits nothing, so existing argv is unchanged.
function claudeChromeArgs({ options, caps }: { options: RuntimeBuildOptions; caps: RuntimeCapabilityMap }): string[] {
  if (options.chromeIntegration === undefined || !caps.chrome) return [];
  return [options.chromeIntegration ? '--chrome' : '--no-chrome'];
}

/** Resolve the mandatory filesystem settings as one launch fragment, independently of parity.
 * Native file reads keep today's tool set; outside attachment grants fail before argv exists.
 * O(n) containment checks for n attachment paths, plus host-settings serialization.
 */
function claudeLaunchPolicy({ options, caps, extraAllowedDirs, imagePaths, runtimeContext }: {
  options: RuntimeBuildOptions; caps: RuntimeCapabilityMap; extraAllowedDirs: readonly string[];
  imagePaths: readonly string[]; runtimeContext: RuntimeContext;
}, _optional = {}) {
  if (options.filesystemRoot !== undefined) {
    validateFilesystemLaunch({ filesystemRoot: options.filesystemRoot, cwd: runtimeContext.cwd ?? options.filesystemRoot,
      extraAllowedDirs, imagePaths }, {});
    validateReadOnlyExtraDirs({ filesystemRoot: options.filesystemRoot, dirs: options.filesystemReadOnlyDirs ?? [] }, {});
    return { directoryArgs: [], settingsArgs: ['--settings', claudeFilesystemSettings({ options,
      writeProtectedPaths: runtimeContext.mcpJsonPath ? [runtimeContext.mcpJsonPath] : [],
      ...(runtimeContext.stagedConfigDir ? { stagedConfigDir: runtimeContext.stagedConfigDir } : {}),
      ...(runtimeContext.sourceConfigDir ? { sourceConfigDir: runtimeContext.sourceConfigDir } : {}) }, {})] };
  }
  if (options.filesystemAccess === 'local-full') throw new Error('Local-full access requires a filesystem root');
  return { directoryArgs: addDirArgs({ extraAllowedDirs, caps }),
    settingsArgs: options.settings ? ['--settings', options.settings] : [] };
}

const CLAUDE_DISPLAY_NAME = 'Claude Code';

export const claudeAgentDef = {
  ...createAgentModelDiscovery('claude', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => claudeAgentDef.fallbackModels }),
    id: 'claude',
    nativeSkills: { label: CLAUDE_DISPLAY_NAME, locations: [
      { root: 'workspace', path: '.claude/skills' },
      { root: 'home', path: '.claude/skills' },
    ] },
  subagentStartHook: true,
    supportsNativeToolAccess: true,
    localAccessProtection: { displayName: CLAUDE_DISPLAY_NAME, minimumVersion: CLAUDE_FILESYSTEM_MINIMUM_VERSION },
    // Per-run MCP isolation, verified 2026-12-10 on Claude Code 2.1.341: with `--strict-mcp-config` the
    // stream-json init event lists no servers (8 without it: plugins, user, claude.ai connectors), and with
    // `--strict-mcp-config --mcp-config <bridge>` only the bridge. The planner, `buildClaudeMcpConfigArgs`
    // and the daemon's config stagers all read `personalMcpExplicitlyOff`, so "off" is one value everywhere;
    // unset still inherits personal MCP and asks. `mcp-isolation-claim.unit.test.ts` checks the claim
    // against built argv across the whole option matrix.
    mcpIsolation: { perRun: 'claude-code@2.1.341@2026-12-10', isolatedArgs: claudeArgsIsolateMcp },
    // Native Task/Agent subagent tool (see `native-tool-policy.ts`'s `subagents` dimension).
    supportsSubagents: true,
    // `--chrome`/`--no-chrome` via `RuntimeBuildOptions.chromeIntegration` (see `claudeChromeArgs`).
    supportsChromeIntegration: true,
    name: CLAUDE_DISPLAY_NAME,
    bin: 'claude',
    // Drop-in forks that ship a CLI argv-compatible with `claude`. Tried in
    // order if `claude` itself isn't on PATH, so users on a single-binary
    // install (e.g. only OpenClaude — https://github.com/Gitlawb/openclaude
    // — issue #235) get auto-detected without writing wrapper scripts.
    fallbackBins: ['openclaude'],
    versionArgs: ['--version'],
    authProbe: {
      args: ['auth', 'status'],
      timeoutMs: 5000,
    },
    helpArgs: ['-p', '--help'],
    capabilityFlags: {
      // Flag string -> capability key. After probing `--help`, we set
      // `agentCapabilities[id][key] = true` for each substring that matches.
      // `--add-dir` and `--include-partial-messages` live under `claude -p`
      // subcommand, so we probe `claude -p --help` instead of `claude --help`.
      // Fixes issue #430: --add-dir never detected because it wasn't in global help.
      '--include-partial-messages': 'partialMessages',
      '--add-dir': 'addDir',
      '--effort': 'effort',
      '--append-system-prompt': 'appendSystemPrompt',
      '--setting-sources': 'settingSources',
      // Also matches `--no-chrome`; both ship together (Claude Code 2.1.307 `-p --help`).
      '--chrome': 'chrome',
      '--name': 'sessionName',
      '--replay-user-messages': 'replayUserMessages',
    },
    // `claude` has no list-models subcommand, so the model list is answered from the best source
    // available, in this order:
    //
    //   1. Local mmd/MMS routes, when `~/.config/mms/model-routes.json` exists — an explicit local
    //      routing config is the operator's own authoritative statement of what this CLI can reach,
    //      including proxy-backed Claude-compatible models the vendor API knows nothing about.
    //   2. Otherwise, the UNION of two live sources, run in parallel:
    //      a. The CLI's own `/model` picker catalog — NO credential needed (subscription auth
    //         works). See `claude-code-models.ts`: the stream-json `initialize` control request,
    //         falling back to `~/.claude.json`'s `additionalModelOptionsCache`. Cached per process.
    //      b. The account's live Anthropic catalog, when `ANTHROPIC_API_KEY` is in this agent's
    //         environment (makes no network call at all without a key).
    //      Successful discovery replaces packaged hints. The snapshot layer labels caches separately.
    //   3. The static list, when neither live source answers.
    //
    // Returning `null` from any step is "nothing to add", and `detection.ts#fetchModels` renders
    // `fallbackModels` for it in legacy callers. The required discovery port uses the shared
    // snapshot layer instead: configured routes are not proof of live availability.
    fallbackModels: CLAUDE_FALLBACK_MODELS,
    // Reasserted on 2026-12-21 against Claude Code's model-config documentation, retaining the previous
    // assertions against the local picker cache and against the installed Claude Code 2.1.261 binary's embedded model table and
    // `~/.claude.json`'s server-fetched `additionalModelOptionsCache`. See
    // `RuntimeAgentDef.fallbackModelsAssertedAt` and `scripts/check-model-fallback-freshness.ts`.
    fallbackModelsAssertedAt: '2026-12-21',
    fetchModels: async ({ resolvedBin, env }) => {
      const routed = await loadMmdRouteModels({ env: env, fallbackModels: [] });
      if (routed) return routed;
      const [fromCli, fromApi] = await Promise.all([
        loadClaudeCodeModels(resolvedBin, env, CLAUDE_FALLBACK_MODELS),
        loadAnthropicLiveModels({ env, fallbackModels: CLAUDE_FALLBACK_MODELS }),
      ]);
      if (!fromCli) return fromApi;
      return fromApi ? mergeLiveModels({ fallback: fromCli, live: fromApi }) : fromCli;
    },
    // `claude --effort <level>`. The CLI's set differs from codex's on both ends — it
    // has `max` and has no `none`/`minimal` — so it was spelled out rather than
    // shared; the picker now offers the shared low-through-xhigh levels (see effort.ts),
    // and `CLAUDE_EFFORT_LEVELS` above is what `buildArgs` validates
    // against: a level carried over from another runtime's picker must not reach
    // the CLI, which would warn on stderr and silently fall back to the default.
    reasoningOptions: CLAUDE_REASONING_OPTIONS,
    // Preselected by pickers; see `CLAUDE_DEFAULT_EFFORT` for the evidence.
    defaultReasoning: CLAUDE_DEFAULT_EFFORT,
    // Prompt delivered via stdin to avoid both Linux `spawn E2BIG`
    // (MAX_ARG_STRLEN caps a single argv entry at ~128 KB) and Windows
    // `spawn ENAMETOOLONG` (CreateProcess caps the full command line at
    // ~32 KB direct, ~8 KB via .cmd shim). `claude -p` with no positional
    // prompt reads the prompt from stdin under `--input-format text` (the
    // default), which has no length cap. Mirrors the codex/opencode/
    // cursor/qwen entries below.
    buildArgs: (_requiredArgs, { extraAllowedDirs = [], options = {}, runtimeContext = {} } = {}) => {
      const caps = resolveCapabilities({ agentId: 'claude', options });
      const policy = claudeLaunchPolicy({ options, caps, extraAllowedDirs, imagePaths: _requiredArgs.imagePaths, runtimeContext }, {});
      return [
        // `--input-format stream-json` lets the daemon stream multiple JSONL
        // messages into stdin instead of closing it after the initial prompt,
        // keeping the turn open so the daemon can stream further user messages
        // mid-conversation. Paired with `--output-format stream-json` so the
        // adapter parses structured events (see claude-stream.ts).
        '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
        // `--include-partial-messages` lands richer streaming events but only
        // exists in newer Claude Code builds. Older installs reject it with
        // "unknown option" and exit 1, killing the chat. Gate on the probe.
        ...(caps.partialMessages ? ['--include-partial-messages'] : []),
        ...nonDefaultFlag({ flag: '--model', value: options.model }),
        ...claudeEffortArgs({ options, caps }),
        // `--add-dir` is older but still gate it for symmetry — old/forked
        // builds may lack it.
        ...policy.directoryArgs,
        // `--append-system-prompt` delivery now lives outside this function — see
        // `systemPromptDelivery` below and `@jini-ai/daemon`'s `resolveSystemPromptOverlayDelivery`
        // (the single dispatch point for every def, not just this one). The probe-gate reasoning
        // (an older build rejects an unknown option with exit 1, which kills the chat rather than
        // degrading it) is preserved there via `capabilityKey: 'appendSystemPrompt'`, read from the
        // same `capabilityFlags` probe above — moving the *call site* changed nothing about the gate
        // itself.
        // Continue Claude's own CLI session across turns (see `sessionArgs`).
        ...sessionArgs({ runtimeContext }),
        // The permission mode is unchanged for folder-limited runs: blockReadsOutsideWorkingDirectories
        // and the Bash sandbox hold in every mode, including bypassPermissions (verified live on
        // 2.1.309, 2026-10-23). dontAsk would deny Edit/Write and every MCP tool, because the CLI skips
        // an unanchored `--allowedTools '*'` (permissions docs, "Tool name wildcards").
        ...permissionModeArgs({ options }),
        // Explicit `--mcp-config <path>` instead of relying on Claude Code's
        // auto-discovery of `.mcp.json` from cwd. Shared with every other `'claude-mcp-json'` def —
        // see `buildClaudeMcpConfigArgs` for additive personal-server defaults and explicit isolation.
        // With no staged file or isolation policy, the shared helper emits no flags.
        ...buildClaudeMcpConfigArgs({ runtimeContext }, options),
        ...claudeToolPolicyArgs(options),
        ...claudeSettingSourcesArgs({ options, caps }),
        // See `RuntimeBuildOptions.settings`. Not probe-gated: `--settings` long predates `--setting-sources`.
        ...policy.settingsArgs,
        ...claudeChromeArgs({ options, caps }),
      ];
    },
    promptViaStdin: true,
    promptInputFormat: 'stream-json',
    streamFormat: 'claude-stream-json',
    usageCostBasis: 'session',
    // Claude Code auto-loads `.mcp.json` from the project cwd at spawn,
    // so the daemon writes the user's external MCP servers there before
    // launching (server.ts handles the cwd guard).
    mcpHttp: true,
    externalMcpInjection: 'claude-mcp-json',
    // Owner decision 2026-11-30: personal MCP loads alongside the bridge, so leave
    // ToolSearch to the CLI/user rather than forcing every server into the prompt.
    env: {
      // 2026-10-10 plannie incident: the CLI stopped two background theme subagents ten minutes
      // after the reply ended. Installed Claude Code 2.1.296 confirms 0 waits indefinitely.
      // Complements the daemon's stdin hold while background tasks run (agent-executor/events.ts).
      // A default only: the host can override it through the run's explicit env passthrough.
      CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0',
    },
    // Formerly inline in `buildArgs` above (see the comment there) — moved to the declarative
    // shape every def now uses to receive `RuntimeBuildOptions.systemPromptOverlay`. Same flag,
    // same probe gate (`capabilityFlags['--append-system-prompt']` above), same "append, never
    // replace" behavior as before this moved.
    runtimeCapabilities: ['webSearch', 'webFetch', 'fileWrite', 'shell'],
    systemPromptDelivery: { strategy: 'append-flag', flag: '--append-system-prompt', capabilityKey: 'appendSystemPrompt' },
    resumesSessionViaCli: true,
    // Claude Code 2.1.354 prints this to stderr (and in the error result frame) and exits 1.
    // Matching the id as well keeps unrelated stderr that quotes the sentence out.
    isLostSessionError: ({ line, sessionId }) => line.includes(`No conversation found with session ID: ${sessionId}`),
    // Stream-json keeps one process per chat and a PreToolUse owner-turn hook disables every tool for peer turns.
    liveChat: { transport: 'claude-stream-json', peerTurns: 'gated' },
    // See this file's module doc's "Image delivery" section — the CLI reads
    // a local file once its path is named in the prompt, so the daemon
    // augments the prompt text and widens `extraAllowedDirs` on this def's
    // behalf rather than this file forwarding `_imagePaths` itself.
    imageDelivery: 'prompt-path',
} satisfies RuntimeAgentDef;
