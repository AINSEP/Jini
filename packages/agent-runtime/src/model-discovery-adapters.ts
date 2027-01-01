import { recordFallback } from '@jini-ai/core/contracts/observability-module';
import { claudeModelConfig } from './defs/claude/model-discovery.js';
import { claudeDefaultEffort } from './defs/claude/effort.js';
import { defaultRuntimeState, type AgentRuntimeState } from './runtime-state.js';
import { execFile, type ExecFileOptions } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { planCommandInvocation } from '@jini-ai/core/contracts/runtime';
import { nativeAcpModelProbe } from './acp-model-probe.js';
import {
  type AcpModelProbe,
} from '@jini-ai/core/contracts/agents';
import { CLAUDE_CODE_INITIALIZE_ARGS, CLAUDE_CODE_INITIALIZE_REQUEST, initializeModelsFromLine } from './claude-code-models.js';
import { listProviderModels, type ProviderModelsInput } from './providers/model-catalog.js';
import { killProbeTree } from './probe-tree.js';
import { ambientCommandShell, execAgentFile, type AmbientCommandShell } from './invocation.js';
import { launchProbe, observeDiscoveryProcess } from './discovery-policy.js';
import { scheduleProbeProcess } from './probe-scheduler.js';
import { probeDroidSdk } from './model-discovery-sdk.js';
import { readModelConfiguration } from './model-discovery-config.js';
import { parseSettingsJson } from './model-discovery-config-types.js';
import { ModelProbeError, modelIdentityKind } from './core/model-discovery-shared.js';
import { withModelProbeTimeout } from './probe-clock.js';
import type { AgentDiscoveryConfiguration } from './model-discovery-types.js';
import type {
  DiscoveredModel,
  ModelDiscoveryContext,
  ModelDiscoveryDeps,
  ModelProbeResult,
  ProviderModelsKind,
} from '@jini-ai/core/contracts/agents';

