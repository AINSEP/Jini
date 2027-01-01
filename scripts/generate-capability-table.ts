/**
 * Writes `packages/devops/capability-table.json`: every command, public package entry point and
 * feature, one searchable row each. Rows are generated when a release is prepared, not per pull
 * request, so there is deliberately no freshness check.
 *
 * Usage: node --import tsx scripts/generate-capability-table.ts [--release <version>]
 * `--release` stamps the version onto every row that has not shipped yet.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publicPackages, workspaceResolver } from './check-capabilities.js';
import { manifestCommands, sourceCommands, tableDescriptions, type CommandScan, type ToolDeclaration } from './lib/capability-commands.js';
import { checkScreenDeclarations, screenDeclaration, screenFolders, screenViews } from './lib/capability-screens.js';
import { isMainModule } from './lib/is-main-module.js';
import { GAP, StaticReader } from './lib/static-values.js';
import { REPO_ROOT } from './lib/walk-imports.js';

export const TABLE_FILE = 'packages/devops/capability-table.json';
export const UNRELEASED = 'unreleased';

export interface Row {
  type: 'command' | 'package' | 'feature';
  name: string;
  summary: string;
  description: string;
  toolCall: string;
  package: string;
  firstVersion: string;
}
export type Draft = Omit<Row, 'firstVersion'>;

/**
 * Declarations the generator cannot give a command row, with how many each file holds. `host`: the
 * app that mounts the tool chooses its id. `projection`: re-shapes a tool declared elsewhere.
 * A file that grows past its count stops generation, so a new tool cannot drop out unnoticed.
 */
export const WITHOUT_ID: Readonly<Record<string, { count: number; reason: 'host' | 'projection' }>> = {
  'packages/agent-plugins/src/admin-surfaces/action-tools.ts': { count: 1, reason: 'host' },
  'packages/agent-plugins/src/connect/catalog.ts': { count: 1, reason: 'host' },
  'packages/agent-plugins/src/connect/credential-save-tool.ts': { count: 1, reason: 'host' },
  'packages/agent-plugins/src/lifecycle/host-tools/memory-tools.ts': { count: 2, reason: 'host' },
  'packages/agent-plugins/src/lifecycle/host-tools/skill-tool.ts': { count: 1, reason: 'host' },
  'packages/agent-plugins/src/lifecycle/tools/manifest.ts': { count: 1, reason: 'projection' },
  'packages/agent-plugins/src/lifecycle/tools/projection.ts': { count: 1, reason: 'projection' },
  'packages/agent-plugins/src/site/retired-plugin-tool-aliases.ts': { count: 1, reason: 'projection' },
  'packages/agentic/src/core/webmcp.ts': { count: 1, reason: 'projection' },
  'packages/agentic/src/skills/tools/installed-skill-tools.ts': { count: 1, reason: 'host' },
  'packages/chat/src/react/features/chat-pane/hooks/useChatPaneAgentControl.hooks.ts': { count: 1, reason: 'projection' },
  'packages/cli/src/introspection.ts': { count: 1, reason: 'projection' },
  'packages/computer-use/src/tools.ts': { count: 1, reason: 'projection' },
  'packages/core/src/tool-command-contract.ts': { count: 1, reason: 'projection' },
  'packages/daemon/src/frontend-capability-tools.ts': { count: 1, reason: 'projection' },
  // The approval card projects the remote tool's id and schema for this call.
  'packages/daemon/src/host/run-tool-approval.ts': { count: 1, reason: 'projection' },
  'packages/daemon/src/host/review-queue.ts': { count: 1, reason: 'host' },
  'packages/db/src/tools/registration.ts': { count: 1, reason: 'projection' },
  'packages/integrations/src/custom-credentials/agent-tools.ts': { count: 5, reason: 'host' },
  'packages/mcp/src/federation/mcp-protocol.ts': { count: 1, reason: 'projection' },
  'packages/mcp/src/federation/registrations.ts': { count: 1, reason: 'projection' },
  'packages/mcp/src/server/command-surface-snapshot.ts': { count: 2, reason: 'projection' },
  'packages/mcp/src/server/command-surface.ts': { count: 1, reason: 'projection' },
  'packages/mcp/src/server/plugin-stdio.ts': { count: 1, reason: 'projection' },
  'packages/mcp/src/server/tool-protocol.ts': { count: 2, reason: 'projection' },
  'packages/mcp/src/server/tools/delegated-tool.ts': { count: 1, reason: 'projection' },
  'packages/mcp/src/tools/ask-choice/index.ts': { count: 1, reason: 'host' },
  'packages/office/src/pdf/tools/registration.ts': { count: 1, reason: 'projection' },
  'packages/office/src/slides/tools.ts': { count: 1, reason: 'projection' },
  'packages/office/src/spreadsheets/tools.ts': { count: 1, reason: 'projection' },
  'packages/plugins/src/host/capability-tools.ts': { count: 1, reason: 'host' },
  'packages/plugins/src/host/tool-contributions.ts': { count: 1, reason: 'host' },
};

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

