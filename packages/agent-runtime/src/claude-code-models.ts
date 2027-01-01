import { defaultRuntimeState, type AgentRuntimeState } from './runtime-state.js';
/**
 * @module claude-code-models
 *
 * Credential-free live model discovery for the `claude` runtime def — the `claude` analogue of
 * `codex debug models`.
 *
 * **Why this exists.** `claude` has no list-models subcommand, so without an `ANTHROPIC_API_KEY` the
 * picker used to render `defs/claude/index.ts`'s hand-written `CLAUDE_FALLBACK_MODELS` and nothing else. A
 * subscription-only install therefore never saw a new model (e.g. `claude-opus-5-5`) until someone
 * edited that array and republished.
 *
 * **The two sources, both needing no API key** (verified live against Claude Code 2.1.280):
 *
 *   1. The CLI's own `/model` picker list, via the stream-json control protocol. Writing ONE
 *      `{"type":"control_request","request":{"subtype":"initialize"}}` line to
 *      `claude -p --input-format stream-json --output-format stream-json --verbose` and closing stdin
 *      makes the CLI answer with a `control_response` whose `response.models` is exactly the rows its
 *      interactive `/model` picker renders — the binary's built-in models PLUS the server-fetched
 *      "additional" options — then exit 0. No user message is ever sent, so no model call is made
 *      and nothing is billed; it authenticates with whatever the CLI itself uses (subscription OAuth
 *      included). This is the same `initialize` handshake the Claude Agent SDK's `supportedModels()`
 *      rides on.
 *   2. `~/.claude.json`'s `additionalModelOptionsCache` — the server-fetched "additional" picker rows
 *      Claude Code persists on every session start's bootstrap fetch (headless `-p` runs included;
 *      it only rewrites the file when the payload changed). Only the server's extras, NOT the
 *      built-in rows, so it is strictly weaker than (1); it is read only when (1) yields nothing — an
 *      older CLI without the control protocol, a fork bin (`openclaude`), a timeout.
 *
 * **Enrichment, never a gate.** Every failure resolves to `null` ("nothing to add"), and a non-null
 * result contains only discovered rows. Packaged fallback rows are kept separate by the snapshot layer.
 *
 * The cache-file parser ({@link parseClaudeCodePickerCache}) is shared with
 * `scripts/check-model-fallback-freshness.ts` so the freshness guard and the runtime can never
 * disagree about what that cache says.
 */
import { execFile, type ChildProcess, type ExecFileOptions, type SpawnOptions } from 'node:child_process';
import { killProbeTree } from './probe-tree.js';
import { launchProbe, observeDiscoveryProcess } from './discovery-policy.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';

import { planCommandInvocation } from '@jini-ai/core/contracts/runtime';

import { ambientCommandShell } from './invocation.js';
import { sanitizeCustomModel } from './models.js';
import type { RuntimeEnv, RuntimeModelOption } from '@jini-ai/core/contracts/agents';

/** A spawn costs ~2.5s and the picker list only moves when Claude Code updates or the server's
 *  "additional" options change, so one answer is trusted for this long per process. Failures are
 *  cached for the same window so a broken CLI is not re-spawned on every detection pass. */
const CLAUDE_CODE_MODEL_CACHE_TTL_MS = 30 * 60_000;

/** Measured ~2.5s on a warm machine (the CLI performs its bootstrap fetch before answering). */
const CLAUDE_CODE_INIT_TIMEOUT_MS = 8_000;

/** The single stdin line that asks the CLI for its initialize payload (which carries `models`). */
export const CLAUDE_CODE_INITIALIZE_REQUEST =
  '{"type":"control_request","request_id":"jini-model-probe","request":{"subtype":"initialize"}}\n';

/**
 * argv for the initialize probe.
 *
 * `--no-session-persistence`: no transcript is written. `--strict-mcp-config` with no `--mcp-config`:
 * none of the operator's MCP servers are started. `disableAllHooks`: the operator's SessionStart
 * hooks do not fire for a metadata probe (verified: without it, two user hooks ran). User settings
 * are otherwise kept, because they can change what the picker offers (e.g. `availableModels`).
 */
export const CLAUDE_CODE_INITIALIZE_ARGS: readonly string[] = [
  '-p',
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  '--verbose',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--settings', '{"disableAllHooks":true}',
];

// Original normalization before saved IDs supported context markers.
/** Strips the bracketed context-window variant marker (`claude-fable-5-1[1m]`) —
 *  `models.ts#sanitizeCustomModel` rejects brackets, and `--model` accepts the bare name. */

