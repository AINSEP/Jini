import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { errorCodeOf } from '@jini-ai/core/primitives';
import { createLaunchTempDirectory, sweepLaunchTempDirectories } from '@jini-ai/platform/process';
import { realpathSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { ExecutorScope, MutableRunInput } from './launch.js';

/** The warning sink is shared by executors in this process, while workspace state belongs to each executor. */
function createPartialIsolationReporter() {
  const warned = new Set<string>();
  return (scope: ExecutorScope, def: RuntimeAgentDef, reason: string): void => {
    const message = `CLI_ISOLATION_PARTIAL:${def.id}:${reason}`;
    // A warm reconnect or a second executor must not repeat a reported limitation.
    if (warned.has(message)) return;
    warned.add(message);
    scope.logger.warn({ message });
  };
}

const warnPartial = createPartialIsolationReporter();

function startSweep(report: (error: unknown) => void) {
  const unixTemp = process.platform === 'darwin' ? '/private/var/tmp' : '/var/tmp';
  const parents = new Set([tmpdir(), process.platform === 'win32'
    ? join(homedir(), 'AppData', 'Local', 'Temp')
    : unixTemp]);
  const pending = new Map<string, Promise<void>>();
  // The sweeper refuses a parent reached through a link, and the macOS temp folder is one (/var), so
  // hand it the real path. A parent that does not resolve has nothing to clean.
  const sweep = (parent: string) => realpath(parent)
    .then(real => sweepLaunchTempDirectories({ parent: real, report }), () => undefined)
    .catch(report);
  for (const parent of parents) pending.set(parent, sweep(parent));
  return (parent: string) => pending.get(parent) ?? sweep(parent);
}

export function createCliIsolationRoot(logger?: ExecutorScope['logger']): (parent?: string) => Promise<string> {
  const swept = startSweep(error => {
    const description = errorCodeOf({ error }) === 'ENODEV' ? 'volume unavailable' : describeErrorForLog({ err: error });
    logger?.warn({ message: 'Launch temporary directory cleanup failed: ' + description });
  });
  const roots = new Map<string, Promise<string>>();
  return (parent = tmpdir()) => {
    const existing = roots.get(parent);
    // Concurrent starts must agree on the app's workspace and memory paths.
    if (existing) return existing;
    const root = swept(parent).then(() => createLaunchTempDirectory({ prefix: join(parent, 'jini-cli-app-') })).catch(error => {
      // A transient filesystem failure should not poison subsequent runs.
      roots.delete(parent);
      throw error;
    });
    roots.set(parent, root);
    return root;
  };
}

function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    // Spawn still owns validation for missing or inaccessible host workspaces.
    return resolve(path);
  }
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export async function prepareCliWorkspace(scope: ExecutorScope, input: MutableRunInput): Promise<void> {
  const cwd = canonical(input.cwd);
  const homes = [scope.hostEnv.HOME, input.env?.HOME, input.env?.USERPROFILE, homedir()];
  // Also check the child's explicit HOME override and symlink aliases.
  if (!homes.some(home => home && samePath(canonical(home), cwd))) return;
  // A folder-limited run still has to launch inside its validated root.
  const workspace = join(await scope.cliIsolationRoot(input.filesystemRoot), 'workspace');
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  input.cwd = workspace;
  // Folder-limited launches require the root and cwd to match. Narrow the grant with the fallback.
  if (input.filesystemRoot !== undefined) input.filesystemRoot = workspace;
}

export function applyCliIsolationPolicy(scope: ExecutorScope, input: MutableRunInput, def: RuntimeAgentDef): void {
  if (input.cliIsolation !== 'app') return;
  const strategy = scope.agentRuntime.strategies.for({ def });
  // Apply the default after the explicit native policy check. It must not introduce a new consent gate.
  if (strategy.mcpHome || strategy.cliIsolation?.strictMcp) {
    input.nativeCapabilities = { ...input.nativeCapabilities, userMcp: false };
  }
  if (strategy.mcpHome) input.nativeCapabilities = { ...input.nativeCapabilities, userSettings: false };
  if (strategy.cliIsolation?.settingsSources) {
    input.settingSources = input.settingSources?.filter(source => source === 'project' || source === 'local') ?? ['project', 'local'];
    input.chromeIntegration = false;
  }
}

function inheritCliConfig(scope: ExecutorScope, def: RuntimeAgentDef, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { configDir, mcpHome, cliIsolation } = scope.agentRuntime.strategies.for({ def });
  const key = configDir?.envKey ?? mcpHome?.envVar ?? cliIsolation?.personalEnvKey;
  // The CLI lookup still needs the owner's relocated profile when its path was filtered from the child env.
  if (!key || env[key] !== undefined || scope.hostEnv[key] === undefined) return env;
  return { ...env, [key]: scope.hostEnv[key] };
}

export async function applyCliIsolationEnv(scope: ExecutorScope, input: MutableRunInput, def: RuntimeAgentDef, env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  if (input.cliIsolation !== 'app') return inheritCliConfig(scope, def, env);
  const strategy = scope.agentRuntime.strategies.for({ def }).cliIsolation;
  const partial = strategy ? strategy.partial : 'runtime binding does not report CLI isolation';
  if (partial) warnPartial(scope, def, partial);
  // A runtime isolated by its own flags stays on the operator's config directory, which holds its
  // login and its saved sessions.
  const base = strategy?.settingsSources ? inheritCliConfig(scope, def, env) : env;
  if (!strategy?.env) return base;
  return strategy.env({ root: await scope.cliIsolationRoot(), env: base, hostEnv: scope.hostEnv });
}

export function reportCliIsolationCapabilities(scope: ExecutorScope, input: MutableRunInput, def: RuntimeAgentDef): void {
  if (input.cliIsolation !== 'app') return;
  if (!scope.agentRuntime.strategies.for({ def }).cliIsolation?.settingsSources) return;
  if (!scope.agentRuntime.defs.capabilities({ defId: def.id })?.settingSources) {
    warnPartial(scope, def, 'setting-sources flag unavailable; user settings and memory can load. Update the CLI to keep them out');
  }
}
