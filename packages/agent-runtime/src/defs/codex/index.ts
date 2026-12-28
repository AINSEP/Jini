import { createAgentModelDiscovery } from '../../model-discovery-native.js';
/** CODEX_SANDBOX_MODE remains an adapter-scoped operator override; plugin policy is supplied
 * explicitly by the host, whose native composition resolves CODEX_DISABLE_PLUGINS. */
import { DEFAULT_MODEL_OPTION } from '../shared.js';
import { PICKER_REASONING_LEVEL_IDS, pickerReasoningLevels } from '../../core/model-discovery-shared.js';
import type { RuntimeModelOption, RuntimeReasoningOption, RuntimeAgentDef, RuntimeBuildOptions, RuntimeContext, NativeCapabilities } from '@jini-ai/core/contracts/agents';
import type { CodexDefOptions } from './options.js';

/**
 * The `visibility` values that mean "reachable by id, but do not render in a picker".
 *
 * A SET rather than one literal, because the vendor has demonstrably used more than one spelling of
 * this single state: the shipped Codex catalog says `hide` (verified live against
 * `codex debug models` 0.153.4 — `gpt-reserve` and `codex-auto-review` both carry it), while this
 * adapter was originally written against `hidden`. Matching only one of them let every `hide` entry
 * render in the Local-CLI model picker. Being permissive on input costs nothing here — no real
 * catalog value is a cased or padded variant of a DIFFERENT visibility state — and it means a third
 * spelling does not silently reopen the same hole.
 */
const HIDDEN_MODEL_VISIBILITIES: ReadonlySet<string> = new Set(['hide', 'hidden']);

function isHiddenVisibility(visibility: unknown): boolean {
  return typeof visibility === 'string' && HIDDEN_MODEL_VISIBILITIES.has(visibility.trim().toLowerCase());
}

type CodexCatalogEntry = {
  slug?: unknown;
  id?: unknown;
  display_name?: unknown;
  name?: unknown;
  visibility?: unknown;
  supported_reasoning_levels?: unknown;
  default_reasoning_level?: unknown;
};

/**
 * The level Codex runs at with no `model_reasoning_effort` override and no per-model catalog
 * default. `codex debug models` (0.177.3, 2026-12-14) reports `default_reasoning_level: "medium"`
 * for the current models (gpt-6.3-astra, gpt-6-astra, gpt-6-sol, ...); older ones report `low`,
 * which rides on each catalog row's `defaultReasoning` instead.
 */
const CODEX_DEFAULT_EFFORT = 'medium';

/**
 * Display labels for the effort levels, keyed by the catalog's own `effort` token.
 *
 * Spelled out rather than derived by capitalizing, because `xhigh` renders as `XHigh` — the exact
 * casing the static `reasoningOptions` list below already used, so a live-derived list and a
 * fallback list read identically in the picker. Unknown tokens (a level the vendor adds tomorrow)
 * fall through to a capitalize, which is right often enough and is never worse than dropping the
 * level entirely.
 */
const CODEX_EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium',
  high: 'High', xhigh: 'XHigh', max: 'Max', ultra: 'Ultra',
};

