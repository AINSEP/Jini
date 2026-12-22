import { mkdir, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

type IsolationEnvInput = { root: string; env: NodeJS.ProcessEnv; hostEnv: NodeJS.ProcessEnv };

async function linkLogin(source: string, target: string): Promise<void> {
  try {
    await symlink(resolve(source), target, 'file');
  } catch (error) {
    // Concurrent turns can prepare the same login link, including when the source is absent.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

async function geminiEnv({ root, env, hostEnv }: IsolationEnvInput): Promise<NodeJS.ProcessEnv> {
  const home = join(root, 'gemini');
  const config = join(home, '.gemini');
  await mkdir(config, { recursive: true, mode: 0o700 });
  const source = join(hostEnv.GEMINI_CLI_HOME || hostEnv.HOME || homedir(), '.gemini');
  await linkLogin(join(source, 'oauth_creds.json'), join(config, 'oauth_creds.json'));
  return { ...env, GEMINI_CLI_HOME: home, GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(config, 'system-settings.json') };
}

async function openCodeEnv({ root, env, hostEnv }: IsolationEnvInput): Promise<NodeJS.ProcessEnv> {
  const data = join(root, 'opencode', 'data');
  const login = join(data, 'opencode');
  await mkdir(login, { recursive: true, mode: 0o700 });
  const source = join(hostEnv.XDG_DATA_HOME || join(hostEnv.HOME || homedir(), '.local', 'share'), 'opencode', 'auth.json');
  await linkLogin(source, join(login, 'auth.json'));
  return {
    ...env,
    XDG_CONFIG_HOME: join(root, 'opencode', 'config'),
    XDG_DATA_HOME: data,
    XDG_CACHE_HOME: join(root, 'opencode', 'cache'),
    XDG_STATE_HOME: join(root, 'opencode', 'state'),
    OPENCODE_CONFIG: undefined,
    OPENCODE_CONFIG_DIR: undefined,
    OPENCODE_CONFIG_CONTENT: undefined,
    OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
  };
}

async function piEnv({ root, env, hostEnv }: IsolationEnvInput): Promise<NodeJS.ProcessEnv> {
  const config = join(root, 'pi');
  await mkdir(config, { recursive: true, mode: 0o700 });
  const source = hostEnv.PI_CODING_AGENT_DIR || join(hostEnv.HOME || homedir(), '.pi', 'agent');
  await linkLogin(join(source, 'auth.json'), join(config, 'auth.json'));
  return { ...env, PI_CODING_AGENT_DIR: config };
}

async function ampEnv({ root, env }: IsolationEnvInput): Promise<NodeJS.ProcessEnv> {
  return { ...env, XDG_CONFIG_HOME: join(root, 'amp', 'config'), AMP_SETTINGS_FILE: join(root, 'amp', 'settings.json') };
}

function scopedConfigDirectory(id: string, key: string) {
  return async ({ root, env }: IsolationEnvInput): Promise<NodeJS.ProcessEnv> => {
    const config = join(root, id);
    await mkdir(config, { recursive: true, mode: 0o700 });
    return { ...env, [key]: config };
  };
}

// Claude Code keys its macOS Keychain login and its saved sessions to the config directory, so a
// private directory signs the person out and loses every resumable chat. Its own flags keep user
// MCP servers and settings out instead, so `env` must not move that directory. Personal auto memory
// lives in it and no setting source covers it, so its own switch turns it off.
async function claudeEnv({ env }: IsolationEnvInput): Promise<NodeJS.ProcessEnv> {
  return { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
}

const CLAUDE = { env: claudeEnv, settingsSources: true, strictMcp: true };
const OPENCODE = { env: openCodeEnv, partial: 'managed configuration can supply MCP servers' };
type CliIsolationStrategy = Readonly<{
  env?: (input: IsolationEnvInput) => Promise<NodeJS.ProcessEnv>;
  settingsSources?: boolean;
  strictMcp?: boolean;
  personalEnvKey?: string;
  partial?: string;
}>;

const ISOLATION: Readonly<Partial<Record<string, CliIsolationStrategy>>> = Object.freeze({
  claude: CLAUDE,
  codebuddy: { strictMcp: true, partial: 'user settings and memory' },
  codex: { partial: 'system and managed configuration remain in effect' },
  gemini: { env: geminiEnv, personalEnvKey: 'GEMINI_CLI_HOME', partial: 'workspace settings and extensions can supply MCP servers' },
  opencode: OPENCODE,
  'opencode-acp': OPENCODE,
  amp: { env: ampEnv, partial: 'workspace settings can supply MCP servers' },
  pi: { env: piEnv, personalEnvKey: 'PI_CODING_AGENT_DIR' },
  aider: { partial: 'user settings and history' },
  'cursor-agent': { partial: 'user and workspace MCP, settings and memory' },
  qoder: { env: scopedConfigDirectory('qoder', 'QODER_CONFIG_DIR'), personalEnvKey: 'QODER_CONFIG_DIR', partial: 'project MCP and settings' },
  reasonix: { env: scopedConfigDirectory('reasonix', 'REASONIX_HOME'), personalEnvKey: 'REASONIX_HOME' },
});

export function cliIsolationFor(id: string): CliIsolationStrategy {
  // Host-registered runtime IDs can collide with inherited object keys.
  return (Object.hasOwn(ISOLATION, id) ? ISOLATION[id] : undefined) ?? { partial: 'user MCP, settings and memory' };
}