/** Strips the bracketed context-window variant marker (`claude-fable-5-1[1m]`) from these picker
 *  rows: `--model` accepts the bare name. */
export function normalizeClaudePickerModelId(
  { raw }: { raw: string },
  _optional: Record<string, never> = {},
): string {
  return stripTrailingBracketGroup(raw).trim();
}

/** `x[1m]` -> `x`: drops a final `[...]` group (one containing no `]`); leaves `raw` alone otherwise.
 *  Same result as `raw.replace(/\[[^\]]*\]$/, '')`, in one linear pass. */
function stripTrailingBracketGroup(raw: string): string {
  if (!raw.endsWith(']')) return raw;
  const close = raw.length - 1;
  const open = raw.indexOf('[', raw.lastIndexOf(']', close - 1) + 1);
  return open !== -1 && open < close ? raw.slice(0, open) : raw;
}

/** Outcome of parsing `~/.claude.json`. The failure reasons are distinct so the freshness guard can
 *  say WHY it skipped; the runtime treats every failure as "nothing to add". */
export type ClaudeCodePickerCacheParse =
  | { readonly ok: true; readonly ids: readonly string[] }
  | { readonly ok: false; readonly reason: 'invalid-json' | 'no-cache' | 'no-usable-values' };

/**
 * Parses the raw text of `~/.claude.json` down to the model ids in `additionalModelOptionsCache`.
 *
 * @returns Normalized ids (bracket suffix stripped), or a typed reason. Never throws.
 * @complexity O(n) over the cache entries (plus the JSON parse of the whole file).
 */
export function parseClaudeCodePickerCache({ raw }: { raw: string }, _optional: Record<string, never> = {}): ClaudeCodePickerCacheParse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
  const cached = parsed && typeof parsed === 'object'
    ? (parsed as { additionalModelOptionsCache?: unknown }).additionalModelOptionsCache
    : undefined;
  if (!Array.isArray(cached) || cached.length === 0) return { ok: false, reason: 'no-cache' };
  const ids = cached
    .map((entry) => (entry && typeof entry === 'object' ? (entry as { value?: unknown }).value : null))
    .filter((value): value is string => typeof value === 'string')
    .map(raw => normalizeClaudePickerModelId({ raw }))
    .filter((id) => id.length > 0);
  return ids.length > 0 ? { ok: true, ids } : { ok: false, reason: 'no-usable-values' };
}

/** One `response.models` entry of the initialize payload, as far as this module reads it. */
type InitializeModelEntry = { value?: unknown; resolvedModel?: unknown; displayName?: unknown };

/** Raw model array of one successful control response, shared by CLI-only and
 * scoped discovery. Each caller retains its own ID and label normalization. */
export function initializeModelsFromLine({ line }: { line: string }, _optional: Record<string, never> = {}): unknown[] | null {
  try {
    const msg = JSON.parse(line) as { type?: unknown; response?: { subtype?: unknown; response?: { models?: unknown } } };
    if (msg.type !== 'control_response' || msg.response?.subtype !== 'success') return null;
    const models = msg.response.response?.models;
    return Array.isArray(models) ? models : null;
  } catch {
    // Not a JSON line (or a truncated one on timeout) — keep scanning.
    return null;
  }
}

/** Pulls `response.response.models` out of the one `control_response` line, or `null`. */
function findInitializeModels(stdout: string): unknown[] | null {
  for (const line of stdout.split('\n')) {
    const models = line.includes('control_response') ? initializeModelsFromLine({ line }) : null;
    if (models) return models;
  }
  return null;
}

/** The picker rows one initialize entry contributes: its selection value (an alias like `sonnet`,
 *  or a full id) and the concrete model it resolves to. `default` is the sentinel the fallback list
 *  already carries; anything `sanitizeCustomModel` would refuse is dropped rather than rendered. */
function initializeEntryRows(entry: InitializeModelEntry): RuntimeModelOption[] {
  const rows: RuntimeModelOption[] = [];
  const displayName = typeof entry.displayName === 'string' ? entry.displayName : '';
  for (const raw of [entry.value, entry.resolvedModel]) {
    const id = typeof raw === 'string' ? normalizeClaudePickerModelId({ raw }) : 'default';
    // A non-string value contributes nothing, same as the `default` sentinel.
    if (id === 'default' || sanitizeCustomModel({ id: id }) !== id) continue;
    const isAlias = !id.startsWith('claude-');
    rows.push({ id, label: isAlias && displayName ? `${displayName} (alias)` : id });
  }
  return rows;
}