function codexEffortLabel(effort: string): string {
  return CODEX_EFFORT_LABELS[effort] ?? `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;
}

/** Accepts both catalog spellings of a level: the `{ effort, description }` object the live 0.153.x
 *  catalog emits, and a bare string (the shape an older/simpler catalog could use). */
function codexEffortToken(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object') {
    const effort = (raw as { effort?: unknown }).effort;
    if (typeof effort === 'string') return effort.trim();
  }
  return '';
}

/**
 * Reads one catalog entry's `supported_reasoning_levels` into picker options.
 *
 * @returns The levels in catalog order, de-duplicated; `undefined` when the entry declares none, so
 * the model row simply omits the field rather than claiming "supports no effort levels".
 * @complexity O(n) in the entry's declared level count.
 */
function parseCodexEntryReasoning(raw: unknown): RuntimeReasoningOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: RuntimeReasoningOption[] = [];
  for (const level of raw) {
    const effort = codexEffortToken(level);
    if (!effort || seen.has(effort)) continue;
    seen.add(effort);
    out.push({ id: effort, label: codexEffortLabel(effort) });
  }
  return out.length > 0 ? out : undefined;
}

function codexEntryId(entry: CodexCatalogEntry): string {
  if (typeof entry.slug === 'string') return entry.slug.trim();
  if (typeof entry.id === 'string') return entry.id.trim();
  return '';
}

function codexEntryLabel(entry: CodexCatalogEntry, id: string): string {
  if (typeof entry.display_name === 'string' && entry.display_name.trim()) return entry.display_name.trim();
  if (typeof entry.name === 'string' && entry.name.trim()) return entry.name.trim();
  return id;
}

/** JSON-decodes `codex debug models` stdout down to its `models` array, or `null` for any shape
 *  that isn't one. Split out of `parseCodexDebugModels` so that function stays a single readable
 *  loop over already-validated input. */
function readCodexCatalogEntries(stdout: string): unknown[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(stdout || ''));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const models = (parsed as { models?: unknown }).models;
  return Array.isArray(models) ? models : null;
}

/** One catalog entry as a picker row, or `null` when it is malformed, hidden, id-less, or a repeat
 *  of an id already taken. Split from the loop below purely to keep both units small. */
function codexCatalogRow(raw: unknown, takenIds: ReadonlySet<string>): RuntimeModelOption | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as CodexCatalogEntry;
  if (isHiddenVisibility(entry.visibility)) return null;
  const id = codexEntryId(entry);
  if (!id || takenIds.has(id)) return null;
  const reasoning = parseCodexEntryReasoning(entry.supported_reasoning_levels);
  const defaultReasoning = codexEffortToken(entry.default_reasoning_level);
  return {
    id,
    label: codexEntryLabel(entry, id),
    ...(reasoning ? { reasoning } : {}),
    ...(defaultReasoning ? { defaultReasoning } : {}),
  };
}

/**
 * Parses `codex debug models` stdout into the Local-CLI picker's model rows.
 *
 * Each row carries the model's OWN supported effort levels when the catalog reports them — see
 * `RuntimeModelOption.reasoning`. Hidden entries are dropped (see `isHiddenVisibility`).
 *
 * @returns The rows, `default` sentinel first; `null` when the output is unparseable or yielded no
 * model at all, which is `detection.ts#fetchModels`'s signal to keep the static fallback list.
 * @complexity O(n·m) — one pass over n catalog entries, each with m declared effort levels.
 */
export function parseCodexDebugModels({ stdout }: { stdout: string }): RuntimeModelOption[] | null {
  const models = readCodexCatalogEntries(stdout);
  if (!models) return null;

  const out = [DEFAULT_MODEL_OPTION];
  const seen = new Set<string>([DEFAULT_MODEL_OPTION.id]);
  for (const raw of models) {
    const row = codexCatalogRow(raw, seen);
    if (!row) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out.length > 1 ? out : null;
}

/**
 * Collapses the per-model effort levels on a fetched model list into the single agent-level list a
 * picker renders, in first-seen catalog order, keeping only the picker levels (low through xhigh,
 * see `PICKER_REASONING_LEVEL_IDS`). There is no `default` entry: a run always names its level.
 *
 * A UNION rather than an intersection: the alternative would offer only the levels EVERY model
 * supports, so one model missing a level would hide it for every other model. Over-offering is
 * the same failure mode the previous hardcoded list already had (it listed `none`/`minimal`, which
 * no catalog model supports), so this is strictly better; narrowing the offer per SELECTED model is
 * a picker-side concern, and the data for it rides along on each row's `reasoning` field.
 *
 * @param models - A fetched model list; rows without `reasoning` contribute nothing.
 * @returns The union, or `null` when no row carried a picker level — the caller's signal to keep
 * its own static list rather than replace it with an empty one.
 * @complexity O(n·m) over n models and their m levels.
 */
export function unionModelReasoningOptions({ models }: { models: readonly RuntimeModelOption[] }
): RuntimeReasoningOption[] | null {
  const seen = new Set<string>();
  const out: RuntimeReasoningOption[] = [];
  for (const model of models) {
    for (const level of pickerReasoningLevels({ levels: model.reasoning ?? [] })) {
      if (seen.has(level.id)) continue;
      seen.add(level.id);
      out.push(level);
    }
  }
  return out.length > 0 ? out : null;
}

export function codexNeedsDangerFullAccessSandbox({  }: {  }, { platform = process.platform, env = process.env }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}
): boolean {
  // Operator override for deployments where Codex cannot create its
  // workspace-write sandbox, for example unprivileged Linux containers.
  // Only danger-full-access is accepted; unknown values keep the default path.
  if (env.CODEX_SANDBOX_MODE?.trim() === 'danger-full-access') return true;
  if (platform === 'win32') return true;
  // WSL reports `linux` but Codex still hits the Windows read-only
  // workspace-write sandbox path when launched from there.
  return Boolean(env.WSL_DISTRO_NAME?.trim());
}

type CodexTurn = 'create' | 'resume';
type CodexSandboxTier = 'read-only' | 'danger-full-access' | 'workspace-write';

const CODEX_TURN_COMMAND: Readonly<Record<CodexTurn, readonly string[]>> = {
  create: ['exec', '--json', '--skip-git-repo-check'],
  resume: ['exec', 'resume', '--json', '--skip-git-repo-check'],
};

// `codex exec resume` rejects `--sandbox` (only valid on a fresh
// `exec`); the sandbox mode must be passed as a `-c sandbox_mode=...`
// config override. We mirror the exact same effective sandbox policy as
// the create turn so Codex's per-turn `turn_context` block byte-matches
// across turns and does not break the upstream prefix cache the resume
// is meant to reuse.
const CODEX_SANDBOX_ARGS: Readonly<Record<CodexSandboxTier, Readonly<Record<CodexTurn, readonly string[]>>>> = {
  'read-only': {
    create: ['-c', 'sandbox_mode="read-only"'],
    resume: ['-c', 'sandbox_mode="read-only"'],
  },
  'danger-full-access': {
    create: ['--sandbox', 'danger-full-access'],
    resume: ['-c', 'sandbox_mode="danger-full-access"'],
  },
  'workspace-write': {
    create: ['--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=true'],
    resume: ['-c', 'sandbox_mode="workspace-write"', '-c', 'sandbox_workspace_write.network_access=true'],
  },
};

// Read-only prevents direct patches; disable every shell transport as well, and the
// plugin/app/skill-dependency MCP sources a locked run's staged home cannot drop.
// CLI config overrides apply on BOTH create and resume, regardless of the saved session.
const CODEX_MCP_FEATURES = ['features.plugins', 'features.apps', 'features.skill_mcp_dependency_install'];
const CODEX_MCP_OFF = CODEX_MCP_FEATURES.map(key => `${key}=false`);

function codexArgsIsolateMcp(args: readonly string[], _optional = {}): boolean {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') break;
    // Count only config operands, and honor the CLI's last override for each key.
    if (args[i] !== '-c') continue;
    const [key, value] = (args[++i] ?? '').split('=', 2);
    if (key !== undefined && value !== undefined) values.set(key, value);
  }
  return CODEX_MCP_FEATURES.every(key => values.get(key) === 'false');
}

