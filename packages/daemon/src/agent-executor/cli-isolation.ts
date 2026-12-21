import { mkdtemp, mkdir, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { ExecutorScope, MutableRunInput } from './launch.js';

const warned = new Set<string>();

function warnPartial(scope: ExecutorScope, def: RuntimeAgentDef, reason: string): void {
  const message = `CLI_ISOLATION_PARTIAL:${def.id}:${reason}`;
  // Emit just once per process even when several executors use this binary.
  if (warned.has(message)) return;
  warned.add(message);
  scope.logger.warn({ message });
}

export function createCliIsolationRoot(): () => Promise<string> {
  let root: Promise<string> | undefined;
  return () => root ??= mkdtemp(join(tmpdir(), 'jini-cli-app-')).catch(error => {
    // A transient filesystem failure should not poison subsequent runs.
    root = undefined;
    throw error;
  });
}

async function canonical(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export async function prepareCliWorkspace(scope: ExecutorScope, input: MutableRunInput): Promise<void> {
  if (scope.options.cliIsolation === 'inherit-user') return;
  const cwd = await canonical(input.cwd);
  const home = await canonical(scope.hostEnv.HOME || homedir());
  const osHome = await canonical(homedir());
  // Preserve a host-supplied project. Replace home and its ancestor directories, including aliases.
  if (![home, osHome].some(path => samePath(path, cwd) || path.startsWith(cwd.endsWith(sep) ? cwd : cwd + sep))) return;
  const workspace = join(await scope.cliIsolationRoot(), 'workspace');
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  input.cwd = workspace;
}

export function applyCliIsolationPolicy(scope: ExecutorScope, input: MutableRunInput, def: RuntimeAgentDef): void {
  if (scope.options.cliIsolation === 'inherit-user') return;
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

export async function applyCliIsolationEnv(scope: ExecutorScope, def: RuntimeAgentDef, env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  if (scope.options.cliIsolation === 'inherit-user') return env;
  const strategy = scope.agentRuntime.strategies.for({ def }).cliIsolation;
  const partial = strategy ? strategy.partial : 'runtime binding does not report CLI isolation';
  if (partial) warnPartial(scope, def, partial);
  if (!strategy?.env) return env;
  return strategy.env({ root: await scope.cliIsolationRoot(), env, hostEnv: scope.hostEnv });
}

export function reportCliIsolationCapabilities(scope: ExecutorScope, def: RuntimeAgentDef): void {
  if (scope.options.cliIsolation === 'inherit-user') return;
  if (!scope.agentRuntime.strategies.for({ def }).cliIsolation?.settingsSources) return;
  if (!scope.agentRuntime.defs.capabilities({ defId: def.id })?.settingSources) {
    warnPartial(scope, def, 'setting-sources flag unavailable; using the app config directory');
  }
}
