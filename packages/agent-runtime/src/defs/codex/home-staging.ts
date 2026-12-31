import { createLaunchTempDirectory } from '@jini-ai/platform/process';
import { recordFailureCopy, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { promises as fsPromises } from 'node:fs';
import {
  homedir,
  tmpdir,
} from 'node:os';
import {
  join,
} from 'node:path';
import type { NativeCapabilities } from '@jini-ai/core/contracts/agents';
import { absentWhen, orFallback } from '@jini-ai/core/errors/idioms';
import type { CodexBridgeEntry, CodexHomeIo, CodexHttpEndpoint, CodexToolApprovalOwner, PreparedCodexHome } from './contracts.js';
import { applyCodexProfileConfig, buildCodexHomeConfigToml, stripInheritedCodexSqliteHome, type StagedCodexProfile } from './home-config.js';
import { timeStartupWork, type StartupTrace } from '@jini-ai/core/contracts/runtime';
import { assertCodexHomeConfigParses, assertStagedHomeIsolated, CodexMcpIsolationError, codexIsolationFailureCopy } from './isolation.js';

export const CODEX_HOME_ENV = 'CODEX_HOME';

/**
 * Where `'codex-toml'` reads the operator's REAL Codex config from, to seed a run's scratch copy —
 * never where it writes. Resolved against the daemon HOST process's own environment (`hostEnv`,
 * `process.env` at the real call site), not a run's sandboxed spawn env: `CODEX_HOME` is not in
 * `BASELINE_AGENT_ENV_KEYS`, so a spawned child never inherits it anyway, and the whole point here
 * is finding wherever the *operator's actual* Codex install lives, which is a host-machine fact.
 * @param hostEnv - The daemon process's own environment.
 * @returns `hostEnv.CODEX_HOME` when set to a non-blank value (matching Codex's own resolution
 * order), else the CLI's documented default, `~/.codex`.
 * @complexity O(1).
 * @overallScore 100/100
 */
export function resolveSourceCodexHomeDir({ hostEnv }: { readonly hostEnv: NodeJS.ProcessEnv }): string {
  const override = hostEnv.CODEX_HOME;
  return override !== undefined && override.trim().length > 0 ? override : join(homedir(), '.codex');
}

/**
 * Point the child at its staged `CODEX_HOME`, preserving native skills/plugin environment
 * (owner decision 2026-11-30). Explicit capability limits live in the Codex argument policy.
 */
export function withStagedCodexHome({ env, codexHomeDir }: { readonly env: NodeJS.ProcessEnv; readonly codexHomeDir: string }, _options = {}): NodeJS.ProcessEnv {
  return { ...env, CODEX_HOME: codexHomeDir };
}

function defaultMkdtempCodexHome({ prefix }: { readonly prefix: string }): Promise<string> {
  return createLaunchTempDirectory({ prefix: join(tmpdir(), prefix) });
}

function defaultRemoveCodexHomeDir({ path }: { readonly path: string }): Promise<void> {
  return fsPromises.rm(path, { recursive: true, force: true });
}

/** The `'codex-toml'` mechanism's injectable filesystem seams, real by default — see {@link McpJsonInjectionOptions}'s `mkdtemp`/`removeDir`/`readFile`/`writeFile` docs.
 * Here those docs live on the host's `RunHomeSeams` (`mkdtemp`/`removeDir`/`linkSessionStore`). */
interface CodexHomeSeams extends CodexHomeIo {
  readonly mkdtemp: NonNullable<CodexHomeIo['mkdtemp']>;
  readonly removeDir: NonNullable<CodexHomeIo['removeDir']>;
  readonly linkSessionStore: NonNullable<CodexHomeIo['linkSessionStore']>;
}

/** Config credentials stay run-scoped, but rollouts must survive both completion and cancellation.
 * Native links keep Codex as the sole writer of sessions and refreshed authentication.
 * Parity also links skills/rules/plugins and other home entries; config.toml alone stays staged
 * so run-scoped bearer tokens never reach the real config. Cleanup removes links, not targets.
 * O(h) I/O for h top-level home entries; locked runs link only sessions and authentication.
 * Without an app-owned store, rollout directories are scratch-only and only authentication is linked. */
async function defaultLinkCodexSessionStore({ runHome, sourceHome }: { runHome: string; sourceHome: string }, optional: { inheritUserConfig?: boolean } = {}): Promise<void> {
  for (const name of ['sessions', 'archived_sessions']) {
    await fsPromises.mkdir(join(runHome, name), { mode: 0o700 });
  }
  await fsPromises.symlink(join(sourceHome, 'auth.json'), join(runHome, 'auth.json'), 'file');
  if (optional.inheritUserConfig !== false) {
    const entries = await absentWhen({ work: () => fsPromises.readdir(sourceHome, { withFileTypes: true }), codes: ['ENOENT'], kinds: [] });
    for (const entry of entries ?? []) {
      if (isScratchHomeEntry(entry.name)) continue;
      await fsPromises.symlink(join(sourceHome, entry.name), join(runHome, entry.name), entry.isDirectory() ? 'junction' : 'file');
    }
  }
}

/** Even without a private store, a staged home must not link the operator's SQLite files. */
function isScratchHomeEntry(name: string): boolean {
  return ['config.toml', 'auth.json', 'sessions', 'archived_sessions'].includes(name) || /\.sqlite(?:$|[-.])/i.test(name);
}

function resolveCodexHomeSeams(options: CodexHomeIo): CodexHomeSeams {
  return {
    mkdtemp: options.mkdtemp ?? defaultMkdtempCodexHome,
    readFile: options.readFile,
    writeFile: options.writeFile,
    removeDir: options.removeDir ?? defaultRemoveCodexHomeDir,
    linkSessionStore: options.linkSessionStore ?? defaultLinkCodexSessionStore,
  };
}

/**
 * The staged `config.toml`. With personal MCP off the real home config must parse before its line
 * rewrite is trusted, and the staged home must declare only the bridge and trust no project (so
 * Codex's trust gate keeps project `.codex/config.toml` layers out unless another layer trusts
 * them). Plugin, app and skill-installed servers are turned off on the CLI layer (`defs/codex/index.ts`).
 * Layers outside the home (system, MDM, cloud bundle) are the machine owner's policy, which Off
 * doesn't override (design note 2026-10-27, option N). The spawn-time refusal in
 * {@link stageCodexHome} stays the backstop for every blocked case.
 * @throws {@link CodexMcpIsolationError} when the run can't be isolated.
 */
function buildStagedCodexConfig({ existingRaw, entry, inheritUserConfig, inheritUserMcp, sourceHome, toolApprovalOwner, profile }: {
  existingRaw: string | undefined; entry: CodexBridgeEntry | CodexHttpEndpoint | undefined; inheritUserConfig: boolean; inheritUserMcp: boolean; sourceHome: string;
  toolApprovalOwner?: CodexToolApprovalOwner; profile?: StagedCodexProfile | undefined;
}): string {
  const path = join(sourceHome, 'config.toml');
  if (!inheritUserMcp) assertCodexHomeConfigParses({ raw: existingRaw, path });
  const homeConfig = buildCodexHomeConfigToml({ existingRaw, entry, inheritUserMcp, inheritUserSettings: inheritUserConfig, toolApprovalOwner });
  if (!inheritUserMcp) assertStagedHomeIsolated({ homeConfig, path });
  if (profile) return applyCodexProfileConfig({ content: homeConfig, profile }, { inheritRoot: inheritUserConfig });
  return inheritUserConfig ? stripInheritedCodexSqliteHome({ content: homeConfig }) : homeConfig;
}

async function readStagedCodexConfig({ sourceCodexHomeDir, seams, inheritUserConfig, inheritUserMcp }: {
  sourceCodexHomeDir: string; seams: CodexHomeSeams; inheritUserConfig: boolean; inheritUserMcp: boolean;
}, _optional: Record<string, never> = {}): Promise<string | undefined> {
  if (!inheritUserConfig && !inheritUserMcp) return undefined;
  // No config yet (fresh Codex install) or unreadable — start from just this run's block,
  // matching writeMcpJsonForRun's identical "missing file" handling.
  return orFallback({
    work: () => seams.readFile({ path: join(sourceCodexHomeDir, 'config.toml') }),
    fallback: undefined, step: 'read source Codex config',
  });
}

/**
 * Mechanism 5 of 5 — `'codex-toml'`'s one effect. Stages a fresh, randomly-named `CODEX_HOME`
 * directory (see the host's `RunHomeSeams.mkdtemp` doc for why non-deterministic naming is
 * load-bearing here, not cosmetic) carrying:
 *   - `config.toml`: the real Codex home's own config (read best-effort — see
 *     {@link buildCodexHomeConfigToml}'s "missing file" handling) with this run's
 *     `[mcp_servers.jini]` table appended.
 *   - `auth.json`: a link to the real Codex home's stored login, so the spawned CLI is
 *     still authenticated. Best-effort is safe here, not merely convenient: a real headless spawn
 *     against a `CODEX_HOME` with no `auth.json` at all was confirmed (against installed Codex CLI
 *     0.151.0) to fail fast with a structured `401 Unauthorized` stream event, never an interactive
 *     login prompt or a hang — see `defs/codex/index.ts`'s module doc for the full transcript summary.
 *
 * Never changes the real config. Authentication is linked so a CLI token refresh survives cleanup;
 * copying rotating credentials lost refreshes and could log the operator out. Deleting scratch
 * state must not erase linked native state. The run-bound MCP credential stays in scratch config.
 *
 * A failure after the directory is created (a rejecting `writeFile`, most plausibly) does not leak
 * it: the directory may already hold a partial `config.toml` or a copied credential, so the
 * `catch` below best-effort-removes it before rethrowing, exactly the "partial-failure state leak"
 * class of bug this package's own adversarial-test-design guidance calls out.
 * @param runId - Embedded in the temp-dir prefix for traceability, sanitized the same way
 * `@jini-ai/agent-runtime`'s `prepareAgentLogFile`'s `label` is.
 * @param entry - The shared bridge entry.
 * @param sourceCodexHomeDir - Where to read the real install's `config.toml`/`auth.json` from — see {@link resolveSourceCodexHomeDir}.
 * @param seams - Injectable mkdtemp/readFile/writeFile/removeDir/linkSessionStore, real filesystem by default.
 * @throws Whatever staging rejects with — the host (through the `mcpHome` slot's `stage`) turns that into a pre-spawn `AGENT_SPAWN_FAILED` failure, matching `writeMcpJsonForRun`'s own contract.
 * @complexity O(h) filesystem operations for h top-level user-home entries; one staged config write.
 * @overallScore 100/100
 */
async function prepareCodexHomeForRun(
  { runId, entry, sourceCodexHomeDir, seams, inheritUserConfig, inheritUserMcp, disableLegacySkills, toolApprovalOwner, startupTrace: trace, profile }: {
    runId: string; entry: CodexBridgeEntry | CodexHttpEndpoint | undefined; sourceCodexHomeDir: string; seams: CodexHomeSeams;
    inheritUserConfig: boolean; inheritUserMcp: boolean; disableLegacySkills: boolean; toolApprovalOwner?: CodexToolApprovalOwner;
    startupTrace?: StartupTrace | undefined; profile?: StagedCodexProfile | undefined;
  },
): Promise<PreparedCodexHome> {
  // Stricter than `@jini-ai/agent-runtime`'s `prepareAgentLogFile`/`preparePromptFileForAgent`
  // labels (which keep dots): this prefix stages a directory that ends up holding a copied Codex
  // login credential, so it gets `buildClaudeMcpDelivery`'s tighter discipline instead — dots stripped
  // too, not just path separators, so a run id like `../../etc/evil` cannot leave even a cosmetic
  // `..` substring in the mkdtemp prefix.
  const safeRunId = runId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80) || 'run';
  // The config is read and judged BEFORE the directory exists: an isolation refusal must acquire nothing (no scratch dir, no
  // auth.json link), so there is nothing to release afterwards.
  const content = await timeStartupWork({ name: 'home.config-validate', trace, work: async () => {
    const existingRaw = await readStagedCodexConfig({ sourceCodexHomeDir, seams, inheritUserConfig, inheritUserMcp });
    const config = buildStagedCodexConfig({ existingRaw, entry, inheritUserConfig, inheritUserMcp, sourceHome: sourceCodexHomeDir, toolApprovalOwner, profile });
    // A cold launch can lack detection. Old CLIs still honor this gate here, while modern
    // features/src/lib.rs tolerates unknown file keys even when strict -c validation rejects them.
    return disableLegacySkills ? `features.skills = false\n${config}` : config;
  } });
  const dir = await timeStartupWork({ name: 'home.create', trace, work: () => seams.mkdtemp({ prefix: `jini-codex-home-${safeRunId}-` }) });
  try {
    await timeStartupWork({ name: 'home.config-write', trace, work: () => seams.writeFile({ path: join(dir, 'config.toml'), content }) });
    await timeStartupWork({ name: 'home.state-links', trace, work: () => seams.linkSessionStore({ runHome: dir, sourceHome: sourceCodexHomeDir }, { inheritUserConfig }) });
  } catch (err) {
    const cleanup = seams.removeDir({ path: dir });
    // Best-effort only — the original error below is what the caller must see either way.
    await orFallback({ work: () => cleanup, fallback: undefined, step: 'remove partially staged Codex home' });
    throw err;
  }
  return {
    path: dir,
    ...(profile === undefined ? { sessionPersistence: 'scratch' as const } : {}),
    cleanup: async () => {
      await seams.removeDir({ path: dir });
    },
  };
}