/**
 * Parses the CLI's stream-json stdout for the initialize `control_response` and returns its model
 * rows (aliases and concrete ids, bracket suffixes stripped, deduped, `default` excluded).
 *
 * @returns The rows, or `null` when no well-formed response with at least one usable model exists.
 * @complexity O(s + n) over the stdout length and the n models listed.
 */
export function parseClaudeInitializeModels({ stdout }: { stdout: string }, _optional: Record<string, never> = {}): RuntimeModelOption[] | null {
  const models = findInitializeModels(String(stdout || ''));
  if (!models) return null;
  const seen = new Set<string>();
  const out: RuntimeModelOption[] = [];
  for (const raw of models) {
    if (!raw || typeof raw !== 'object') continue;
    for (const row of initializeEntryRows(raw as InitializeModelEntry)) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
  }
  return out.length > 0 ? out : null;
}

/** Where Claude Code keeps `.claude.json` for this env: `$CLAUDE_CONFIG_DIR` when set, else HOME. */
export function resolveClaudeConfigPath({ env }: { env: RuntimeEnv }, _optional: Record<string, never> = {}): string {
  const configDir = typeof env.CLAUDE_CONFIG_DIR === 'string' ? env.CLAUDE_CONFIG_DIR.trim() : '';
  if (configDir) return join(configDir, '.claude.json');
  const home = typeof env.HOME === 'string' && env.HOME.trim() ? env.HOME.trim() : os.homedir();
  return join(home, '.claude.json');
}

/** The two I/O edges, injectable so tests never spawn a real CLI or read the real home dir. */
export interface ClaudeCodeModelIo {
  /** Runs the initialize probe; resolves to whatever stdout was captured, or `null`. Never rejects. */
  runInitialize(bin: string, env: RuntimeEnv): Promise<string | null>;
  /** Reads a file as UTF-8, or `null` when missing/unreadable. Never rejects. */
  readConfigFile(path: string): Promise<string | null>;
}

function runInitializeProbe(bin: string, env: RuntimeEnv): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const { platform, fallbackComSpec } = ambientCommandShell({});
      const invocation = planCommandInvocation({ command: bin, platform, env }, { args: [...CLAUDE_CODE_INITIALIZE_ARGS], fallbackComSpec });
      const ownGroup = process.platform !== 'win32';
      // execFile forwards `detached` to spawn at runtime, but its typings omit it.
      const options: ExecFileOptions & Pick<SpawnOptions, 'detached'> = {
        env: env as NodeJS.ProcessEnv,
        // Neutral cwd, same reason as `invocation.ts#execAgentFile`: a metadata probe must never
        // pick up (or write into) a project directory.
        cwd: os.tmpdir(),
        timeout: CLAUDE_CODE_INIT_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        detached: ownGroup,
        windowsHide: true,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      };
      let child: ChildProcess | undefined;
      // Armed before execFile's own timeout, which stops only the direct child.
      const treeTimer = setTimeout(() => killProbeTree({ child, signal: 'SIGTERM' }, { ownGroup, timedOut: true }), CLAUDE_CODE_INIT_TIMEOUT_MS);
      treeTimer.unref();
      child = launchProbe(options.env, env => execFile(invocation.command, invocation.args, { ...options, env }, (_err, stdout) => {
        clearTimeout(treeTimer);
        // A timeout or non-zero exit still hands back what was captured; the parser decides.
        resolve(String(stdout));
      }));
      void observeDiscoveryProcess(child);
      child.stdin?.on('error', () => {});
      child.stdin?.end(CLAUDE_CODE_INITIALIZE_REQUEST);
    } catch {
      resolve(null);
    }
  });
}

const defaultIo: ClaudeCodeModelIo = {
  runInitialize: runInitializeProbe,
  readConfigFile: (path) => readFile(path, 'utf8').catch(() => null),
};

let activeIo: ClaudeCodeModelIo = defaultIo;

/** Test-only: install fake I/O (or `null` to restore the real one) and clear the process cache. */
export function setClaudeCodeModelIoForTesting({ io }: { io: ClaudeCodeModelIo | null }, _optional: Record<string, never> = {}): void {
  activeIo = io ?? defaultIo;
  defaultRuntimeState.claudeModels.clear();
}

/** One cache slot per binary + config location + auth-affecting env, fingerprinted so no secret is
 *  retained as a `Map` key. Two accounts on one host must not share a picker list. */
function cacheKeyFor(bin: string, env: RuntimeEnv): string {
  const auth = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN']
    .map((name) => (typeof env[name] === 'string' ? env[name] : ''))
    .join('\u0000');
  const fingerprint = createHash('sha256').update(auth).digest('hex').slice(0, 16);
  return `${bin}\u0000${resolveClaudeConfigPath({ env })}\u0000${fingerprint}`;
}

