import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import type { AgentConfigHome, AgentConfigHomePolicy, RuntimeAgentDef, RuntimeEnv } from '@jini-ai/core/contracts/agents';

function managedConfigExists(programData: string | undefined): boolean {
  const base = process.platform === 'darwin' ? '/Library/Application Support/opencode'
    : process.platform === 'win32' ? join(programData || 'C:\\ProgramData', 'opencode') : '/etc/opencode';
  // Managed config takes precedence over inline config, so it cannot be safely combined with this mode.
  if (['opencode.json', 'opencode.jsonc'].some(file => existsSync(join(base, file)))) return true;
  if (process.platform !== 'darwin') return false;
  const preferences = '/Library/Managed Preferences';
  return [preferences, join(preferences, userInfo().username)].some(path => existsSync(join(path, 'ai.opencode.managed.plist')));
}

/** Determine whether a restricted policy can be safely applied before starting launch work. */
export function planConfigHome({ def, policy }: { def: RuntimeAgentDef; policy: AgentConfigHomePolicy }): boolean | string {
  const restricted = policy.permissionMode === 'restricted';
  const supported = def.id === 'opencode';
  // An OpenCode allow-list cannot be enforced if ambient settings or plugins can add rules afterward.
  // An explicit host provider map opts in. Existing runs retain access to their configured login and sessions.
  if (policy.openCodeIsolatedProviders === undefined) {
    return supported && restricted && policy.allowedTools !== undefined
      ? 'An OpenCode native tool allow-list needs an isolated provider configuration.' : false;
  }
  // The data store is private too, so a resume token from another home cannot be honored.
  return supported && restricted && !policy.resumeSessionId
    ? true : 'An isolated OpenCode configuration requires a new restricted OpenCode session.';
}

export async function stageConfigHome({ policy, hostEnv }: { policy: AgentConfigHomePolicy; hostEnv: RuntimeEnv }): Promise<AgentConfigHome> {
  const providers = policy.openCodeIsolatedProviders;
  // This can only stage a plan with explicitly admitted providers and no managed configuration.
  if (providers === undefined || managedConfigExists(hostEnv.ProgramData)) throw new Error('Cannot use a private config home');
  const home = await mkdtemp(join(tmpdir(), 'jini-opencode-'));
  await stageModelCache(home, hostEnv);
  return { home, providers, policy };
}

// The launch probe and the run both use this private cache. Leave provider validation to OpenCode.
async function stageModelCache(home: string, hostEnv: RuntimeEnv): Promise<void> {
  const cache = hostEnv.XDG_CACHE_HOME || join(hostEnv.HOME || homedir(), '.cache');
  const source = join(cache, 'opencode', 'models.json');
  const target = join(home, 'cache', 'opencode');
  try {
    if (!(await lstat(source)).isFile()) return;
    await mkdir(target, { recursive: true, mode: 0o700 });
    await copyFile(source, join(target, 'models.json'));
  } catch {
    // A missing or unreadable cache still permits OpenCode's built-in catalog and refresh.
  }
}