/** True when a Codex run turns off the operator's personal MCP servers or settings, which only a staged home can do. */
export function codexTurnsOffPersonalConfig({ nativeToolAccess, nativeCapabilities }: { readonly nativeToolAccess?: boolean | undefined; readonly nativeCapabilities?: Partial<NativeCapabilities> }, _optional: Record<string, never> = {}): boolean {
  return nativeToolAccess === false || nativeCapabilities?.userMcp === false || nativeCapabilities?.userSettings === false;
}

/** Which personal Codex config a staged home keeps: none when native tools are locked, else what the run's capabilities allow. */
function codexInheritance(input: { readonly nativeToolAccess?: boolean | undefined; readonly nativeCapabilities?: Partial<NativeCapabilities> | undefined }): { settings: boolean; mcp: boolean } {
  const nativeAllowed = input.nativeToolAccess !== false;
  return { settings: nativeAllowed && input.nativeCapabilities?.userSettings !== false, mcp: nativeAllowed && input.nativeCapabilities?.userMcp !== false };
}

type CodexHomeStageResult =
  | { readonly kind: 'staged'; readonly home: PreparedCodexHome }
  | { readonly kind: 'refused'; readonly message: string };

/**
 * Phase 10b's effect for Codex: stages this run's scratch `CODEX_HOME` directory. An isolation refusal comes back as
 * `refused` with the user-facing message; any other staging failure rejects, for the host to turn into a pre-spawn failure.
 * Either way a partially staged directory is already removed by {@link prepareCodexHomeForRun}.
 * @param input.entry - The stdio bridge entry, or the explicit run listener (same isolation, state links and cleanup).
 * The app-owned store can omit the entry for a launch without an MCP bridge.
 * @param input.nativeCapabilities - The daemon may pass `undefined` explicitly when it has no capability overrides.
 * @param input.hostEnv - The daemon's own environment, passed in rather than read from `process.env` so staging stays testable with an injected env.
 * @complexity O(1) plus {@link prepareCodexHomeForRun}'s own cost.
 * @overallScore 100/100
 */