const ACP_ARGS: Record<string, readonly string[]> = {
  amr: ['agent', 'run', '--runtime', 'opencode'],
  auggie: ['--acp'], cline: ['--acp'], devin: ['--permission-mode', 'dangerous', '--respect-workspace-trust', 'false', 'acp'],
  goose: ['acp'], hermes: ['acp', '--accept-hooks'], kilo: ['acp'], kimi: ['acp'], kiro: ['acp'], reasonix: ['acp'], 'trae-cli': ['acp', 'serve'], vibe: [],
};
const CLI_ARGS: Record<string, readonly string[]> = {
  // UNVERIFIED adapters: commands documented by upstream/the survey; schemas need installed checks.
  amp: ['plugins', 'show-agent-options', '--json'], crush: ['models'], deepseek: ['models'], qoder: ['--list-models'],
};
export function modelProbeTimeoutMs({ agentId }: { agentId: string }, _optional: Record<string, never> = {}): number {
  if (ACP_ARGS[agentId] || ['claude', 'codebuddy', 'pi', 'droid'].includes(agentId)) return 15_000;
  return 10_000;
}
/** Shared CLI-subcommand adapter. Output parsers are pure def-owned functions, not vendor tools. */
export async function probeCliSubcommand({ context, config, deps, signal }: { context: ModelDiscoveryContext; config: AgentDiscoveryConfiguration; deps: ModelDiscoveryDeps; signal: AbortSignal }, _optional: Record<string, never> = {}): Promise<ModelProbeResult> {
  const timeoutMs = config.timeoutMs ?? 8_000;
  const { stdout } = await withModelProbeTimeout({ timeoutMs, work: async active => {
    const run = (args: readonly string[]) => deps.process.run({ context, args, signal: active, timeoutMs });
    const args = config.args ?? [];
    try { return await run(context.rejectedOpenCodeModel ? [...args, '--refresh'] : args); }
    catch (error) {
      // Both listings share one deadline so disk-cache recovery retains its reserved time.
      if (!config.fallbackArgs || active.aborted) throw error;
      recordFallback({ port: deps.observability, wanted: 'model-metadata', used: 'plain-list', reasonCode: 'LIST_FAILED', error });
      return run(config.fallbackArgs);
    }
  } }, { parent: signal });
  const models = config.parse?.({ stdout });
  if (!models) throw new ModelProbeError('malformed-response');
  // The bracketed class is `\s` minus line terminators, so neither end of the line can slide into
  // a neighbouring line (which is what made the plain `\s*` version backtrack quadratically).
  const defaultSelectionId = stdout.match(/^[\t\v\f \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]*Default model:\s*(\S+)[\t\v\f \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]*$/mi)?.[1];
  return { models, source: 'cli', coverage: 'account', ...(defaultSelectionId ? { defaultSelectionId } : {}) };
}
/** Spread a native default selection only when the source reported one. */
function withDefaultSelection(defaultSelectionId: string | undefined): { defaultSelectionId?: string } {
  return defaultSelectionId ? { defaultSelectionId } : {};
}
type ClaudeModelRow = { value?: unknown; resolvedModel?: unknown; displayName?: unknown } | null;
/** One selection row, plus its concrete resolved row when the selection is an alias. */
/** A selection that resolves to another id is an alias; an unresolved one is classified by shape. */
function selectionIdentityKind(id: string, resolvedId: string | undefined) {
  return resolvedId ? 'alias' as const : modelIdentityKind({ id });
}
/** The initialize rows carry no default effort, so the docs-derived per-model level is attached. */
function withClaudeDefaultEffort(modelId: string): { defaultReasoning?: string } {
  const level = claudeDefaultEffort({ modelId });
  return level ? { defaultReasoning: level } : {};
}
function claudeSelectionModels(id: string, resolvedId: string | undefined, displayName: unknown): DiscoveredModel[] {
  const label = typeof displayName === 'string' && displayName.trim() ? displayName.trim() : resolvedId || id;
  const identityKind = id === resolvedId ? 'concrete' : selectionIdentityKind(id, resolvedId);
  const selection: DiscoveredModel = { id, label, identityKind, ...(resolvedId ? { resolvedId } : {}), ...withClaudeDefaultEffort(resolvedId ?? id) };
  if (!resolvedId || id === resolvedId) return [selection];
  return [selection, { id: resolvedId, label, identityKind: modelIdentityKind({ id: resolvedId }), ...withClaudeDefaultEffort(resolvedId) }];
}
/** The picker rows one initialize row contributes; the `default` row also names the default selection. */
function claudeRowModels(id: string, resolvedId: string | undefined, displayName: unknown): { models: DiscoveredModel[]; defaultId?: string } {
  if (id !== 'default') return { models: claudeSelectionModels(id, resolvedId, displayName) };
  // This displayName describes the CLI's default policy, not the model it resolves to.
  if (!resolvedId || modelIdentityKind({ id: resolvedId }) !== 'concrete') return { models: [] };
  return { models: [{ id: resolvedId, label: resolvedId, identityKind: 'concrete', ...withClaudeDefaultEffort(resolvedId) }], defaultId: resolvedId };
}
function claudeInitializeResult(rows: readonly unknown[]): ModelProbeResult {
  const models: DiscoveredModel[] = [];
  let defaultSelectionId: string | undefined;
  for (const raw of rows) {
    const row = raw as ClaudeModelRow;
    if (!row || typeof row.value !== 'string') continue;
    const id = row.value.trim();
    const resolvedId = typeof row.resolvedModel === 'string' ? row.resolvedModel.trim() : undefined;
    const rowResult = claudeRowModels(id, resolvedId, row.displayName);
    models.push(...rowResult.models);
    if (rowResult.defaultId) defaultSelectionId = rowResult.defaultId;
  }
  return { models, source: 'rpc', coverage: 'account', ...withDefaultSelection(defaultSelectionId) };
}
/** Keep selection IDs, resolved concrete IDs and display names, including capability variants.
 * Default-policy display names become the exact resolved ID; malformed responses return null.
 * @complexity O(s + n) time and space in stdout length s and listed models n.
 */