export function firstSentence(text: string): string {
  const line = oneLine(text.split(/\n\s*Use when:/)[0]!);
  return /^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
}

function section(description: string, name: string): string {
  const match = new RegExp(`^\\s*${name}:[ \\t]*([\\s\\S]*?)(?=^\\s*(?:Use when|Don't use when|Arguments|Returns|Side effects|Fails when|Keywords|Example requests):|(?![\\s\\S]))`, 'm')
    .exec(description);
  return match ? oneLine(match[1]!) : '';
}

/** Every property name in a schema, with its description and allowed values, nested ones included. */
export function argumentTexts(schema: unknown, found = new Map<string, Set<string>>(), depth = 0): Map<string, Set<string>> {
  if (!schema || typeof schema !== 'object' || depth > 8) return found;
  if (Array.isArray(schema)) {
    for (const item of schema) argumentTexts(item, found, depth + 1);
    return found;
  }
  const record = schema as Record<string, unknown>;
  for (const [name, child] of Object.entries((record.properties ?? {}) as Record<string, unknown>)) {
    const texts = found.get(name) ?? new Set<string>();
    found.set(name, texts);
    const { description, enum: values } = (child && typeof child === 'object' ? child : {}) as { description?: unknown; enum?: unknown };
    if (typeof description === 'string') texts.add(oneLine(description));
    if (Array.isArray(values)) {
      const names = values.filter(value => typeof value === 'string');
      if (names.length) texts.add(`One of ${names.join(', ')}.`);
    }
    argumentTexts(child, found, depth + 1);
  }
  for (const key of ['items', 'anyOf', 'oneOf', 'allOf', 'additionalProperties']) argumentTexts(record[key], found, depth + 1);
  return found;
}

/** One row per tool id. The same id declared twice keeps the longest text and every argument. */
function commandRows(tools: readonly ToolDeclaration[], packageOf: (file: string) => string): Draft[] {
  const byId = new Map<string, ToolDeclaration[]>();
  for (const tool of tools) byId.set(tool.id, [...byId.get(tool.id) ?? [], tool]);
  return [...byId].map(([id, declarations]) => {
    const [main] = [...declarations].sort((a, b) => b.description.length - a.description.length || compare(a.file, b.file));
    const full = main!.description || main!.purpose;
    const useWhen = section(full, 'Use when');
    const lead = firstSentence(main!.purpose || full);
    const args = new Map<string, Set<string>>();
    for (const item of declarations) argumentTexts(item.inputSchema, args);
    const listed = [...args].map(([name, texts]) => [name, [...texts].join(' ')].filter(Boolean).join(': ')).join('; ');
    const description = [
      ...(useWhen ? [firstSentence(full), `Use when: ${useWhen}`] : [oneLine(full)]),
      ...(useWhen && section(full, 'Arguments') ? [`Arguments: ${section(full, 'Arguments')}`] : []),
      ...(listed ? [`Argument details: ${listed}`] : []),
    ].join('\n');
    return { type: 'command', name: id, summary: lead, description, toolCall: id, package: packageOf(main!.file) };
  });
}