const CODEX_NATIVE_TOOLS_LOCKED_ARGS: readonly string[] = [
  '-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false',
  '-c', 'features.code_mode=false', '-c', 'features.apply_patch_freeform=false',
  '-c', 'features.multi_agent=false', '-c', 'features.collab=false',
  ...CODEX_MCP_OFF.flatMap(value => ['-c', value]),
  '-c', 'approval_policy="never"',
];

// Unknown versions must survive strict validation. The staged home also sets the legacy
// gate in config.toml so a cold start on a pre-0.80 CLI still blocks skill loading.
function codexSkillOverrides(version: string | undefined): readonly string[] {
  const match = /^(?:codex-cli\s+)?v?0\.(\d+)\.\d+(?:[-+\s]|$)/.exec(version?.trim() ?? '');
  const minor = Number(match?.[1]);
  const current = ['skills.include_instructions=false', 'skills.bundled.enabled=false'];
  if (minor < 80) return ['features.skills=false'];
  // Keep the tolerated legacy override until strict validation, alongside the newer controls.
  return minor < 175 ? ['features.skills=false', ...current] : current;
}

// Per-turn overrides also apply to resumed sessions, ahead of persisted CLI defaults.
// One `-c` override per value, emitted in this order for each capability the host set to false.
// userSettings=false: codex-rs core/src/features.rs still has skills at rust-v0.79.0.
// rust-v0.80.0 removed the gate (core/src/codex.rs loads skills unconditionally).
// The inert override still parsed through rust-v0.174.0. From rust-v0.175.0,
// utils/cli/src/{config_override,legacy_fields}.rs reject it before exec starts.
// At rust-v0.176.0 there is no global off switch. features.skip_host_skill_discovery
// only skips when no extension requires host skills (core/src/session/{session,turn_context}.rs).
// cli/src/main.rs installs the host provider (ext/skills/src/extension.rs), so exec still scans.
// config/src/skills_config.rs offers individual path/name rules and skills.include_instructions
// suppresses the automatic catalog when false. Explicit mentions can still load skills.
// In particular extension.rs collects explicit mentions before checking include_instructions.
// skills.bundled.enabled=false removes only SkillScope::System (ext/skills/src/host_service.rs).
// skills.enabled is invalid. skills.config matches exact names or canonical SKILL.md paths,
// with no wildcard, and filters after discovery. A static deny list cannot cover future files.
// home-staging.ts omits the operator's settings and CODEX_HOME/skills links, and argv disables
// plugins. Neither controls ~/.agents/skills, project .agents/skills or .codex/skills,
// or admin roots discovered separately by ext/skills/src/host_roots.rs.
const CODEX_CAPABILITY_OVERRIDES: ReadonlyArray<readonly [keyof NativeCapabilities, readonly string[]]> = [
  ['shell', ['features.shell_tool=false', 'features.unified_exec=false', 'features.code_mode=false']],
  ['fileWrite', ['features.apply_patch_freeform=false']],
  ['subagents', ['features.multi_agent=false', 'features.collab=false']],
  ['web', ['web_search="disabled"']],
  ['workflows', ['features.worktrees=false', 'features.remote_control=false']],
  ['userSettings', ['features.plugins=false']],
  // The staged CODEX_HOME drops config-file MCP servers; plugin-bundled servers and ChatGPT apps
  // (connectors) are other MCP sources, and only this CLI layer outranks a trusted project's config.
  // `codex_apps` is a runtime-only server gated by `features.apps` alone (codex-rs `ext/mcp/src/lib.rs`,
  // key verified in `features/src/lib.rs` at rust-v0.151.0). A mentioned skill can install and start
  // its declared MCP servers (`mcp_skill_dependencies.rs`) unless `skill_mcp_dependency_install` is off.
  ['userMcp', CODEX_MCP_OFF],
];

