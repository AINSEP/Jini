/** The one reviewed layout table: every agent plugin `@jini-ai/agent-plugins` ships as a subpath.
 * A host imports `@jini-ai/agent-plugins/<name>` (its `plugin.json`) or `@jini-ai/agent-plugins/<name>/*`.
 * The isolation gate and catalog generator read these rows, so adding an
 * agent plugin edits this table and the package's exports/files, nothing else.
 * Build-time tooling only; nothing here is published or imported by a host.
 */

/** One agent plugin, published as the `<name>/` folder and `./<name>` subpath of the agent-plugins package. */
export interface AgentPluginPackageRow {
  /** Local plugin name: the manifest `name`, its source folder name and its subpath. */
  readonly name: string;
  /** Source folder relative to the repository root (always `packages/agent-plugins/<name>`). */
  readonly sourceDir: string;
  readonly subpaths?: Readonly<Record<string, string>>;
  /** Names from `subpaths` whose file only runs in Node; every other export of a row is universal. */
  readonly nodeSubpaths?: readonly string[];
}

/** The package that ships every agent plugin, and its workspace folder. */
export const AGENT_PLUGINS_PACKAGE = '@jini-ai/agent-plugins';
export const AGENT_PLUGINS_ROOT = 'packages/agent-plugins';

const localName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const sourceRoot = `${AGENT_PLUGINS_ROOT}/`;
// Plugin folders share the package root with the library, so its own folders can never be plugin names.
// The last four are workspace directory names that plugin state paths refuse as ids
// (`pluginStatePaths` in agent-plugins/core/persistent-state.js), so such a plugin could never install.
const reservedNames = new Set(['plugins', 'node_modules', 'src', 'dist', 'core', 'docs', 'coverage', 'staging', 'packages', 'memory', 'data']);
// Never published: the package's `files` carries `!**/__tests__/**`; the rest mirror npm's own ignores.
// `screen.json` only feeds the capability table generator; `files` carries `!**/screen.json`.
const unpublishedSegments = new Set(['__tests__', 'node_modules', '.git', '.DS_Store', 'coverage', 'dist', '.cache', '.gitignore', '.npmignore', 'screen.json']);
// Keep this in sync with office/slides/.npmignore, which excludes local build inputs and outputs.
const officeBuildOnly = new Set(['slides/mount.tsx', 'slides/react.bundle.mjs']);
// Plugins that publish compiled output: their `dist/` ships, their TypeScript sources and compiler
// config do not. Keep these in sync with the package's `files` exclusions.
const compiledBuildOnly = /^(?:src\/|tsconfig\.json$)|^dist\/(?:.*\/)?(?:test-sqlite\.[^/]*|[^/]*\.map)$/;

/** Import name of a row: `@jini-ai/agent-plugins/<name>`. */
export function agentPluginSubpath(row: AgentPluginPackageRow, _optional: Record<string, never> = {}): string {
  return `${AGENT_PLUGINS_PACKAGE}/${row.name}`;
}

/** The manifest, folder wildcard, and any reviewed aliases within the same folder. */
export function agentPluginExports(row: AgentPluginPackageRow, _optional: Record<string, never> = {}): Record<string, string> {
  const root = `./${row.name}`;
  const aliases = Object.fromEntries(Object.entries(row.subpaths ?? {}).map(([name, file]) => [`${root}/${name}`, `${root}/${file}`]));
  return { [root]: `${root}/plugin.json`, [`${root}/*`]: `${root}/*`, ...aliases };
}

/** These sources reach consumers through generated bundles. Keep them in release change detection. */
function isBundledSource({ pluginId, path }: { pluginId: string | undefined; path: string }): boolean {
  return (pluginId === 'office' && path.startsWith('pdf/src/'))
    || (pluginId === 'spreadsheets' && path.startsWith('lib/'));
}

/** Whether a file path relative to a plugin folder is part of the published payload.
 * Tests, dependency trees, build caches and compiled-test artefacts stay in the checkout.
 * @complexity O(d) for d path segments. */
export function isPublishedAgentPluginFile(required: { path: string; pluginId?: string }, _optional: Record<string, never> = {}): boolean {
  const path = required.path.replaceAll('\\', '/');
  if (isBundledSource({ pluginId: required.pluginId, path })) return false;
  if (required.pluginId === 'calendar' && path === 'lib/dist/temporal.mjs') return true;
  let segments = path.split('/');
  if (required.pluginId === 'agent-memory') {
    if (compiledBuildOnly.test(path)) return false;
    if (segments[0] === 'dist') segments = segments.slice(1);
  }
  if (segments.some(segment => unpublishedSegments.has(segment))) return false;
  // The Slides builder publishes only assets reachable from the page.
  if (required.pluginId === 'office' && officeBuildOnly.has(path)) return false;
  return !/\.(?:test|spec)\.[^/]*$/.test(path) && !path.endsWith('.tsbuildinfo');
}

/** Whether a changed checkout file changes what a plugin publishes. A compiled plugin's `dist/` is not
 * tracked, so a change to its sources is what changes the payload.
 * @complexity O(d) for d path segments. */
