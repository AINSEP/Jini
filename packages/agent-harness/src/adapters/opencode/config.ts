import { reportCatalogFailure } from '../../catalog-diagnostics.js';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'jsonc-parser';
import type { AgentHarnessOptions, AgentHarnessMcpServer } from '../../contracts.js';
import { fetchModelCatalog } from '../../catalog.js';
import { scrubValue } from '../../stream-redaction.js';
import { approvalRulesSource } from './approval-rules.js';

export const opencodeProviderId = 'jini-agent-harness';

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function merge(previous: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const result = { ...previous };
  for (const [name, value] of Object.entries(next)) {
    const before = result[name];
    result[name] = isObject(before) && isObject(value) ? merge(before, value) : value;
  }
  return result;
}

/** OpenCode reads one word for all tools as a rule for `*` before it joins files, so no file drops it. */
function withRuleRecords(config: Record<string, unknown>): Record<string, unknown> {
  const result = { ...config };
  if (typeof config.permission === 'string') result.permission = { '*': config.permission };
  for (const group of ['agent', 'mode']) {
    const agents = config[group];
    if (!isObject(agents)) continue;
    result[group] = Object.fromEntries(Object.entries(agents).map(([name, agent]) => [name, isObject(agent) ? withRuleRecords(agent) : agent]));
  }
  return result;
}