function packageRows(repoRoot: string, hosted: CommandScan['hosted']): Draft[] {
  const entries = readJson<{ entryPoint: string; capability: string; keywords: string[]; importLine: string }[]>(
    join(repoRoot, 'packages/devops/capabilities.json'));
  for (const name of hosted?.keys() ?? []) {
    if (!entries.some(entry => entry.entryPoint === name)) throw new Error(`Missing package entry for hosted tools: ${name}`);
  }
  return entries.map(entry => ({
    type: 'package', name: entry.entryPoint, summary: firstSentence(entry.capability),
    description: [oneLine(entry.capability), `Keywords: ${entry.keywords.map(oneLine).join(', ')}`, entry.importLine, ...hosted?.get(entry.entryPoint) ?? []].join('\n'),
    toolCall: '', package: entry.entryPoint.split('/').slice(0, 2).join('/'),
  }));
}

interface PluginManifest {
  name: string;
  description: string;
  keywords?: string[];
  extensions?: { jini?: {
    displayName?: string; summary?: string;
    exports?: Record<string, { props?: unknown }>;
    page?: { options?: unknown };
  } };
}

function pluginRows(repoRoot: string): Draft[] {
  const root = join(repoRoot, 'packages/agent-plugins');
  if (!existsSync(root)) return [];
  return readdirSync(root).sort().filter(name => existsSync(join(root, name, 'plugin.json'))).map(folder => {
    const manifest = readJson<PluginManifest>(join(root, folder, 'plugin.json'));
    const jini = manifest.extensions?.jini ?? {};
    const exported = Object.entries(jini.exports ?? {}).map(([name, value]) => {
      const props = [...argumentTexts(value.props)].map(([prop, texts]) => [prop, [...texts].join(' ')].filter(Boolean).join(': '));
      return props.length ? `${name} (${props.join('; ')})` : name;
    });
    return {
      type: 'feature', name: manifest.name, summary: firstSentence(jini.summary ?? manifest.description),
      description: [
        oneLine([jini.displayName, manifest.description].filter(Boolean).join(': ')),
        ...(manifest.keywords?.length ? [`Keywords: ${manifest.keywords.join(', ')}`] : []),
        ...(exported.length ? [`Exports: ${exported.join(', ')}`] : []),
      ].join('\n'),
      toolCall: '', package: '@jini-ai/agent-plugins',
    };
  });
}

function screenRows(repoRoot: string, reader: StaticReader, packageOf: (file: string) => string): Draft[] {
  const problems = checkScreenDeclarations(repoRoot);
  if (problems.length) throw new Error(problems.map(item => `${item.file}: ${item.reason}`).join('\n'));
  return screenFolders(repoRoot).map(folder => {
    const declaration = screenDeclaration(repoRoot, folder);
    const views = screenViews(repoRoot, folder, declaration, reader);
    return {
      type: 'feature', name: declaration.name, summary: declaration.summary,
      description: views.length ? `${declaration.summary}\nViews: ${views.join(', ')}` : declaration.summary,
      toolCall: '', package: packageOf(folder),
    };
  });
}

/** Keeps each existing row's first version; a new row is unreleased until a release stamps it. */
export function withFirstVersions(
  drafts: readonly Draft[], previous: readonly Row[], { release }: { release?: string | undefined } = {},
): Row[] {
  const key = (row: Draft): string => `${row.type}\0${row.name}`;
  const known = new Map(previous.map(row => [key(row), row.firstVersion]));
  const seen = new Set<string>();
  return drafts.map(draft => {
    if (seen.has(key(draft))) throw new Error(`Two ${draft.type} rows are named "${draft.name}"`);
    seen.add(key(draft));
    const version = known.get(key(draft)) ?? UNRELEASED;
    const { type, name, summary, description, toolCall } = draft;
    return { type, name, summary, description, toolCall, package: draft.package,
      firstVersion: version === UNRELEASED && release ? release : version };
  }).sort((a, b) => compare(a.type, b.type) || compare(a.name, b.name));
}