// Capture-style resume: when the caller has a stored Codex thread id
// for this conversation it asks the CLI to continue that session
// with `exec resume <thread_id>` instead of `exec` (a fresh
// session). Codex mints its own id, so the caller does not specify
// one — it captures the id from the create turn's
// `thread.started.thread_id` event (see the json-event-stream
// `codex` parser) and replays it here on resume.
function codexResumeSessionId(runtimeContext: RuntimeContext): string | null {
  const resumeSessionId = runtimeContext.resumeSessionId;
  return typeof resumeSessionId === 'string' && resumeSessionId.length > 0 ? resumeSessionId : null;
}

function codexSandboxTier(options: RuntimeBuildOptions): CodexSandboxTier {
  if (options.nativeToolAccess === false || options.nativeCapabilities?.fileWrite === false) return 'read-only';
  // Codex CLI's `workspace-write` sandbox blocks shell invocations on
  // Windows ("powershell.exe ... rejected: blocked by policy"),
  // because Codex has no working OS-level sandbox on Windows and falls
  // back to a coarse policy that rejects any shell. macOS (Seatbelt)
  // and Linux (Landlock+seccomp) keep workspace-write because their
  // sandbox enforcement permits shell while restricting writes.
  const trustedBypass = options.cliParity === true && options.permissionMode === 'bypass';
  return trustedBypass || codexNeedsDangerFullAccessSandbox({  }) ? 'danger-full-access' : 'workspace-write';
}

function codexCapabilityArgs({ nativeCapabilities, cliVersion }: RuntimeBuildOptions): string[] {
  return CODEX_CAPABILITY_OVERRIDES.flatMap(([key, values]) => {
    if (nativeCapabilities?.[key] !== false) return [];
    const overrides = key === 'userSettings' ? [...codexSkillOverrides(cliVersion), ...values] : values;
    return overrides.flatMap(value => ['-c', value]);
  });
}