export function parseClaudeInitializeMetadata({ stdout }: { stdout: string }, _optional: Record<string, never> = {}): ModelProbeResult | null {
  for (const line of stdout.split('\n')) {
    const rows = initializeModelsFromLine({ line });
    if (rows) return claudeInitializeResult(rows);
  }
  return null;
}
/** Shared initialize category; CodeBuddy compatibility remains UNVERIFIED locally. */
export async function probeClaudeInitialize({ context, deps, signal }: { context: ModelDiscoveryContext; deps: ModelDiscoveryDeps; signal: AbortSignal }, _optional: Record<string, never> = {}): Promise<ModelProbeResult> {
  const args = [...CLAUDE_CODE_INITIALIZE_ARGS];
  if (context.settingSources) args.push('--setting-sources', context.settingSources.join(','));
  // The last settings argument must still disable hooks; the probe never executes hooks.
  // Inline JSON is used as is; anything else names a settings file to read.
  const raw = await claudeModelConfig.settingsRaw(context, deps, signal);
  const settings = raw ? parseSettingsJson({ raw }) : undefined;
  if (settings) args.push('--settings', JSON.stringify({ ...settings, disableAllHooks: true }));
  const result = await deps.process.run({ context, args, stdin: CLAUDE_CODE_INITIALIZE_REQUEST, signal, timeoutMs: 15_000 });
  const metadata = parseClaudeInitializeMetadata({ stdout: result.stdout });
  if (!metadata?.models.length) throw new ModelProbeError('malformed-response');
  return metadata;
}
const PROVIDER_LIST_FAILURES: Partial<Record<ProviderModelsKind, ModelProbeError['code']>> = { auth_failed: 'auth-missing', timeout: 'timeout' };
/** Aider qualifies listed rows with the provider of a qualified selection ("openai/" for "openai/gpt-x"). */
function aiderProviderPrefix(agentId: string, selection: string | undefined): string {
  return agentId === 'aider' && selection?.includes('/') ? selection.slice(0, selection.indexOf('/') + 1) : '';
}
export async function probeProviderApi(
  { agentId, context, deps, signal }: { agentId: string; context: ModelDiscoveryContext; deps: ModelDiscoveryDeps; signal: AbortSignal },
  _optional: Record<string, never> = {},
): Promise<ModelProbeResult> {
  const config = await readModelConfiguration({ agentId, context, deps, signal });
  const effectiveContext = config.selection ? { ...context, model: config.selection } : context;
  const input = await deps.credential.connection({ agentId, context: effectiveContext, signal });
  if (!input) throw new ModelProbeError('auth-missing');
  if (input.protocol === 'bedrock' || input.protocol === 'azure') throw new ModelProbeError('unsupported-version');
  const result = await deps.http.list({ ...input, signal });
  if (!result.ok || !result.models) throw new ModelProbeError(PROVIDER_LIST_FAILURES[result.kind] ?? 'offline');
  const prefix = aiderProviderPrefix(agentId, config.selection);
  return { models: result.models.map((row) => ({ ...row, id: prefix && !row.id.startsWith(prefix) ? `${prefix}${row.id}` : row.id })), source: 'provider-api', coverage: 'provider' };
}
type CliCache = { path(env: ModelDiscoveryContext['env'], home: string): string; models(data: Record<string, unknown>): DiscoveredModel[] };
const optionCacheModels = (data: Record<string, unknown>) => configurationCacheModels(data.additionalModelOptionsCache);
const CLI_CACHES: ReadonlyMap<string, CliCache> = new Map<string, CliCache>([
  ['codex', { path: (env, home) => join(env.CODEX_HOME || join(home, '.codex'), 'models_cache.json'), models: (data) => configurationCacheModels(data.models) }],
  ['opencode', { path: (env, home) => join(env.XDG_CACHE_HOME || join(home, '.cache'), 'opencode/models.json'), models: opencodeCacheModels }],
  ['claude', { path: (env, home) => join(env.CLAUDE_CONFIG_DIR || home, '.claude.json'), models: optionCacheModels }],
  // UNVERIFIED CodeBuddy cache schema. Configured model is weaker than an account catalog.
  ['codebuddy', { path: (_env, home) => join(home, '.codebuddy/settings.json'), models: optionCacheModels }],
]);
/** Caches are partial observed catalogs, always stale, never silently promoted to live. */
export async function probeCliCache({ agentId, context, deps, signal }: { agentId: string; context: ModelDiscoveryContext; deps: ModelDiscoveryDeps; signal: AbortSignal }, _optional: Record<string, never> = {}): Promise<ModelProbeResult> {
  const cache = CLI_CACHES.get(agentId);
  if (!cache) throw new ModelProbeError('unsupported-version');
  const raw = await deps.fs.read(cache.path(context.env, context.env.HOME || homedir()), { signal });
  const data = raw ? parseSettingsJson({ raw }) : null;
  if (!data) throw new ModelProbeError('offline');
  return { models: cache.models(data), source: 'cli-cache', coverage: 'observed' };
}
function opencodeCacheModels(data: Record<string, unknown>): DiscoveredModel[] {
  return Object.entries(data).flatMap(([provider, value]) => {
    const entries = value && typeof value === 'object' ? (value as { models?: Record<string, { name?: string }> }).models : undefined;
    return Object.entries(entries || {}).map(([id, row]) => ({ id: `${provider}/${id}`, label: row.name || `${provider}/${id}`, provider, identityKind: modelIdentityKind({ id }) }));
  });
}
function configurationCacheModels(entries: unknown): DiscoveredModel[] {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((row) => {
    const id = firstString(row?.slug, row?.value, row?.id);
    return id ? [{ id, label: row.display_name || row.displayName || id, identityKind: modelIdentityKind({ id }) }] : [];
  });
}
/** The first argument that is a string, or `undefined` when none is. */
function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string');
}
function parseGenericCliModels(stdout: string): DiscoveredModel[] {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout); } catch { parsed = null; }
  if (parsed) {
    const object = parsed as { models?: unknown; model?: unknown };
    const entries = Array.isArray(parsed) ? parsed : object.models;
    if (Array.isArray(entries)) return entries.flatMap((row) => {
      const id = firstString(row, row?.id, row?.model);
      return id ? [{ id, label: typeof row?.name === 'string' ? row.name : id, identityKind: modelIdentityKind({ id }) }] : [];
    });
  }
  return stdout.split('\n').flatMap((line) => {
    const match = line.trim().match(/^(?:[-*•]\s*)?(\w[\w./:[\]-]*)(?:\s+-\s+(\S.*))?$/);
    if (!match || /^(models|available|provider|model)$/i.test(match[1]!)) return [];
    return [{ id: match[1]!, label: match[2] || match[1]!, identityKind: modelIdentityKind({ id: match[1]! }) }];
  });
}
type AgentProbe = (agentId: string, context: ModelDiscoveryContext, deps: ModelDiscoveryDeps, signal: AbortSignal) => Promise<ModelProbeResult>;
const probeProviderCatalog: AgentProbe = (agentId, context, deps, signal) => probeProviderApi({ agentId, context, deps, signal });
const probeRpc: AgentProbe = (agentId, context, deps, signal) => deps.rpc.probe({ agentId, context, signal });
async function probeClaudeCatalog(agentId: string, context: ModelDiscoveryContext, deps: ModelDiscoveryDeps, signal: AbortSignal): Promise<ModelProbeResult> {
  try {
    return await probeClaudeInitialize({ context, deps, signal });
  } catch (error) {
    recordFallback({ port: deps.observability, wanted: 'model-initialize', used: 'provider-api', reasonCode: 'INITIALIZE_FAILED', error });
    try { return await probeProviderApi({ agentId, context, deps, signal }); }
    catch (cause) {
      recordFallback({ port: deps.observability, wanted: 'model-list', used: 'disk-cache', reasonCode: 'LIST_FAILED', error: cause });
      return probeCliCache({ agentId, context, deps, signal });
    }
  }
}
async function probeCodeBuddyCatalog(agentId: string, context: ModelDiscoveryContext, deps: ModelDiscoveryDeps, signal: AbortSignal): Promise<ModelProbeResult> {
  // UNVERIFIED: survey identifies initialize compatibility as a candidate, not a guarantee.
  // Try the same prompt-free metadata category; failed compatibility stays explicitly offline.
  try { return await probeClaudeInitialize({ context, deps, signal }); }
  catch (cause) {
    recordFallback({ port: deps.observability, wanted: 'model-list', used: 'disk-cache', reasonCode: 'LIST_FAILED', error: cause });
    return probeCliCache({ agentId, context, deps, signal });
  }
}
/** Agents with a dedicated discovery category, checked before any declared listing command. */
const AGENT_PROBES: ReadonlyMap<string, AgentProbe> = new Map<string, AgentProbe>([
  ['claude', probeClaudeCatalog],
  ['pi', probeRpc], ['droid', probeRpc],
  // UNVERIFIED CLI-owned effective credential adapters; OAuth/unknown endpoints require host ports.
  ['aider', probeProviderCatalog], ['qwen', probeProviderCatalog], ['mimo', probeProviderCatalog],
  ['codebuddy', probeCodeBuddyCatalog],
]);
const DISK_CACHE_LISTINGS: ReadonlySet<string> = new Set(['codex', 'opencode']);
async function probeDeclaredListing(agentId: string, context: ModelDiscoveryContext, configuration: AgentDiscoveryConfiguration, deps: ModelDiscoveryDeps, signal: AbortSignal): Promise<ModelProbeResult> {
  // Only disk-cache adapters reserve two seconds for recovery. Antigravity has no disk
  // fallback, so its declared listing timeout can use the full outer discovery budget.
  const diskCache = DISK_CACHE_LISTINGS.has(agentId);
  const budget = modelProbeTimeoutMs({ agentId }) - (diskCache ? 2_000 : 0);
  const timeoutMs = Math.min(configuration.timeoutMs ?? 8_000, budget);
  try { return await probeCliSubcommand({ context, config: { ...configuration, timeoutMs }, deps, signal }); }
  catch (error) {
    if (!diskCache) throw error;
    recordFallback({ port: deps.observability, wanted: 'model-list', used: 'disk-cache', reasonCode: 'LIST_FAILED', error });
    try { return await probeCliCache({ agentId, context, deps, signal }); } catch { throw error; }
  }
}
async function probeAmrAcp(context: ModelDiscoveryContext, deps: ModelDiscoveryDeps, signal: AbortSignal): Promise<ModelProbeResult> {
  const metadata = await deps.acp.probe({ context, args: ACP_ARGS.amr!, signal });
  const first = metadata.models.find((row) => row.id !== 'default' && modelIdentityKind({ id: row.id }) === 'concrete');
  if (!first) throw new ModelProbeError('malformed-response');
  return { ...metadata, defaultSelectionId: context.env.VELA_DEFAULT_MODEL || metadata.defaultSelectionId || first.id };
}
async function probeAmrList(context: ModelDiscoveryContext, configuration: AgentDiscoveryConfiguration, deps: ModelDiscoveryDeps, signal: AbortSignal): Promise<ModelProbeResult> {
  const result = await deps.process.run({ context, args: ['model', 'list', '--format', 'json'], signal, timeoutMs: 10_000 });
  const models = configuration.parse?.({ stdout: result.stdout }) || [];
  // Vela requires an explicit concrete set_model before prompting; retain the first native row.
  const first = models.find((row) => row.id !== 'default');
  return { models, source: 'cli', coverage: 'account', ...(first ? { defaultSelectionId: context.env.VELA_DEFAULT_MODEL || first.id } : {}) };
}
async function probeAmrCatalog(context: ModelDiscoveryContext, configuration: AgentDiscoveryConfiguration, deps: ModelDiscoveryDeps, signal: AbortSignal): Promise<ModelProbeResult> {
  // Every ACP def uses this category. Vela's documented list command remains a fallback
  // when its ACP version omits the model catalog; launch still confirms explicit selection.
  try { return await probeAmrAcp(context, deps, signal); }
  catch (error) {
    if (signal.aborted) throw error;
    recordFallback({ port: deps.observability, wanted: 'acp', used: 'cli', reasonCode: 'CATALOG_UNAVAILABLE', error });
  }
  return probeAmrList(context, configuration, deps, signal);
}
export async function probeAgentCatalog({ agentId, context, configuration, deps, signal }: { agentId: string; context: ModelDiscoveryContext; configuration: AgentDiscoveryConfiguration; deps: ModelDiscoveryDeps; signal: AbortSignal }, _optional: Record<string, never> = {}): Promise<ModelProbeResult> {
  const acpArgs = ACP_ARGS[agentId];
  // UNVERIFIED installed ACP agents: existing declared commands; metadata preserves native defaults.
  if (acpArgs && agentId !== 'amr') return deps.acp.probe({ context, args: acpArgs, signal });
  const probe = AGENT_PROBES.get(agentId);
  if (probe) return probe(agentId, context, deps, signal);
  if (configuration.args) return probeDeclaredListing(agentId, context, configuration, deps, signal);
  if (agentId === 'amr') return probeAmrCatalog(context, configuration, deps, signal);
  const args = CLI_ARGS[agentId];
  if (!args) throw new ModelProbeError('unsupported-version');
  return probeCliSubcommand({ context, config: { ...configuration, args, parse: ({ stdout }) => parseGenericCliModels(stdout) }, deps, signal });
}

