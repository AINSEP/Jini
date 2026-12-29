/**
 * @module codex/personal-tool-approval
 * What a Codex app-server thread needs to put the person's own MCP tool calls in front of the host's
 * approval port: granular approvals that allow only MCP prompts, and "prompt" mode on every
 * personal server, app (connector) and plugin server. All of it goes in the thread request, so the
 * person's config file is not touched.
 */
import {
  askPersonalToolApproval, type PersonalToolBinding, type PersonalToolCall,
} from '@jini-ai/core';
import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';

/** The first Codex release whose MCP approval request names the tool. */
const MINIMUM = [0, 167, 0] as const;

const ASKING_POLICY = {
  granular: { sandbox_approval: false, rules: false, skill_approval: false, request_permissions: false, mcp_elicitations: true },
} as const;

/** Reads the release from the app-server's `userAgent`. An unreadable one counts as too old. */
export function codexCanAsk({ userAgent }: { userAgent: unknown }): boolean {
  const release = typeof userAgent === 'string' ? /\/(\d+)\.(\d+)\.(\d+)/.exec(userAgent)?.slice(1).map(Number) : undefined;
  if (!release) return false;
  const differs = MINIMUM.findIndex((part, index) => release[index] !== part);
  return differs < 0 || release[differs]! > MINIMUM[differs]!;
}

const table = (value: unknown): Frame => (value && typeof value === 'object' ? value as Frame : {});

/** Codex reads a JSON null as an empty string, so unset fields must be left out. */
function withoutNulls(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== null).map(([key, entry]) => [key, withoutNulls(entry)]));
}

/** A per-tool setting outranks the default, so a configured mode or reviewer is overridden too. */
function promptingTools(tools: Frame) {
  const set = Object.entries(tools).filter(([, tool]) => table(tool).approval_mode != null || table(tool).approvals_reviewer != null);
  if (!set.length) return;
  return { ...table(withoutNulls(tools)), ...Object.fromEntries(set.map(([name, tool]) => [name, askingTool(table(withoutNulls(tool)))])) };
}

const askingTool = (tool: Frame): Frame => ({
  ...tool,
  ...(tool.approval_mode != null ? { approval_mode: 'prompt' } : {}),
  ...(tool.approvals_reviewer != null ? { approvals_reviewer: 'user' } : {}),
});

/** Overrides are dotted paths, so a name with a dot (or a quote) can not be one segment of them. */
const writable = (name: string) => /^[A-Za-z0-9_@-]+$/.test(name);

/** Sets "prompt" over a mode, and the person over a reviewer, wherever one of them is configured. */
function askThere(overrides: Frame, path: string, settings: unknown) {
  const { approvals_reviewer: reviewer, default_tools_approval_mode: mode } = table(settings);
  if (reviewer != null) overrides[`${path}.approvals_reviewer`] = 'user';
  if (mode != null) overrides[`${path}.default_tools_approval_mode`] = 'prompt';
}

/** False when a server name can not be written as a config path. */
function askServers(overrides: Frame, config: Frame, hostServerName: string) {
  return Object.entries(table(config.mcp_servers)).every(([name, server]) => {
    if (name === hostServerName) return true;
    if (!writable(name)) return false;
    overrides[`mcp_servers.${name}.default_tools_approval_mode`] = 'prompt';
    const tools = promptingTools(table(table(server).tools));
    if (tools) overrides[`mcp_servers.${name}.tools`] = tools;
    return true;
  });
}

/** An app's per-tool and per-account settings both outrank its default, so each one is overridden. */
function askApp(overrides: Frame, path: string, app: unknown) {
  askThere(overrides, path, app);
  const tools = promptingTools(table(table(app).tools));
  if (tools) overrides[`${path}.tools`] = tools;
  return Object.entries(table(table(app).links)).every(([link, settings]) => {
    if (!writable(link)) return false;
    askThere(overrides, `${path}.links.${link}`, settings);
    return true;
  });
}

/**
 * Apps named in the config. `_default` covers every other one. A plugin's app settings are
 * overridden where they are: a top-level entry made for such an app would turn on one that
 * `_default` turns off.
 */
function askApps(overrides: Frame, config: Frame) {
  overrides['apps._default.default_tools_approval_mode'] = 'prompt';
  askThere(overrides, 'apps._default', table(config.apps)._default);
  const top = Object.entries(table(config.apps)).filter(([id]) => id !== '_default').every(([id, app]) => {
    if (!writable(id)) return false;
    overrides[`apps.${id}.default_tools_approval_mode`] = 'prompt';
    return askApp(overrides, `apps.${id}`, app);
  });
  return top && Object.entries(table(config.plugins)).every(([plugin, settings]) =>
    Object.entries(table(table(settings).apps)).every(([id, app]) =>
      writable(plugin) && writable(id) && askApp(overrides, `plugins.${plugin}.apps.${id}`, app)));
}

export type CodexPluginServer = { plugin: string; server: string };

function askPluginServers(overrides: Frame, config: Frame, servers: readonly CodexPluginServer[]) {
  return servers.every(({ plugin, server }) => {
    if (!writable(plugin) || !writable(server)) return false;
    const path = `plugins.${plugin}.mcp_servers.${server}`;
    overrides[`${path}.default_tools_approval_mode`] = 'prompt';
    const configured = table(table(table(config.plugins)[plugin]).mcp_servers)[server];
    const tools = promptingTools(table(table(configured).tools));
    if (tools) overrides[`${path}.tools`] = tools;
    return true;
  });
}

