import { AgentPluginInstallError } from '../core/install-errors.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import { createPackagePathsModule } from './package-paths.js';

export const manifestPaths: readonly string[] = ['plugin.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json'];

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [value];
const schema = 'https://agent-plugins.org/schemas/1.0.0/';

function decode(text: string): Fields {
  try {
    const value: unknown = JSON.parse(text);
    if (object(value)) return value;
  } catch (cause) {
    throw new AgentPluginInstallError({ code: 'MANIFEST_INVALID', message: 'Invalid plugin configuration JSON' }, { cause });
  }
  throw new AgentPluginInstallError({ code: 'MANIFEST_INVALID', message: 'Expected a plugin configuration object' });
}

function metadata({ name, version, author, license, description, keywords }: Fields) {
  return { $schema: schema + 'plugin.schema.json', name, version, author, license, description, keywords };
}

/** Preflight reads only the selected manifest, never the referenced files. */
export function manifestText(file: string, text: string): string {
  return file === 'plugin.json' ? text : JSON.stringify(metadata(decode(text)));
}

function clientId(raw: Fields, warnings: string[]): string | undefined {
  const oauth = object(raw.oauth) ? raw.oauth : {};
  for (const source of [oauth, raw]) {
    if ('clientSecret' in source || 'client_secret' in source) warnings.push('Ignored OAuth client secret in MCP configuration.');
  }
  const id = oauth.clientId ?? oauth.client_id ?? raw.clientId ?? raw.client_id;
  return typeof id === 'string' && id.trim() ? id.trim() : undefined;
}

const remoteTypes = new Set<unknown>(['http', 'streamable-http', 'sse', undefined]);

function serverConfig(raw: unknown, warnings: string[]) {
  if (!object(raw)) return;
  const oauthClientId = clientId(raw, warnings);
  if (raw.type === 'stdio' || (!raw.type && typeof raw.command === 'string')) {
    const { command, args, env } = raw;
    return { type: 'stdio', command, args, env };
  }
  if (!remoteTypes.has(raw.type) || typeof raw.url !== 'string') return;
  return { type: raw.type === 'sse' ? 'sse' : 'streamable-http', url: raw.url, headers: raw.headers, oauthClientId };
}

async function servers(input: unknown, read: (name: string) => Promise<Fields>, warnings: string[]) {
  const result: Fields = Object.create(null);
  for (const source of list(input)) {
    const value = typeof source === 'string' ? await read(source) : source;
    if (!object(value)) continue;
    const entries = object(value.mcpServers) ? value.mcpServers : value;
    for (const [name, raw] of Object.entries(entries)) {
      const config = serverConfig(raw, warnings);
      if (config) result[name] = config;
      else warnings.push('Skipped unsupported MCP server: ' + name);
    }
  }
  return { $schema: schema + 'mcp.schema.json', mcpServers: result };
}

const supported = new Set(['name', 'version', 'author', 'license', 'description', 'keywords', 'skills', 'mcpServers', '$schema']);

function omissions(raw: Fields, seen: Set<string>) {
  const fields = new Set(Object.keys(raw).filter(key => !supported.has(key)));
  for (const key of ['agents', 'commands', 'hooks']) {
    if ([...seen].some(name => name.startsWith(key + '/'))) fields.add(key);
  }
  return [...fields].map(key => 'Skipped unsupported plugin field: ' + key);
}

type Paths = ReturnType<typeof createPackagePathsModule>;

async function checkedFolders(raw: Fields, paths: Paths, root: string, claude: boolean) {
  const ui = object(raw.interface) ? raw.interface : {};
  for (const value of [ui.logo, ui.composerIcon, ui.screenshots, raw.commands, raw.hooks, raw.agents, raw.lspServers, raw.outputStyles, raw.apps]) {
    for (const name of list(value)) {
      if (typeof name === 'string') await paths.assertContainedOnDisk(root, name);
    }
  }
  const skills = new Set<string>(claude ? ['skills'] : []);
  for (const name of list(raw.skills ?? 'skills')) {
    if (typeof name !== 'string') continue;
    await paths.assertContainedOnDisk(root, name);
    skills.add(paths.normalizePackageEntryPath(name).replace(/\/$/, ''));
  }
  return [...skills];
}

/** Only regular extracted files can supply data. The original package stays intact. */
export async function translatePackage(ports: AgentPluginLifecyclePorts, root: string, seen: Set<string>) {
  const file = manifestPaths.find(name => seen.has(name));
  if (!file || file === 'plugin.json') return [];
  const paths = createPackagePathsModule(ports);
  const contain = (name: string) => paths.assertContainedOnDisk(root, name);
  const read = async (name: string) => decode(await ports.filesystem.readFile(await contain(name), 'utf8'));
  const raw = await read(file);
  const warnings = omissions(raw, seen);
  const skills = await checkedFolders(raw, paths, root, file.startsWith('.claude'));
  const fallback = seen.has('.mcp.json') ? '.mcp.json' : undefined;
  const mcp = await servers(raw.mcpServers ?? fallback, read, warnings);
  return translatedFiles(raw, { skills, warnings, mcp }, seen);
}

function translatedFiles(raw: Fields, layout: { skills: string[]; warnings: string[]; mcp: Awaited<ReturnType<typeof servers>> }, seen: Set<string>) {
  // Some packages also ship an unrelated root mcp.json. Preserve it and pin the declared
  // servers in the translated manifest in that case. Otherwise use the normal upload path.
  const { mcp, skills, warnings } = layout;
  const importedLayout = { skills, warnings, ...(seen.has('mcp.json') ? { mcp } : {}) };
  const files = [generatedFile('plugin.json', { ...metadata(raw), extensions: { importedLayout } })];
  if (!seen.has('mcp.json') && Object.keys(mcp.mcpServers).length) files.push(generatedFile('mcp.json', mcp));
  return files;
}

function generatedFile(entryPath: string, value: Fields) {
  const bytes = Buffer.from(JSON.stringify(value));
  return { kind: 'file' as const, entryPath, declaredSize: bytes.length, executable: false,
    async *openReadStream() { yield bytes; } };
}

export function importedLayout(value: unknown) {
  if (!object(value) || !object(value.extensions)) return;
  const data = value.extensions.importedLayout;
  if (!object(data) || !Array.isArray(data.skills) || !Array.isArray(data.warnings)) return;
  const strings = (items: unknown[]) => items.filter((item): item is string => typeof item === 'string');
  return { skills: strings(data.skills), warnings: strings(data.warnings), mcp: data.mcp };
}
