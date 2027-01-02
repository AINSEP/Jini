import { channel } from 'node:diagnostics_channel';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { createLaunchTempDirectory } from '@jini-ai/platform/process';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, rm } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { stagePersonalConfig } from './personal-config.js';
import type { AgentConfigHome, AgentConfigHomePolicy, RuntimeAgentDef, RuntimeEnv } from '@jini-ai/core/contracts/agents';

export function managedConfigExists(programData: string | undefined): boolean {
  const base = process.platform === 'darwin' ? '/Library/Application Support/opencode'
    : process.platform === 'win32' ? join(programData || 'C:\\ProgramData', 'opencode') : '/etc/opencode';
  // Managed config takes precedence over inline config, so it cannot be safely combined with this mode.
  if (['opencode.json', 'opencode.jsonc'].some(file => existsSync(join(base, file)))) return true;
  if (process.platform !== 'darwin') return false;
  const preferences = '/Library/Managed Preferences';
  return [preferences, join(preferences, userInfo().username)].some(path => existsSync(join(path, 'ai.opencode.managed.plist')));
}

/** A tool name or a `*` pattern. A selector with arguments, such as `Read(/secret)`, is not one. */
const TOOL_NAME = /^[\w*?-]+$/u;

/** A new private home takes a new session in either permission mode; `bypass` allows what is not
 * denied, so it refuses a `disallowedTools` entry that OpenCode can not deny by name. */
function planIsolatedHome(policy: AgentConfigHomePolicy, supported: boolean): true | string {
  const { permissionMode, resumeSessionId, disallowedTools } = policy;
  const bypass = permissionMode === 'bypass';
  // The data store is private too, so a resume token from another home cannot be honored.
  if (!supported || !(bypass || permissionMode === 'restricted') || resumeSessionId) {
    return 'An isolated OpenCode configuration requires a new OpenCode session with a restricted or bypass permission mode.';
  }
  const selector = bypass ? disallowedTools?.find(name => !TOOL_NAME.test(name)) : undefined;
  return selector === undefined ? true
    : `An isolated OpenCode configuration with full access can not deny "${selector}". Name whole tools in disallowedTools, or use the restricted permission mode.`;
}

/** Determine whether a restricted policy can be safely applied before starting launch work.
 * A `bypass` policy is determined here too. */
export function planConfigHome({ def, policy }: { def: RuntimeAgentDef; policy: AgentConfigHomePolicy }): boolean | string {
  const supported = def.id === 'opencode';
  // An OpenCode allow-list cannot be enforced if ambient settings or plugins can add rules afterward.
  // An explicit host provider map opts in. Existing runs retain access to their configured login and sessions.
  if (policy.openCodeIsolatedProviders === undefined) {
    return supported && policy.permissionMode === 'restricted' && policy.allowedTools !== undefined
      ? 'An OpenCode native tool allow-list needs an isolated provider configuration.' : false;
  }
  return planIsolatedHome(policy, supported);
}

export async function stageConfigHome({ policy, hostEnv }: { policy: AgentConfigHomePolicy; hostEnv: RuntimeEnv }): Promise<AgentConfigHome> {
  const providers = policy.openCodeIsolatedProviders;
  // This can only stage a plan with explicitly admitted providers and no managed configuration.
  if (providers === undefined || managedConfigExists(hostEnv.ProgramData)) throw new Error('Cannot use a private config home');
  const home = await createLaunchTempDirectory({ prefix: join(tmpdir(), 'jini-opencode-') });
  try {
    await stageModelCache(home, hostEnv);
    await stagePersonalConfig({ home, hostEnv, policy, providers });
    return { home, providers, policy };
  } catch (error) {
    // The caller cleans up only a home it was given, and this one can hold the person's own keys.
    await rm(home, { recursive: true, force: true });
    throw error;
  }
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
  } catch (error) {
    // A missing or unreadable cache still permits OpenCode's built-in catalog and refresh.
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      channel('jini.opencode.cache').publish({ reason: describeErrorForLog({ err: error }) });
    }
  }
}