async function optionalFile(path: string) {
  try { return await readFile(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

async function localPlugins(directory: string) {
  try {
    return (await readdir(directory)).filter(name => /\.[jt]s$/u.test(name))
      .map(name => pathToFileURL(join(directory, name)).href);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
}

function pluginSpec(value: unknown, root: string): unknown {
  if (Array.isArray(value)) return [pluginSpec(value[0], root), ...value.slice(1)];
  if (typeof value !== 'string' || (!value.startsWith('.') && !isAbsolute(value))) return value;
  return pathToFileURL(resolve(root, value)).href;
}

async function configLayer(root: string, files: string[]) {
  let merged: Record<string, unknown> = {};
  const plugin: unknown[] = [];
  for (const path of files) {
    const text = await optionalFile(path);
    const config: unknown = text && parse(text);
    if (!isObject(config)) continue;
    if (Array.isArray(config.plugin)) plugin.push(...config.plugin.map(value => pluginSpec(value, dirname(path))));
    merged = merge(merged, withRuleRecords(config));
  }
  return { ...merged, plugin: [...plugin, ...await localPlugins(join(root, 'plugin')), ...await localPlugins(join(root, 'plugins'))] };
}

const standardFiles = (root: string) => [join(root, 'opencode.json'), join(root, 'opencode.jsonc')];

async function userConfig(cwd: string, env: NodeJS.ProcessEnv) {
  const directory = join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'opencode');
  const home = join(homedir(), '.opencode');
  const local = join(cwd, '.opencode');
  const explicit = env.OPENCODE_CONFIG;
  const layers = await Promise.all([
    configLayer(directory, [join(directory, 'config.json'), ...standardFiles(directory)]),
    configLayer(home, standardFiles(home)),
    configLayer(local, [...standardFiles(cwd), ...standardFiles(local)]),
    ...(explicit ? [configLayer(dirname(explicit), [explicit])] : []),
  ]);
  const inline: unknown = env.OPENCODE_CONFIG_CONTENT && parse(env.OPENCODE_CONFIG_CONTENT);
  const merged = layers.reduce<Record<string, unknown>>((config, layer) => merge(config, layer), {});
  const plugin = layers.flatMap(layer => layer.plugin);
  if (isObject(inline) && Array.isArray(inline.plugin)) plugin.push(...inline.plugin.map(value => pluginSpec(value, cwd)));
  return { ...merge(merged, isObject(inline) ? withRuleRecords(inline) : {}), plugin };
}

function mcpEntry(server: AgentHarnessMcpServer) {
  const enabled = server.enabled !== false;
  if ('command' in server) {
    return {
      enabled, type: 'local', command: [server.command, ...(server.args ?? [])],
      ...(server.cwd ? { cwd: server.cwd } : {}),
      ...(server.env ? { environment: server.env } : {}),
    };
  }
  return { enabled, type: 'remote', url: server.url, ...(server.headers ? { headers: server.headers } : {}) };
}

export interface OpenCodeEndpoint {
  npm: string;
  baseUrl: string;
  placeholder: string;
  hostToolsUrl?: string;
  /** Asked before every tool call, so MCP, host, plugin and subagent calls are all seen. */
  reviewUrl: string;
}

/** OpenCode replaces an image with an error note unless the model is declared to read it. */
function imageModel({ imageInput }: AgentHarnessOptions) {
  return imageInput ? { attachment: true, modalities: { input: ['text', 'image'], output: ['text'] } } : {};
}

/** Each provider package names the effort setting its own way. */
const effortOptions = {
  openai: (effort: string) => ({ reasoningEffort: effort }),
  'openai-compatible': (effort: string) => ({ reasoningEffort: effort }),
  openrouter: (effort: string) => ({ reasoning: { effort } }),
  anthropic: (effort: string) => ({ thinking: { type: 'adaptive' }, effort }),
  google: (effort: string) => ({ thinkingConfig: { thinkingLevel: effort, includeThoughts: true } }),
};

async function supportsAdaptiveThinking(model: string): Promise<boolean> {
  // The picker also offers synthetic levels for budgets. Only native effort enables adaptive thinking.
  const catalog = await fetchModelCatalog().catch(error => {
    reportCatalogFailure('effort', error);
    return undefined;
  });
  const entry = catalog?.anthropic?.models?.[model];
  if (!entry) return true;
  return entry.reasoning_options?.some(option => option.type === 'effort' && Boolean(option.values?.length)) ?? false;
}

async function reasoningModel({ provider, model, reasoningEffort }: AgentHarnessOptions) {
  if (reasoningEffort && provider === 'anthropic' && !await supportsAdaptiveThinking(model)) return {};
  return reasoningEffort ? { reasoning: true, options: effortOptions[provider](reasoningEffort) } : {};
}

export async function prepareOpenCodeConfig(options: AgentHarnessOptions, endpoint: OpenCodeEndpoint, home: string, cwd: string, env: NodeJS.ProcessEnv) {
  const fromUser = options.loadUserConfig === false ? {} : await userConfig(cwd, env);
  const model = options.model;
  const actual = `${opencodeProviderId}/${model}`;
  const plug = join(home, 'agent-harness-config.mjs');
  // OpenCode loads project config after global config. Reapply the host model to loaded agents,
  // including subagents, after the configuration layers have been processed.
  await writeFile(plug, `${approvalRulesSource}
export default async () => {
  process.stdin.resume();
  process.stdin.once('end', () => process.exit(0));
  return {
  'chat.headers': async ({ sessionID }, { headers }) => {
    headers['x-jini-session'] = sessionID;
  },
  'tool.execute.before': async ({ tool, sessionID }, { args }) => {
    // A person may take long to answer, so the request has no time limit of its own.
    const response = await fetch(${JSON.stringify(endpoint.reviewUrl)}, { method: 'POST', body: JSON.stringify({ tool, args, sessionID }), timeout: false });
    if (!response.ok) throw new Error('This tool call could not be checked for approval.');
    const { refusal } = await response.json();
    if (refusal) throw new Error(refusal);
  },
  config: async config => {
    for (const agent of Object.values(config.agent ?? {})) agent.model = ${JSON.stringify(actual)};
    config.model = config.small_model = ${JSON.stringify(actual)};
    askInEverySession(config);
  } }; };\n`);
  const plugin = 'plugin' in fromUser && Array.isArray(fromUser.plugin) ? fromUser.plugin : [];
  const userMcp = 'mcp' in fromUser && isObject(fromUser.mcp) ? fromUser.mcp : {};
  const mcp = { ...userMcp, ...Object.fromEntries(Object.entries(options.mcpServers ?? {}).map(
    ([name, server]) => [name, mcpEntry(server)],
  )) };
  if (endpoint.hostToolsUrl) mcp.jini_host = { type: 'remote', url: endpoint.hostToolsUrl, enabled: true };
  const config = {
    ...fromUser,
    model: actual, small_model: actual, share: 'disabled', autoupdate: false,
    enabled_providers: [opencodeProviderId], disabled_providers: [],
    provider: {
      [opencodeProviderId]: {
        npm: endpoint.npm, name: options.provider,
        options: { baseURL: endpoint.baseUrl, apiKey: endpoint.placeholder },
        models: { [model]: { name: model, tool_call: true, ...imageModel(options), ...await reasoningModel(options) } },
      },
    },
    plugin: [...plugin, pathToFileURL(plug).href],
    mcp,
  };
  // The process only receives a placeholder, including when the caller's user config already
  // contains a copy of the injected key for the same provider.
  return scrubValue(config, options.apiKey);
}