function runProcess(input: Parameters<ModelDiscoveryDeps['process']['run']>[0]): ReturnType<ModelDiscoveryDeps['process']['run']> {
  // Node can add NODE_V8_COVERAGE to an explicit env; the context still owns the launch fingerprint.
  const env = { ...input.context.env };
  if (input.stdin === undefined) return execAgentFile({ command: input.context.executable, args: [...input.args] }, { options: {
    cwd: input.context.cwd, env, signal: input.signal,
    timeout: input.timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024,
  } }).then(({ stdout, stderr }) => ({ stdout: String(stdout), stderr: String(stderr) }));
  return scheduleProbeProcess({ work: () => new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    let completed = false;
    let captured = '';
    let child: ReturnType<typeof execFile> | undefined;
    const { platform, fallbackComSpec } = ambientCommandShell({});
    const invocation = planCommandInvocation({ command: input.context.executable, platform, env: input.context.env }, { args: [...input.args], fallbackComSpec });
    /** Settles the probe with the exec outcome; an error only rejects when nothing completed first. */
    const settle = (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
      if (error && !completed) reject(error);
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    };
    // A failed metadata script can leave helpers in its group after it has exited itself.
    // Register before execFile so cancellation can find descendants before the leader is reaped.
    const killTree = () => killProbeTree({ child, signal: 'SIGKILL' });
    const treeTimer = setTimeout(() => killProbeTree({ child, signal: 'SIGKILL' }, { timedOut: true }), input.timeoutMs);
    const stopWatching = () => {
      clearTimeout(treeTimer);
      input.signal.removeEventListener('abort', killTree);
    };
    // The former process-group option relied on this assumption:
    // execFile forwards `detached` to spawn at runtime, but its typings omit it; a typed
    // variable (not a literal) keeps the process-group option without a cast.
    // Node's actual spawn call omits `detached`, so this path uses live descendant cleanup.
    const options: ExecFileOptions = { cwd: input.context.cwd, env,
      timeout: input.timeoutMs, killSignal: 'SIGKILL', signal: input.signal, maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    };
    const onExit: typeof settle = (error, stdout, stderr) => {
      stopWatching();
      if (error) killTree();
      // Wait for a still-running child to close before settling; otherwise settle now.
      const settleOutcome = settle.bind(undefined, error, stdout, stderr);
      if (child?.pid && child.exitCode === null && child.signalCode === null) child.once('close', settleOutcome);
      else settleOutcome();
    };
    try {
      input.signal.addEventListener('abort', killTree, { once: true });
      child = launchProbe(env, env => execFile(invocation.command, invocation.args, { ...options, env }, onExit));
    } catch (error) {
      stopWatching();
      reject(error);
      return;
    }
    void observeDiscoveryProcess(child);
    // No already-aborted check here: the probe scheduler refuses a cancelled signal immediately
    // before running this executor, and nothing between that check and this line yields.
    if (input.complete) child.stdout?.on('data', (chunk) => {
      captured += String(chunk);
      if (input.complete?.(captured)) { completed = true; killTree(); }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input.stdin);
  }) }, { signal: input.signal });
}
/** Load the catalog owner only for a default URL, so importing the runtime never needs this peer.
 * @param required - The vendor whose default endpoint is needed.
 * @returns The catalog-owned base URL; explicit host URLs bypass this lookup.
 * @throws An actionable load error retaining the original import failure as its cause.
 * @complexity O(1) lookup after Node's cached module load.
 */