export async function stageCodexHome(input: {
  readonly runId: string; readonly entry?: CodexBridgeEntry | CodexHttpEndpoint | undefined; readonly nativeToolAccess?: boolean | undefined;
  readonly nativeCapabilities?: Partial<NativeCapabilities> | undefined; readonly hostEnv: NodeJS.ProcessEnv; readonly io: CodexHomeIo;
  readonly toolApprovalOwner?: CodexToolApprovalOwner;
  readonly startupTrace?: StartupTrace | undefined;
  readonly resumeSessionId?: string | null | undefined;
  readonly profile?: StagedCodexProfile | undefined;
}, { reporter }: { reporter?: Pick<ErrorReporter, 'record'> } = {}): Promise<CodexHomeStageResult> {
  if (input.resumeSessionId && !input.profile) {
    return { kind: 'refused', message: 'Configure an app-private Codex session store before resuming a staged session.' };
  }
  const inherit = codexInheritance(input);
  try {
    const home = await prepareCodexHomeForRun({
      runId: input.runId, entry: input.entry,
      sourceCodexHomeDir: resolveSourceCodexHomeDir({ hostEnv: input.hostEnv }),
      seams: resolveCodexHomeSeams(input.io),
      disableLegacySkills: input.nativeCapabilities?.userSettings === false,
      inheritUserConfig: inherit.settings, inheritUserMcp: inherit.mcp,
      toolApprovalOwner: input.toolApprovalOwner,
      startupTrace: input.startupTrace, profile: input.profile,
    });
    return { kind: 'staged', home };
  } catch (err) {
    if (!(err instanceof CodexMcpIsolationError)) throw err;
    const message = recordFailureCopy({
      error: err, operation: 'agent.home.stage', step: 'Isolate the agent home',
      message: codexIsolationFailureCopy({ kind: err.kind }),
    }, { reporter });
    return { kind: 'refused', message };
  }
}