export function changesAgentPluginPayload(required: { path: string; pluginId: string }, _optional: Record<string, never> = {}): boolean {
  const path = required.path.replaceAll('\\', '/');
  // Screen declarations feed the capability table even when they live beside bundle inputs.
  if (path.endsWith('/screen.json')) return false;
  if (isBundledSource({ pluginId: required.pluginId, path })) return !/\.(?:test|spec)\.[^/]*$/.test(path);
  if (required.pluginId === 'agent-memory' && path.startsWith('src/')) return !/\.(?:test|spec)\.[^/]*$|\/test-sqlite\./.test(path);
  return isPublishedAgentPluginFile(required);
}

/** The runtime each export of a row must declare in the package's `jini.entries`. */
export function agentPluginEntryRuntimes(row: AgentPluginPackageRow, _optional: Record<string, never> = {}): Record<string, 'node' | 'universal'> {
  const nodeEntries = new Set((row.nodeSubpaths ?? []).map(name => `./${row.name}/${name}`));
  return Object.fromEntries(Object.keys(agentPluginExports(row)).map(key => [key, nodeEntries.has(key) ? 'node' : 'universal']));
}

function assertRow(row: AgentPluginPackageRow): void {
  if (!localName.test(row.name) || reservedNames.has(row.name)) throw new TypeError(`Invalid agent plugin name: ${row.name}`);
  // The source sits directly under the agent-plugins root: the published folder is the source folder.
  if (row.sourceDir !== `${sourceRoot}${row.name}`) throw new TypeError(`Agent plugin ${row.name} must live in ${sourceRoot}${row.name}`);
}

/** Validate and freeze layout rows; every reader goes through this.
 * @throws TypeError for a malformed row or a name claimed twice (two plugins would share one subpath).
 * @complexity O(n) for n rows. */
export function defineAgentPluginPackages(
  required: { rows: readonly AgentPluginPackageRow[] },
  _optional: Record<string, never> = {},
): readonly AgentPluginPackageRow[] {
  const names = new Set<string>();
  for (const row of required.rows) {
    assertRow(row);
    if (names.has(row.name)) throw new TypeError(`Agent plugin listed twice: ${row.name}`);
    names.add(row.name);
  }
  return Object.freeze(required.rows.map(row => Object.freeze({ ...row })));
}

const sourceRow = (name: string): AgentPluginPackageRow => ({ name, sourceDir: `${sourceRoot}${name}` });

const OFFICE_SUBPATHS = {
  docs: 'docs/page.mjs', spreadsheets: 'spreadsheets/page.mjs', slides: 'slides/page.mjs',
  pdf: 'pdf/page.mjs', export: 'export/page.mjs', notes: 'notes/page.mjs', stickies: 'stickies/page.mjs',
  'styles.css': 'ui/styles.css',
};

/** Rows that publish aliases beyond the manifest and folder wildcard. */
const SUBPATHS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  office: OFFICE_SUBPATHS,
  scheduler: { 'notify/core': 'notify/core.mjs', 'notify/macos': 'notify/macos.mjs' },
};

/** Aliases that load Node built-ins or native addons, so a browser bundle must not treat them as universal. */
const NODE_SUBPATHS: Readonly<Record<string, readonly string[]>> = { scheduler: ['notify/macos'] };

/** Reviewed rows, in name order. INT is the only editor; a row lands with its complete source folder
 * and its exports/files entries in packages/agent-plugins/package.json. */
export const agentPluginPackages = defineAgentPluginPackages({ rows: [
  'agent-memory', 'ai-engineering', 'ainsep-browser', 'apply-to-jobs', 'calendar', 'calendly', 'charts-echarts', 'charts-recharts', 'cloudflare', 'commerce',
  'composio', 'computer-use', 'database', 'design-taste', 'diagrams', 'discord', 'email', 'expo-rn', 'ffmpeg-transcode', 'fly', 'formspree',
  'github', 'github-pages', 'gmail', 'google-forms', 'google-login', 'google-workspace', 'higgsfield-media', 'home-assistant', 'jev', 'kuinetic',
  'langfuse', 'meetings', 'meilisearch', 'meta-description', 'netlify', 'notion', 'observability', 'office', 'opentelemetry', 'operations', 'posthog', 'railway', 'react', 'render',
  'resend', 's3-compatible', 'scheduler', 'search-visibility', 'security-guidance', 'sentry', 'shadcn-ui', 'shopify', 'signal', 'site-compliance', 'site-import', 'slack',
  'slide-design', 'software-engineering', 'spreadsheets', 'stripe', 'supabase', 'telegram', 'ui-ux-design', 'vercel', 'weather', 'web-search',
  'whatsapp', 'wordpress',
].map(name => {
  const subpaths = SUBPATHS[name];
  const nodeSubpaths = NODE_SUBPATHS[name];
  return { ...sourceRow(name), ...(subpaths ? { subpaths } : {}), ...(nodeSubpaths ? { nodeSubpaths } : {}) };
}) });