type ProviderCatalogModule = typeof import('@jini-ai/integrations/media-providers/catalog');
/** The module-loading port for the optional catalog peer; Node's dynamic import by default. */
type ProviderCatalogImport = () => Promise<{ readonly VENDOR_API_BASE_URLS: Readonly<Record<keyof ProviderCatalogModule['VENDOR_API_BASE_URLS'], string>> }>;
const importProviderCatalog: ProviderCatalogImport = () => import('@jini-ai/integrations/media-providers/catalog');
async function defaultProviderBaseUrl(
  { provider }: { provider: keyof ProviderCatalogModule['VENDOR_API_BASE_URLS'] },
  { importCatalog }: { importCatalog: ProviderCatalogImport },
): Promise<string> {
  try {
    const { VENDOR_API_BASE_URLS } = await importCatalog();
    return VENDOR_API_BASE_URLS[provider];
  } catch (cause) {
    throw new Error('Could not load @jini-ai/integrations/media-providers/catalog. Install the optional peer @jini-ai/integrations or inject ModelDiscoveryDeps.credential to discover models with default provider URLs.', { cause });
  }
}

type ProviderName = keyof typeof import('@jini-ai/integrations/media-providers/catalog').VENDOR_API_BASE_URLS;
type EnvConnection = {
  protocol: ProviderModelsInput['protocol']; provider: ProviderName; key: string;
  matches(selected: string, agentId: string, env: ModelDiscoveryContext['env']): boolean;
  baseUrl(env: ModelDiscoveryContext['env']): string | undefined;
};
/** First matching rule with its key present wins; a match without a key falls through to the next rule. */
const ENV_CONNECTIONS: readonly EnvConnection[] = [
  { protocol: 'anthropic', provider: 'anthropic', key: 'ANTHROPIC_API_KEY', matches: (selected) => /^(anthropic\/|claude-)/.test(selected), baseUrl: (env) => env.ANTHROPIC_BASE_URL },
  { protocol: 'google', provider: 'google', key: 'GEMINI_API_KEY', matches: (selected) => /^(gemini\/|google\/|gemini-)/.test(selected), baseUrl: () => undefined },
  { protocol: 'openai', provider: 'openrouter', key: 'OPENROUTER_API_KEY', matches: (selected) => selected.startsWith('openrouter/'), baseUrl: (env) => env.OPENROUTER_API_BASE },
  { protocol: 'openai', provider: 'openai', key: 'OPENAI_API_KEY',
    matches: (selected, agentId, env) => /^(openai\/|gpt-|o\d)/.test(selected) || agentId === 'qwen' && Boolean(env.OPENAI_MODEL || env.OPENAI_BASE_URL),
    baseUrl: (env) => env.OPENAI_BASE_URL || env.OPENAI_API_BASE },
];
async function envConnection(rule: EnvConnection, env: ModelDiscoveryContext['env'], importCatalog: ProviderCatalogImport): Promise<ProviderModelsInput> {
  return { protocol: rule.protocol, baseUrl: rule.baseUrl(env) || await defaultProviderBaseUrl({ provider: rule.provider }, { importCatalog }), apiKey: env[rule.key]! };
}
function selectedModelFromEnv(agentId: string, env: ModelDiscoveryContext['env']): string | undefined {
  if (agentId === 'aider') return env.AIDER_MODEL;
  return agentId === 'qwen' ? env.QWEN_MODEL || env.OPENAI_MODEL : undefined;
}
/** The env-backed credential port. `importCatalog` loads the optional provider-catalog peer for
 * default base URLs; injectable so a missing peer is testable without uninstalling it. */
