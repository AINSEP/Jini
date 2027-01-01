import { createLaunchTempDirectory } from '@jini-ai/platform/process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeBuildOptions } from '@jini-ai/core/contracts/agents';
import { personalMcpExplicitlyOff } from '@jini-ai/core/contracts/agents';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import type { Logger } from '@jini-ai/core/primitives';
import { resolveClaudeConfigPath } from '../../claude-code-models.js';
import { getRecord } from '../../json-event-stream-shared.js';
import { claudeSettingSourcesAreBlank } from './index.js';
import { defaultReadMcpJsonFile, mergeMcpJsonContent, type McpServerEntryLike } from './mcp-json.js';

type ReadConfig = typeof defaultReadMcpJsonFile;
type PersonalServers = Readonly<Record<string, unknown>>;
type StagedMcpConfig = { path: string; cleanup: () => Promise<void> };

function usablePersonalServer({ value }: { value: unknown }, _optional = {}): boolean {
  const entry = getRecord({ value });
  if (entry === undefined) return false;
  // Preserve vendor fields (including env and headers) verbatim, but skip non-server values.
  return (typeof entry.command === 'string' && entry.command.length > 0) || (typeof entry.url === 'string' && entry.url.length > 0);
}

function personalServerEntries({ raw, cwd }: { raw: string; cwd: string }, _optional = {}): PersonalServers | undefined {
  const document = getRecord({ value: JSON.parse(raw) });
  if (document === undefined) throw new TypeError('Claude personal MCP config must be a JSON object');
  const projects = getRecord({ value: document.projects });
  const project = getRecord({ value: projects?.[cwd] });
  const disabled = new Set(Array.isArray(project?.disabledMcpServers) ? project.disabledMcpServers : []);
  const servers = Object.entries({ ...getRecord({ value: document.mcpServers }), ...getRecord({ value: project?.mcpServers }) });
  const enabled = servers.filter(([name, value]) => !disabled.has(name) && usablePersonalServer({ value }));
  return enabled.length > 0 ? Object.fromEntries(enabled) : undefined;
}

/** Read only personal MCP, and only when argv would otherwise hide an explicit grant. */
export async function readClaudePersonalMcp({ cwd, hostEnv, options }: {
  cwd: string; hostEnv: NodeJS.ProcessEnv; options: RuntimeBuildOptions;
}, { readFile = defaultReadMcpJsonFile, logger }: { readFile?: ReadConfig; logger?: Pick<Logger, 'warn'> } = {}): Promise<PersonalServers | undefined> {
  if (personalMcpExplicitlyOff(options) || options.nativeCapabilities?.userMcp !== true || !claudeSettingSourcesAreBlank({ options })) return undefined;
  try {
    return personalServerEntries({ raw: await readFile({ path: resolveClaudeConfigPath({ env: hostEnv }) }), cwd });
  } catch (err) {
    // A host sink must not receive parser excerpts or filesystem paths from the original error.
    logger?.warn({ message: `Continuing without personal MCP because its config could not be loaded (${describeErrorForLog({ err })}).` });
    return undefined;
  }
}

/** Stage Claude's HTTP capability outside the project; only this private path enters argv.
 * @returns A private config path and removal of only its owned directory.
 * @throws Filesystem staging errors after removing partial output.
 * @complexity O(config bytes), one project read and one private config write.
 * A granted profile is merged into that same private file when native setting sources are blank.
 */
export async function prepareClaudeHttpMcpConfig({ cwd, endpoint, serverName }: {
  cwd: string; endpoint: { readonly url: string; readonly token: string }; serverName: string;
}, { inheritUserMcp = true, readFile = defaultReadMcpJsonFile, personalServers }: {
  inheritUserMcp?: boolean; readFile?: ReadConfig; personalServers?: PersonalServers;
} = {}): Promise<StagedMcpConfig> {
  let existingRaw: string | undefined;
  if (inheritUserMcp) existingRaw = await readFile({ path: join(cwd, '.mcp.json') }).catch(() => undefined);
  const content = mergeMcpJsonContent({ existingRaw, serverName, serverEntry: {
    type: 'http', url: endpoint.url, headers: { Authorization: `Bearer ${endpoint.token}` },
  } }, inheritUserMcp && personalServers ? { personalServers } : {});
  return stagePrivateMcpConfig({ content });
}

/** Stdio's usual staged path is in the project, so replace it when personal credentials are included. */
export async function prepareClaudePersonalMcpConfig({ cwd, personalServers, bridge }: {
  cwd: string; personalServers: PersonalServers; bridge?: { serverName: string; serverEntry: McpServerEntryLike };
}, { inheritUserMcp = true, readFile = defaultReadMcpJsonFile }: { inheritUserMcp?: boolean; readFile?: ReadConfig } = {}): Promise<StagedMcpConfig> {
  if (!bridge) return stagePrivateMcpConfig({ content: `${JSON.stringify({ mcpServers: personalServers }, null, 2)}\n` });
  // A live stdio bridge stages privately even in strict mode. Project servers must stay out of its SDK set.
  const existingRaw = inheritUserMcp ? await readFile({ path: join(cwd, '.mcp.json') }).catch(() => undefined) : undefined;
  return stagePrivateMcpConfig({ content: mergeMcpJsonContent({ existingRaw, ...bridge }, { personalServers }) });
}

/** Keep all explicit credentials in the same owner-only staging path used by HTTP MCP. */
async function stagePrivateMcpConfig({ content }: { content: string }, _optional = {}): Promise<StagedMcpConfig> {
  const dir = await createLaunchTempDirectory({ prefix: join(tmpdir(), 'jini-claude-mcp-') });
  const cleanup = () => fs.rm(dir, { recursive: true, force: true });
  try {
    const path = join(dir, 'mcp.json');
    await fs.writeFile(path, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return { path, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