/** Source (1), then source (2). Never rejects. */
async function discoverClaudeCodeModels(bin: string, env: RuntimeEnv, io: ClaudeCodeModelIo): Promise<readonly RuntimeModelOption[] | null> {
  try {
    const stdout = await io.runInitialize(bin, env);
    const fromCli = stdout ? parseClaudeInitializeModels({ stdout }) : null;
    if (fromCli) return fromCli;
    const raw = await io.readConfigFile(resolveClaudeConfigPath({ env }));
    const cached = raw === null ? null : parseClaudeCodePickerCache({ raw });
    if (!cached?.ok) return null;
    return cached.ids
      .filter((id) => sanitizeCustomModel({ id: id }) === id)
      .map((id) => ({ id, label: id }));
  } catch {
    return null;
  }
}

/** Options for the object call form of {@link loadClaudeCodeModels}. */
export interface ClaudeCodeModelsOptions { state?: AgentRuntimeState; io?: ClaudeCodeModelIo; now?: () => number }

type LoadClaudeCodeModelsRequired = { bin: string; env: RuntimeEnv; fallbackModels?: readonly RuntimeModelOption[] };

/** Normalizes the object and the published positional call forms to one shape. */
function normalizeLoadArgs(
  required: string | LoadClaudeCodeModelsRequired,
  optional: RuntimeEnv | ClaudeCodeModelsOptions,
): { bin: string; env: RuntimeEnv; options: ClaudeCodeModelsOptions } {
  if (typeof required === 'string') return { bin: required, env: optional as RuntimeEnv, options: {} };
  return { bin: required.bin, env: required.env, options: optional as ClaudeCodeModelsOptions };
}

/** One in-flight-or-settled discovery per cache key and TTL window; a miss starts (and caches) a new one. */
function cachedDiscovery(required: {
  bin: string;
  env: RuntimeEnv;
  cache: AgentRuntimeState['claudeModels'];
  io: ClaudeCodeModelIo;
  now: () => number;
}): Promise<readonly RuntimeModelOption[] | null> {
  const { bin, env, cache, io, now } = required;
  const key = cacheKeyFor(bin, env);
  const cached = cache.get(key);
  const pending = cached && cached.expiresAt > now() ? cached.value : null;
  const value = pending ?? discoverClaudeCodeModels(bin, env, io);
  if (!pending) cache.set(key, { expiresAt: now() + CLAUDE_CODE_MODEL_CACHE_TTL_MS, value });
  return value;
}

/**
 * Returns the `claude` model list from the CLI's own picker catalog, or `null` when discovery fails. Needs no API key.
 *
 * @param bin - The resolved `claude` (or fork) binary detection found.
 * @param env - The composed environment for the agent — what a spawn would actually see.
 * @param _fallbackModels - Compatibility argument; packaged rows are offline fallback only.
 * @param now - Injectable clock for TTL tests.
 * @complexity O(f + l) plus, at most once per {@link CLAUDE_CODE_MODEL_CACHE_TTL_MS} per cache key,
 * one CLI spawn bounded by {@link CLAUDE_CODE_INIT_TIMEOUT_MS} and one file read.
 */
export function loadClaudeCodeModels(required: { bin: string; env: RuntimeEnv; fallbackModels?: readonly RuntimeModelOption[] }, optional?: ClaudeCodeModelsOptions): Promise<RuntimeModelOption[] | null>;
/** Published positional form remains additive compatibility. */
export function loadClaudeCodeModels(bin: string, env: RuntimeEnv, fallbackModels: readonly RuntimeModelOption[], now?: () => number): Promise<RuntimeModelOption[] | null>;
export async function loadClaudeCodeModels(
  required: string | { bin: string; env: RuntimeEnv; fallbackModels?: readonly RuntimeModelOption[] },
  optional: RuntimeEnv | ClaudeCodeModelsOptions = {},
  _fallbackModels: readonly RuntimeModelOption[] = [],
  clock: () => number = Date.now,
): Promise<RuntimeModelOption[] | null> {
  const { bin, env, options } = normalizeLoadArgs(required, optional);
  const state = options.state ?? defaultRuntimeState;
  // The test-installed I/O only applies to the shared default state; an injected state gets real I/O.
  const io = options.io ?? (state === defaultRuntimeState ? activeIo : defaultIo);
  const live = await cachedDiscovery({ bin, env, cache: state.claudeModels, io, now: options.now ?? clock });
  return live && live.length > 0 ? [...live] : null;
}