/** Declarations that neither became a command row nor are accounted for above. */
export function unaccounted(unread: CommandScan['unread']): string[] {
  const seen = new Map<string, number[]>();
  for (const site of unread) seen.set(site.file, [...seen.get(site.file) ?? [], site.line]);
  return [...seen].flatMap(([file, lines]) => lines.length > (WITHOUT_ID[file]?.count ?? 0)
    ? [`${file}: ${lines.length} declarations without a readable id (lines ${lines.join(', ')}), ${WITHOUT_ID[file]?.count ?? 0} expected`]
    : []);
}

export function draftRows(repoRoot: string): { drafts: Draft[]; source: CommandScan; manifests: CommandScan } {
  const packages = publicPackages({ repoRoot });
  const folders = packages.map(pkg => ({ name: pkg.name, folder: pkg.manifestFile.replace(/package\.json$/, '') }))
    .sort((a, b) => b.folder.length - a.folder.length);
  const packageOf = (file: string): string => folders.find(item => `${file}/`.startsWith(item.folder))?.name ?? '';
  const source = sourceCommands(repoRoot);
  const manifests = manifestCommands(repoRoot);
  const reader = new StaticReader(workspaceResolver(packages));
  const declared = [...manifests.tools, ...source.tools];
  const ids = new Set(declared.map(tool => tool.id));
  // A table entry only enriches a declared tool; it never creates one.
  const enriched = tableDescriptions(repoRoot).filter(tool => ids.has(tool.id));
  const drafts = [
    ...commandRows([...declared, ...enriched], packageOf),
    ...packageRows(repoRoot, source.hosted),
    ...screenRows(repoRoot, reader, packageOf),
    ...pluginRows(repoRoot),
  ];
  return { drafts, source, manifests };
}

export function renderTable(rows: readonly Row[]): string {
  return `{"rows":[\n${rows.map(row => `  ${JSON.stringify(row)}`).join(',\n')}\n]}\n`;
}

export function writeCapabilityTable(repoRoot: string, { release }: { release?: string | undefined } = {}): Row[] {
  const { drafts, source, manifests } = draftRows(repoRoot);
  const missing = unaccounted(source.unread);
  if (missing.length) throw new Error(`Capability table would drop tools:\n${missing.join('\n')}`);
  const path = join(repoRoot, TABLE_FILE);
  const previous = existsSync(path) ? readJson<{ rows: Row[] }>(path).rows : [];
  const rows = withFirstVersions(drafts, previous, { release });
  const empty = rows.filter(row => [row.name, row.summary, row.package, row.firstVersion].some(value => !value.replaceAll(GAP, '').trim()));
  if (empty.length) throw new Error(`Rows with an empty required field: ${empty.map(row => `${row.type} ${row.name}`).join(', ')}`);
  writeFileSync(path, renderTable(rows));
  const count = (type: Row['type']): number => rows.filter(row => row.type === type).length;
  console.log(`Capability table: ${count('command')} commands, ${count('package')} packages, ${count('feature')} features`);
  console.log(`Tool declarations: ${manifests.declarations} in manifests, ${source.declarations} in source; `
    + `${source.declarations - source.unread.length} read, ${source.unread.length} with a host-chosen or re-shaped id`);
  return rows;
}

if (isMainModule({ moduleUrl: import.meta.url, entryPath: process.argv[1] })) {
  const at = process.argv.indexOf('--release');
  const release = at < 0 ? undefined : process.argv[at + 1];
  if (at >= 0 && !release) throw new Error('Usage: generate-capability-table [--release <version>]');
  writeCapabilityTable(REPO_ROOT, { release });
}