function codexMultiAgentV2Denied({ nativeToolAccess, nativeCapabilities, cliVersion }: RuntimeBuildOptions): string[] {
  const minor = /^(?:codex-cli\s+)?v?0\.(\d+)\.\d+(?:[-+\s]|$)/.exec(cliVersion?.trim() ?? '')?.[1];
  // This feature has its own gate on recent releases, independent of the older multi_agent switch.
  // Keep its override off older builds, whose feature validation can reject unfamiliar keys.
  if (minor === undefined || Number(minor) < 117) return [];
  return nativeToolAccess === false || nativeCapabilities?.subagents === false ? ['-c', 'features.multi_agent_v2=false'] : [];
}

/** Approval, native-tool lock, per-capability overrides and plugin policy, in that order. */
function codexPolicyArgs(options: RuntimeBuildOptions, { codex }: { codex: CodexDefOptions }): string[] {
  const nativeToolsLocked = options.nativeToolAccess === false;
  return [
    ...(options.cliParity && options.permissionMode === 'bypass' && !nativeToolsLocked ? ['-c', 'approval_policy="never"'] : []),
    ...(nativeToolsLocked ? CODEX_NATIVE_TOOLS_LOCKED_ARGS : []),
    ...codexCapabilityArgs(options),
    ...codexMultiAgentV2Denied(options),
    ...(codex.disablePlugins === true ? ['--disable', 'plugins'] : []),
  ];
}

// `-C <cwd>` and `--add-dir <dir>` are CREATE-only flags: `codex exec
// resume` rejects both (`error: unexpected argument '-C' found`), so
// appending them on a resume turn would make the follow-up turn die
// before the first event. The caller already spawns the child with
// `cwd: effectiveCwd`, and resuming by explicit SESSION_ID does not
// use codex's cwd-based session filtering, so the resumed turn still
// runs in the right workspace without `-C`. The extra writable dirs
// were granted when the session was created and are carried by the
// resumed session.
function codexCreateOnlyArgs({ extraAllowedDirs, runtimeContext }: { extraAllowedDirs: readonly string[] | null | undefined; runtimeContext: RuntimeContext }): string[] {
  return [
    ...(runtimeContext.cwd ? ['-C', runtimeContext.cwd] : []),
    ...nonEmptyStrings(extraAllowedDirs).flatMap((d) => ['--add-dir', d]),
  ];
}

function codexModelArgs(options: RuntimeBuildOptions): string[] {
  const args = options.model && options.model !== 'default' ? ['--model', options.model] : [];
  // The shared selection validator checks advertised effort before launch. Keep the explicit
  // choice exact here; model-name heuristics must never substitute another effort. The validator
  // also maps a legacy pick to the model's catalog default. A launch with no level (or a legacy one that skipped
  // resolution) still names the CLI's own default, so the user's config.toml cannot silently
  // change what the picker showed.
  const effort = options.reasoning && PICKER_REASONING_LEVEL_IDS.includes(options.reasoning)
    ? options.reasoning
    : CODEX_DEFAULT_EFFORT;
  // Codex accepts `-c key=value` config overrides; reasoning effort
  // is exposed as `model_reasoning_effort`.
  args.push('-c', `model_reasoning_effort="${effort}"`);
  return args;
}

function codexSqliteArgs({ sqliteHome }: CodexDefOptions): string[] {
  if (sqliteHome === undefined) return [];
  // An env default loses to inherited or project config. JSON quoting also handles path backslashes and quotes.
  const literal = JSON.stringify(sqliteHome).replace(/\u007f/g, '\\u007f');
  return ['-c', `sqlite_home=${literal}`];
}

/** Non-empty string entries only; a nullish list (loosely-typed caller) yields none. */
function nonEmptyStrings(values: readonly string[] | null | undefined): string[] {
  return (values || []).filter((value) => typeof value === 'string' && value.length > 0);
}

type CodexBuildArgs = RuntimeAgentDef['buildArgs'];

/** Codex argv. `codex` is this definition's own host config (see `defs/codex/options.ts`); the neutral
 * `buildArgs` passes none, and only a binding that owns the host policy supplies it. */