/**
 * The `thread/start` and `thread/resume` fields that make Codex ask. `config` is the `config/read`
 * result. Undefined when a name can not be written as a config path.
 */
export function codexAskingThreadParams({ config, hostServerName, pluginServers = [], nativeDeletes = false }: {
  config: unknown; hostServerName: string; pluginServers?: readonly CodexPluginServer[]; nativeDeletes?: boolean;
}): Frame | undefined {
  const overrides: Frame = {};
  const read = table(config);
  const covered = askServers(overrides, read, hostServerName) && askApps(overrides, read)
    && askPluginServers(overrides, read, pluginServers);
  const approvalPolicy = nativeDeletes
    ? { granular: { ...ASKING_POLICY.granular, sandbox_approval: true, rules: true } } : ASKING_POLICY;
  return covered ? { approvalPolicy, approvalsReviewer: 'user', config: overrides } : undefined;
}

type Rpc = (method: string, params: Frame) => Promise<unknown>;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The MCP server names one installed plugin contributes; `config/read` does not list them. */
async function serversOf({ rpc, marketplace, plugin }: { rpc: Rpc; marketplace: Frame; plugin: Frame }) {
  const where = marketplace.path
    ? { marketplacePath: marketplace.path, pluginName: plugin.name }
    : { remoteMarketplaceName: marketplace.name, pluginName: plugin.remotePluginId ?? plugin.name };
  const read = table(await rpc('plugin/read', where));
  return list(table(read.plugin).mcpServers).map(server => ({ plugin: String(plugin.id), server: String(server) }));
}

/** `complete` is false when a marketplace or a plugin could not be read. */
export async function listCodexPluginServers({ rpc, cwd }: { rpc: Rpc; cwd: string | undefined }) {
  try {
    const installed = table(await rpc('plugin/installed', cwd ? { cwds: [cwd] } : {}));
    const reads = list(installed.marketplaces).map(table).flatMap(marketplace => list(marketplace.plugins).map(table)
      .filter(plugin => plugin.installed && plugin.enabled)
      .map(plugin => serversOf({ rpc, marketplace, plugin })));
    const settled = await Promise.allSettled(reads);
    const servers = settled.flatMap(result => (result.status === 'fulfilled' ? result.value : []));
    const complete = !list(installed.marketplaceLoadErrors).length && settled.every(result => result.status === 'fulfilled');
    return { servers, complete };
  } catch {
    return { servers: [], complete: false };
  }
}

/** Whether the thread took the asking policy; managed requirements can replace it. */
export function codexThreadAsks({ approvalPolicy }: { approvalPolicy: unknown }): boolean {
  return table(table(approvalPolicy).granular).mcp_elicitations === true;
}

/** The tool call an `mcpServer/elicitation/request` asks about. Undefined for a server's own form. */
function elicitedCall({ params, callId }: { params: Frame; callId: string }): PersonalToolCall | undefined {
  const meta = table(params._meta);
  if (meta.codex_approval_kind !== 'mcp_tool_call') return;
  const { serverName } = params;
  if (typeof serverName !== 'string' || typeof meta.tool_name !== 'string') return;
  return {
    callId, serverName, toolName: meta.tool_name, input: table(meta.tool_params),
    ...(meta.tool_annotations ? { annotations: table(meta.tool_annotations) } : {}),
    ...(typeof meta.tool_description === 'string' ? { description: meta.tool_description } : {}),
  };
}

type Turn = { conversationId: string; principalId: string; turnId: string };

/** The approval requests of one live session. */
export class CodexPersonalApprovals {
  private readonly asking = new Set<AbortController>();
  private connection = {};

  resetConnection() { this.connection = {}; }

  /** Withdraws the cards of a turn that has ended. */
  endTurn() {
    for (const turn of this.asking) turn.abort();
    this.asking.clear();
  }

  observe(method: unknown, params: Frame, binding: PersonalToolBinding | undefined) {
    if (method !== 'item/completed' || !binding?.approval.observeResult) return;
    const item = table(params.item);
    if (item.type !== 'mcpToolCall' || typeof item.server !== 'string' || typeof item.tool !== 'string') return;
    const { content, structuredContent, isError } = table(item.result);
    binding.approval.observeResult({
      connection: this.connection, serverName: item.server, toolName: item.tool, input: table(item.arguments),
    }, { content, structuredContent, isError: isError === true || item.error != null });
  }

  /** True only for a yes that arrived while the turn was still open. */
  async approve({ binding, params, callId, turn }: { binding: PersonalToolBinding; params: Frame; callId: string; turn: Turn }) {
    const call = elicitedCall({ params, callId });
    if (!call) return false;
    const open = new AbortController();
    this.asking.add(open);
    const toolId = `mcp__${call.serverName}__${call.toolName}`;
    const { preapproved } = binding;
    const scoped = binding.approval.observeResult ? { ...call, connection: this.connection } : call;
    const decision = await askPersonalToolApproval({ port: binding.approval, call: scoped, context: {
      ...turn, signal: open.signal,
      ...(preapproved ? { preapproved: () => preapproved({ executionId: callId, toolId, input: call.input }) } : {}),
    } });
    this.asking.delete(open);
    return decision.approved && !open.signal.aborted;
  }
}
