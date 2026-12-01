import { homedir } from 'node:os';
import type { AgentRuntimeState } from './runtime-state.js';

export interface ResolvedExecutableOptions { env: NodeJS.ProcessEnv; state: AgentRuntimeState }
export interface ExecutableResolutionHelpers {
  executableFilePath(raw: string | undefined, options: ResolvedExecutableOptions): string | null;
  isRunnableFile(path: string, options: ResolvedExecutableOptions): boolean;
  searchPath(input: { bin: string }, options: ResolvedExecutableOptions): string | null;
  platformExecutableName(input: { name: string }): string;
  resourceRootOf(options: ResolvedExecutableOptions): string | undefined;
  resolveDetectionHome(options: ResolvedExecutableOptions): { home: string; hasOverride: boolean };
}

// Resolve the home directory detection should search, honoring the
// configured agent-home override env var. `hasOverride` lets callers scope
// strictly to the override home (skipping real-machine system locations) so
// sandboxed detection runs and tests stay deterministic instead of
// reaching the host.
export function resolveDetectionHome({ env, state }: ResolvedExecutableOptions): { home: string; hasOverride: boolean } {
  const homeOverride = env[state.executable.envNames.agentHomeEnvVar];
  return { home: homeOverride || env.HOME || env.USERPROFILE || homedir(), hasOverride: Boolean(homeOverride) };
}