export function buildCodexArgs(
  { imagePaths }: Parameters<CodexBuildArgs>[0],
  { extraAllowedDirs = [], options = {}, runtimeContext = {}, codex = {} }: NonNullable<Parameters<CodexBuildArgs>[1]> & { codex?: CodexDefOptions } = {},
): string[] {
  const resumeSessionId = codexResumeSessionId(runtimeContext);
  const turn = resumeSessionId ? 'resume' : 'create';
  return [
    ...CODEX_TURN_COMMAND[turn],
    ...CODEX_SANDBOX_ARGS[codexSandboxTier(options)][turn],
    ...codexPolicyArgs(options, { codex }),
    ...(resumeSessionId ? [] : codexCreateOnlyArgs({ extraAllowedDirs, runtimeContext })),
    ...codexModelArgs(options),
    // Own dedicated `-i/--image <FILE>` argv flag — confirmed against a
    // real installed Codex CLI (0.151.0) on BOTH `codex exec --help` and
    // `codex exec resume --help`, so unlike `-C`/`--add-dir` above this is
    // not create-only and needs no `resumeSessionId` guard. Pushed for
    // every claimed attachment path the caller hands in here, not only
    // ones actually of kind "image": the caller
    // (`agent-daemon-server.ts#resolveAttachmentRunFields`, in the consuming product) already
    // stopped filtering by kind for the same reason `qoderAgentDef`'s
    // `--attachment` above does not filter either — a same-shaped
    // repeated-flag mechanism, see `imageDelivery`'s doc below.
    ...nonEmptyStrings(imagePaths).flatMap((p) => ['-i', p]),
    ...codexSqliteArgs(codex),
    // The resume thread id is the positional SESSION_ID argument of
    // `codex exec resume`; it must come after the flags. The prompt is
    // delivered via stdin (promptViaStdin), so the thread id is the final
    // argv entry.
    ...(resumeSessionId ? [resumeSessionId] : []),
  ];
}