export function createEnvCredentialPort(
  _required: Record<string, never> = {},
  { importCatalog = importProviderCatalog }: { importCatalog?: ProviderCatalogImport } = {},
): ModelDiscoveryDeps['credential'] {
  return { async connection({ agentId, context }) {
    // Deliberately do not steal tokens from another CLI's store. Hosts can inject keychain/OAuth
    // handles. BYOK env is usable only when it identifies this CLI's effective provider.
    const env = context.env;
    if (agentId === 'claude' && env.ANTHROPIC_API_KEY) return envConnection(ENV_CONNECTIONS[0]!, env, importCatalog);
    const selected = context.model || selectedModelFromEnv(agentId, env);
    if (!selected) return null;
    const rule = ENV_CONNECTIONS.find((candidate) => candidate.matches(selected, agentId, env) && env[candidate.key]);
    return rule ? envConnection(rule, env, importCatalog) : null;
  } };
}
export const defaultModelDiscoveryDeps: ModelDiscoveryDeps = {
  process: { run: runProcess },
  fs: {
    read: (path, { signal }) => readFile(path, { encoding: 'utf8', signal }).catch(() => null),
    async projectRoot({ cwd, signal }) {
      let directory = cwd;
      for (let depth = 0; depth < 64 && !signal.aborted; depth++) {
        if (await stat(join(directory, '.git')).then(() => true, () => false)) return directory;
        const parent = dirname(directory); if (parent === directory) break;
        directory = parent;
      }
      return null;
    },
  },
  http: { list: (input) => { const { protocol, baseUrl, apiKey, ...optional } = input; return listProviderModels({ protocol, baseUrl, apiKey }, optional); } },
  credential: createEnvCredentialPort(),
  acp: createAcpDiscoveryAdapter({ probe: nativeAcpModelProbe }),
  rpc: { async probe({ agentId, context, signal }) {
    // UNVERIFIED locally: use official prompt-free SDK interfaces, not invented CLI flags.
    if (agentId === 'droid') return probeDroidSdk({ context, deps: defaultModelDiscoveryDeps, signal });
    if (agentId !== 'pi') throw new ModelProbeError('unsupported-version');
    const { stdout } = await defaultModelDiscoveryDeps.process.run({ context, args: ['--mode', 'rpc'], stdin: '{"type":"get_available_models","id":"catalog"}\n{"type":"get_state","id":"state"}\n', signal, timeoutMs: 15_000,
      complete: (output) => {
        try { const metadata = parsePiRpcMetadata({ stdout: output }); return Boolean(metadata.defaultSelectionId); } catch { return false; }
      } });
    return parsePiRpcMetadata({ stdout });
  } },
  clock: { now: Date.now }, cache: defaultRuntimeState.modelCatalog,
};
type PiRpcResponse = { type?: string; command?: string; success?: boolean; data?: { models?: unknown[]; model?: { provider?: string; id?: string } } };
/** A successful Pi RPC response, or null for events, failures and non-JSON lines. */
function piRpcResponse(line: string): PiRpcResponse | null {
  let response: PiRpcResponse;
  try { response = JSON.parse(line); } catch { return null; }
  return response.type === 'response' && response.success ? response : null;
}
function piCatalogModels(response: PiRpcResponse): DiscoveredModel[] {
  if (response.command !== 'get_available_models' || !Array.isArray(response.data?.models)) return [];
  return response.data.models.flatMap((raw) => {
    const row = raw as { provider?: string; id?: string; name?: string };
    return row.provider && row.id ? [{ id: `${row.provider}/${row.id}`, label: row.name || row.id, provider: row.provider, identityKind: modelIdentityKind({ id: row.id }) }] : [];
  });
}
function piCurrentSelection(response: PiRpcResponse): string | undefined {
  const model = response.command === 'get_state' ? response.data?.model : undefined;
  return model?.provider && model.id ? `${model.provider}/${model.id}` : undefined;
}
/** Pi's native RPC supplies catalog AND current provider/id without making an inference call. */
export function parsePiRpcMetadata({ stdout }: { stdout: string }, _optional: Record<string, never> = {}): ModelProbeResult {
  const models: DiscoveredModel[] = []; let defaultSelectionId: string | undefined;
  for (const response of stdout.split('\n').map(piRpcResponse)) {
    if (!response) continue;
    models.push(...piCatalogModels(response));
    defaultSelectionId = piCurrentSelection(response) ?? defaultSelectionId;
  }
  if (!models.length) throw new ModelProbeError('malformed-response');
  return { models, source: 'rpc', coverage: 'account', ...withDefaultSelection(defaultSelectionId) };
}

