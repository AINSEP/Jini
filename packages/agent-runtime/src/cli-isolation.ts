import { mkdir, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveSourceClaudeConfigDir } from './defs/claude/config-dir.js';

type IsolationEnvInput = { root: string; env: NodeJS.ProcessEnv; hostEnv: NodeJS.ProcessEnv };

async function linkLogin(source: string, target: string): Promise<void> {
  try {
    await symlink(resolve(source), target, 'file');
  } catch (error) {
    // Concurrent turns can prepare the same login link, including when the source is absent.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

async function claudeEnv({ root, env, hostEnv }: IsolationEnvInput): Promise<NodeJS.ProcessEnv> {
  const config = join(root, 'claude');
  await mkdir(config, { recursive: true, mode: 0o700 });
  const source = resolveSourceClaudeConfigDir({ hostEnv });
  await linkLogin(join(source, '.credentials.json'), join(config, '.credentials.json'));
  return { ...env, CLAUDE_CONFIG_DIR: config };
}

async function geminiEnv({ root, env, hostEnv }: IsolationEnvInput): Promise<NodeJS.ProcessEnv> {
  const home = join(root, 'gemini');
  const config = join(home, '.gemini');
  await mkdir(config, { recursive: true, mode: 0o700 });
  const source = join(hostEnv.GEMINI_CLI_HOME || homedir(), '.gemini');
  await linkLogin(join(source, 'oauth_creds.json'), join(config, 'oauth_creds.json'));
  return { ...env, GEMINI_CLI_HOME: home, GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(config, 'system-settings.json') };
}

async function openCodeEnv({ root, env, hostEnv }: IsolationEnvInput): Promise<NodeJS.ProcessEnv> {
  const data = join(root, 'opencode', 'data');
  const login = join(data, 'opencode');
  await mkdir(login, { recursive: true, mode: 0o700 });
  const source = join(hostEnv.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'opencode', 'auth.json');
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

const CLAUDE = { env: claudeEnv, settingsSources: true };
const OPENCODE = { env: openCodeEnv, partial: 'managed configuration can supply MCP servers' };
const ISOLATION = new Map<string, {
  env?: (input: IsolationEnvInput) => Promise<NodeJS.ProcessEnv>;
  settingsSources?: boolean;
  partial?: string;
}>([
  ['claude', CLAUDE],
  ['codebuddy', { partial: 'user settings and memory' }],
  ['codex', {}],
  ['gemini', { env: geminiEnv, partial: 'workspace settings and extensions can supply MCP servers' }],
  ['opencode', OPENCODE],
  ['opencode-acp', OPENCODE],
]);

export function cliIsolationFor(id: string) {
  return ISOLATION.get(id) ?? { partial: 'user MCP, settings and memory' };
}