export const codexAgentDef = {
  ...createAgentModelDiscovery('codex', { fallbackModels: (): readonly import('@jini-ai/core/contracts/agents').RuntimeModelOption[] => codexAgentDef.fallbackModels, args: ['debug', 'models'], parse: parseCodexDebugModels }),
    id: 'codex',
    nativeSkills: { label: 'Codex CLI', locations: [
      { root: 'workspace', path: '.agents/skills' },
      { root: 'home', path: '.agents/skills' },
    ] },
    // Native developer instructions are read from config on both exec and exec resume.
    // The CLI reports image_generation as stable and enabled in `codex features list`.
    runtimeCapabilities: ['imageGeneration', 'webSearch', 'fileWrite', 'shell'],
    systemPromptDelivery: { strategy: 'config-override', flag: '-c', key: 'developer_instructions' },
    supportsNativeToolAccess: true,
    // Daemon launch also requires a staged CODEX_HOME to drop personal file-configured servers.
    mcpIsolation: { perRun: 'codex-cli@0.172.0-alpha.2@2026-12-19', isolatedArgs: codexArgsIsolateMcp },
    name: 'Codex CLI',
    bin: 'codex',
    versionArgs: ['--version'],
    // Codex exposes its installed model catalog through `debug models` on
    // recent CLIs. Older builds fall back to these static hints.
    listModels: {
      args: ['debug', 'models'],
      parse: parseCodexDebugModels,
      timeoutMs: 5000,
    },
    authProbe: {
      args: ['login', 'status'],
      timeoutMs: 5000,
    },
    // The OLD-CLI path: a Codex build new enough to answer `debug models` never renders this list.
    // Kept current anyway — a stale fallback is invisible until the day the catalog probe fails, and
    // that is the worst moment to discover it. Current entries first, superseded ones kept below
    // rather than dropped.
    fallbackModels: [
      DEFAULT_MODEL_OPTION,
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
      { id: 'gpt-6-sol', label: 'GPT-6 Sol' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
      { id: 'gpt-6-astra', label: 'gpt-6-astra' },
      { id: 'gpt-5.6-sol', label: 'gpt-5.6-sol' },
      { id: 'gpt-5.6-terra', label: 'gpt-5.6-terra' },
      { id: 'gpt-5.6-luna', label: 'gpt-5.6-luna' },
      { id: 'gpt-5.5', label: 'gpt-5.5' },
      { id: 'gpt-5.4', label: 'gpt-5.4' },
      { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini' },
      { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
      // Found by the freshness guard (R13/MF3) against an older Codex install's BUNDLED catalog:
      // codex-cli 0.140.0 lists gpt-5.2 as visible when it cannot reach the backend, which is
      // exactly the population this fallback list serves.
      { id: 'gpt-5.2', label: 'gpt-5.2' },
      { id: 'gpt-5.1', label: 'gpt-5.1' },
      { id: 'gpt-5.1-codex-mini', label: 'gpt-5.1-codex-mini' },
      { id: 'gpt-5-codex', label: 'gpt-5-codex' },
      { id: 'gpt-5', label: 'gpt-5' },
      { id: 'o3', label: 'o3' },
      { id: 'o4-mini', label: 'o4-mini' },
    ],
    // Asserted against every model `codex debug models` (codex-cli 0.177.3) lists as visible. See
    // `RuntimeAgentDef.fallbackModelsAssertedAt` and `scripts/check-model-fallback-freshness.ts`.
    fallbackModelsAssertedAt: '2026-12-24',
    // The OLD-CLI path only. A Codex build new enough to answer `debug models` gets its effort list
    // derived from that catalog instead (see `deriveReasoningOptions` below), which is what made
    // `max` and `ultra` reachable. This list is deliberately NOT widened to match: it is what a build
    // too old to have a catalog gets, and `none`/`minimal` — which no model in the current catalog
    // supports — are exactly the levels such a build did accept. Both lists now offer only low
    // through xhigh (owner rule 2026-12-14), so none of those four is offered. Launch validation
    // uses the selected model's advertised levels; argv never silently substitutes another effort.
    reasoningOptions: PICKER_REASONING_LEVEL_IDS.map(id => ({ id, label: codexEffortLabel(id) })),
    // Preselected by pickers when the selected model's catalog row names no default of its own.
    defaultReasoning: CODEX_DEFAULT_EFFORT,
    // Replaces the list above whenever the live catalog actually reported per-model levels. See
    // `RuntimeAgentDef.deriveReasoningOptions` for the contract and `unionModelReasoningOptions` for
    // why a union and not an intersection.
    deriveReasoningOptions: unionModelReasoningOptions,
    // Prompt is delivered via stdin pipe (gated by `promptViaStdin: true`
    // below) to avoid Windows `spawn ENAMETOOLONG` while keeping Codex on
    // its structured JSON stream. Recent Codex CLI versions reject a bare
    // `-` argv sentinel — passing both the pipe and `-` produces
    // `error: unexpected argument '-' found` and the agent exits with
    // code 2 before any prompt is read. The pipe alone is sufficient for
    // stdin delivery.
    buildArgs: (required, optional = {}) => buildCodexArgs(required, optional),
    promptViaStdin: true,
    // Codex's CLI carries its own session across spawns: on a follow-up turn
    // the caller resumes the captured thread id instead of re-sending the
    // flattened transcript, so the first upstream call reuses the warm prefix
    // cache. Capture-style: the resume handle is the `thread.started.thread_id`
    // captured from the stream, not a caller-minted id.
    resumesSessionViaCli: true,
    // codex-cli 0.177.3 `exec resume` prints this to stderr. The id must match because a helper
    // thread of the same run can report a missing rollout of its own.
    isLostSessionError: ({ line, sessionId }) => line.includes(`no rollout found for thread id ${sessionId}`),
    capturesSessionIdFromStream: true,
    streamFormat: 'json-event-stream',
    eventParser: 'codex',
    liveChat: { transport: 'codex-app-server', peerTurns: 'record-only' },
    // Native -i/--image <FILE> arguments carry the paths; see RuntimeAgentDef.imageDelivery.
    imageDelivery: 'native',
    // Codex uses [mcp_servers.<name>] TOML under CODEX_HOME. Use a run-scoped home: even read-only
    // -c overrides leave Codex free to append project-trust entries to the operator's real config.
    // A staged config plus best-effort auth.json copy supports headless exec without a trust/login
    // prompt. Missing credentials fail observably through turn.failed instead of blocking a run.
    // The staged shape includes command, args and a nested env table. Staging and cleanup belong
    // to daemon's prepareCodexHomeForRun/buildCodexHomeConfigToml.
    mcpHttp: true,
    externalMcpInjection: 'codex-toml',
} satisfies RuntimeAgentDef;