/** Stable dependency identity preserves the existing per-host single-probe budget as well as its cache. */
export function getRuntimeModelDiscoveryDeps({ state }: { state: AgentRuntimeState }, _optional: Record<string, never> = {}): ModelDiscoveryDeps {
  if (state === defaultRuntimeState) return defaultModelDiscoveryDeps;
  state.discoveryDeps ??= { ...defaultModelDiscoveryDeps, cache: state.modelCatalog,
    acp: createAcpDiscoveryAdapter({ probe: state.acpModelProbe ?? nativeAcpModelProbe }),
  };
  return state.discoveryDeps;
}

/** Adapt the existing ACP port to catalog metadata; array-only transports cannot claim a default.
 * Keeps invocation normalization, cancellation and the shared process budget in the native adapter.
 * @param required - The host's existing ACP probe, optionally capable of reporting current selection.
 * @param optional - `commandShell`: the ambient platform and `ComSpec` the command plan reads (injectable for tests).
 * @returns A catalog adapter using that probe without changing security or concurrency guarantees.
 * @example const acp = createAcpDiscoveryAdapter({ probe: hostProbe });
 */
export function createAcpDiscoveryAdapter({ probe }: { probe: AcpModelProbe }, { commandShell }: { commandShell?: AmbientCommandShell } = {}): ModelDiscoveryDeps['acp'] {
  return { async probe({ context, args, signal }) {
    // Read per probe, never hoisted at adapter creation: the adapter is built at module load.
    const shell = commandShell ?? ambientCommandShell({});
    const invocation = planCommandInvocation({ command: context.executable, platform: shell.platform, env: context.env }, { args: [...args], fallbackComSpec: shell.fallbackComSpec });
    const required = { bin: invocation.command, args: invocation.args };
    const optional = { cwd: context.cwd, env: context.env, timeoutMs: 15_000, signal };
    const result = await scheduleProbeProcess({ work: async () => {
      if (probe.detectMetadata) return probe.detectMetadata(required, optional);
      return { models: await probe.detectModels(required, optional), currentModelId: null };
    } }, { signal });
    return { models: result.models, source: 'rpc', coverage: 'account', ...(result.currentModelId ? { defaultSelectionId: result.currentModelId } : {}) };
  } };
}
