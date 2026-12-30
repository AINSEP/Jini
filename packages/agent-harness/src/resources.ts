import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import {
  createCodemodeExtension, createMcpExtension, createToolSearchExtension, DefaultResourceLoader,
  ProjectTrustStore, SettingsManager, type McpExtensionOptions,
} from '@earendil-works/pi-coding-agent';
import type { AgentHarnessOptions } from './contracts.js';

function read(path: string) {
  try { return readFileSync(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

type Credentials = NonNullable<McpExtensionOptions['credentials']>;
type OAuthState = Awaited<ReturnType<ReturnType<Credentials['forServer']>['load']>>;

function mcpCredentials(path: string): Credentials {
  const states = new Map<string, OAuthState>(Object.entries(JSON.parse(read(path) ?? '{}')));
  const refreshes = new Map<string, Promise<unknown>>();
  const keyFor = (name: string, url: string) => name.replaceAll('-', '_') + '|' + new URL(url).href;
  // Pi's extension consumes the public store methods. Back them with a snapshot so an OAuth
  // refresh can reuse the user's existing session without rewriting their configuration.
  const credentials: Pick<Credentials, 'forServer' | 'tokens' | 'remove'> = {
    forServer(name, url) {
      const key = keyFor(name, url);
      return {
        load: async () => states.get(key) ?? states.get(new URL(url).href),
        save: async state => { states.set(key, state); },
        async withRefreshLock(work) {
          const current = afterSettled({ promise: refreshes.get(key) ?? Promise.resolve() }).then(work);
          refreshes.set(key, current);
          try { return await current; }
          finally { if (refreshes.get(key) === current) refreshes.delete(key); }
        },
      };
    },
    tokens: (name, url) => states.get(keyFor(name, url))?.tokens,
    remove: (name, url) => states.delete(keyFor(name, url)),
  };
  return credentials as Credentials;
}

function createSettings(cwd: string, agentDir: string, enabled: boolean) {
  const fromDisk = (root: string) => enabled ? read(join(root, 'settings.json')) : undefined;
  const settings = { global: fromDisk(agentDir), project: fromDisk(join(cwd, '.pi')) };
  const manager = SettingsManager.fromStorage({
    withLock(scope, update) { settings[scope] = update(settings[scope]) ?? settings[scope]; },
  });
  const choice = manager.getDefaultProjectTrust();
  manager.setProjectTrusted(enabled && (new ProjectTrustStore(agentDir).get(cwd) ?? choice === 'always'));
  return manager;
}

/** Why a tool call must not run, if it must not. */
export type ToolReview = (toolName: string, args: unknown) => Promise<string | undefined>;

export async function loadResources(
  { options, cwd, agentDir, scratch, review }: { options: AgentHarnessOptions; cwd: string; agentDir: string; scratch: string; review: ToolReview },
  { systemPrompt }: { systemPrompt?: string | undefined } = {},
) {
  const enabled = options.loadUserConfig !== false;
  const settings = createSettings(cwd, agentDir, enabled);
  const mcp = createMcpExtension({
    ...(enabled ? {} : { loadConfig: () => ({ servers: [], errors: [] }) }),
    credentials: mcpCredentials(join(enabled ? agentDir : scratch, 'mcp-auth.json')),
    logPath: join(scratch, 'mcp.log'),
    updateConfig() { /* Settings can be changed in a standalone Pi session. */ },
  });
  const resources = new DefaultResourceLoader({
    cwd, agentDir: enabled ? agentDir : scratch, settingsManager: settings, noExtensions: !enabled,
    packageCommandOutput: 'capture',
    // Appended after whatever the user's own files add, so neither replaces the other.
    ...(systemPrompt ? { appendSystemPromptOverride: (base: string[]) => [...base, systemPrompt] } : {}),
    extensionFactories: [
      createCodemodeExtension({ mode: 'on' }),
      createToolSearchExtension(),
      // Pi runs nested calls from scripts and MCP through this hook too.
      pi => {
        pi.on('tool_call', async event => {
          const reason = await review(event.toolName, event.input);
          return reason ? { block: true, reason } : undefined;
        });
      },
      pi => {
        for (const [name, config] of Object.entries(options.mcpServers ?? {})) {
          pi.registerMcpServer(name, { exposure: 'direct', ...config });
        }
        return mcp(pi);
      },
    ],
  });
  await resources.reload();
  settings.applyOverrides({ defaultTools: ['read', 'bash', 'edit', 'write'], transport: 'sse', cacheWarming: 'off' });
  return { resources, settings };
}
