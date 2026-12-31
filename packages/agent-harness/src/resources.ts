import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import {
  CONFIG_DIR_NAME, createCodemodeExtension, createMcpExtension, createToolSearchExtension, DefaultResourceLoader,
  ProjectTrustStore, SettingsManager, type ExtensionAPI, type McpExtensionOptions,
} from '@earendil-works/pi-coding-agent';
import type { AgentHarnessOptions } from './contracts.js';
import { fromGatedServer, gatedServers } from './host-gated.js';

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

/** The servers a `mcp.json` defines. Undefined when the file cannot be read as one. */
function definedServers(path: string): string[] | undefined {
  try {
    return Object.keys((JSON.parse(read(path) ?? '{}') as { mcpServers?: object }).mcpServers ?? {});
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

/** How Pi begins the names of a server's tools. */
const piPrefix = (server: string) => `mcp__${server.replace(/-/gu, '_')}__`;

/** Why a tool call must not run, if it must not. */
export type ToolReview = (toolName: string, args: unknown, hostGated: boolean) => Promise<string | undefined>;

/**
 * Registers the host's MCP servers, and tells whether a tool call is to one the host gates itself. Pi lets a
 * server in the person's `mcp.json` replace a registered one of the same name, so such a server is not gated.
 */
function hostServers(servers: AgentHarnessOptions['mcpServers'], configFiles: string[]) {
  const defined = configFiles.map(definedServers);
  const own = defined.every(names => names !== undefined) ? defined.flat() as string[] : undefined;
  const replaced = new Set(own?.map(piPrefix));
  const gated = new Set([...gatedServers(servers)].filter(name => own && !replaced.has(piPrefix(name))));
  let api: ExtensionAPI | undefined;
  return {
    register(pi: ExtensionAPI) {
      for (const [name, server] of Object.entries(servers ?? {})) {
        const config = { ...server };
        delete config.hostGated;
        pi.registerMcpServer(name, { exposure: 'direct', ...config });
      }
      api = pi;
    },
    /** Nothing is gated unless every server was registered. */
    gates(tool: string) {
      const registered = api?.getMcpServers().map(server => server.name) ?? [];
      return fromGatedServer(tool, new Set([...registered, ...own ?? []]), api ? gated : new Set(), piPrefix);
    },
  };
}

export async function loadResources(
  { options, cwd, agentDir, scratch, review }: { options: AgentHarnessOptions; cwd: string; agentDir: string; scratch: string; review: ToolReview },
  { systemPrompt }: { systemPrompt?: string | undefined } = {},
) {
  const enabled = options.loadUserConfig !== false;
  const host = hostServers(options.mcpServers,
    enabled ? [join(agentDir, 'mcp.json'), join(cwd, CONFIG_DIR_NAME, 'mcp.json')] : []);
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
          const reason = await review(event.toolName, event.input, host.gates(event.toolName));
          return reason ? { block: true, reason } : undefined;
        });
      },
      pi => {
        host.register(pi);
        return mcp(pi);
      },
    ],
  });
  await resources.reload();
  settings.applyOverrides({ defaultTools: ['read', 'bash', 'edit', 'write'], transport: 'sse', cacheWarming: 'off' });
  return { resources, settings };
}
