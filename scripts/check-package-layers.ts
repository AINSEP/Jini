/** Dependency table for the approved architecture wave.
 * Production manifests and source must agree on layer direction. Test-only dependencies
 * are exempt; type imports still count because they appear in published declarations.
 * Domain-to-domain edges are never inferred from the current manifests.
 */
import { relative as pathRelative, resolve as pathResolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { REPO_ROOT } from './lib/walk-imports.js';
import { packageSourceFiles, parseSource, sourcePackages, type SourcePackage } from './lib/package-sources.js';
import { injectionViolations, type InjectionOptions } from './lib/injection-gate.js';

export interface LayerViolation { rule: string; file: string; reason: string }
const layers: Readonly<Record<string, number>> = {
  core: 0, protocol: 1, 'ui-kit': 1,
  platform: 2, oauth: 2, db: 2, observability: 2, sandbox: 2,
  // The deprecated forwarder over observability, and the only package allowed to be a pure forwarder.
  diagnostics: 3,
  // The note store shares platform's cross-process file lock.
  memory: 3,
  // Consent is a vendor-free, framework-free policy capability, shared by browser and server adapters.
  artifacts: 2, voice: 2, 'computer-use': 2, 'desktop-host': 2, vibecoding: 2, 'cookie-consent': 2,
  theming: 2,
  'http-kit': 3, sidecar: 3, 'agent-runtime': 3, cli: 3, agentic: 3,
  'capability-providers': 3, registry: 3,
  'file-processor': 3,
  // Office contracts sit above platform storage and below agent plugin composition.
  office: 3,
  daemon: 4, 'user-management': 4, cms: 4, 'cms-forms': 4, mcp: 4,
  integrations: 4, 'agent-plugins': 4, devops: 4, chat: 4, plugins: 4, analytics: 4,
  // Connectors compose the MCP federation store (L4) through an optional peer, so they sit above it.
  connectors: 5,
  // The search contribution entry composes agent-plugins (L4), so L5 is its lowest valid layer.
  ui: 5, admin: 5, search: 5,
  // Observe the existing chat and daemon ports (L4) without a reverse dependency.
  'agent-door': 5,
  // App-facing reusable modules: universal contracts plus an opt-in native view, peers only.
  'rn-app-modules': 5,
  // OD-3 runtime-adapter packages bind platform functions to domain ports and may name those ports'
  // types, so they sit above every domain they bind; only a host or host preset imports them.
  'node-adapters': 5,
  // Commerce composes CMS authorization and UI through opt-in entries; SI keeps its root isolated.
  server: 6, infra: 6, commerce: 6, canvas: 6,
  // Provider plugin sources adapt lower-layer domain ports (diagnostics, analytics, agent-runtime,
  // capability-providers) and register through plugins; no core package may depend on them.
  'provider-plugins': 7,
  'integration-tests': 7,
};
// Standalone distributions remain leaves; a catalog only describes those leaves. One rule covers
// every `plugin-*` package, so adding a plugin package never edits this table.
const pluginDistributionLayer = 7;

/** Approved layer of a package (name without `@jini-ai/`), or undefined when it is unlisted. */
function layerOf(name: string): number | undefined {
  if (Object.hasOwn(layers, name)) return layers[name];
  return name.startsWith('plugin-') ? pluginDistributionLayer : undefined;
}
const sameLayerEdges = new Set(['cli→sidecar']);

// Reviewed feature owners expose these contracts/catalogs without dispatch or service code.
// Manifest declarations permit installation; each production import still needs its exact leaf/file.
const leafEdges = [
  { owner: 'mcp', target: 'daemon', spec: '@jini-ai/daemon/live-chat/node', sourcePath: 'src/server/mailbox.ts' },
  { owner: 'agent-runtime', target: 'integrations', spec: '@jini-ai/integrations/media-providers/catalog', sourcePath: 'src/model-discovery-adapters.ts' },
  { owner: 'db', target: 'platform', spec: '@jini-ai/platform/secrets/credential-sets/contracts', sourcePath: 'src/secrets-vault/repo.sql.ts' },
] as const;

function isPublicEntry(
  required: { spec: string; pkg: SourcePackage | undefined },
  _optional: Record<string, never> = {},
): boolean {
  const exports = required.pkg?.manifest.exports;
  if (!exports) return false;
  const subpath = required.spec.slice('@jini-ai/admin'.length);
  // An export wildcard must not turn traversal or package internals into a public API.
  if (subpath.split('/').some(segment => ['.', '..', 'node_modules'].includes(segment))) return false;
  const key = subpath ? `.${subpath}` : '.';
  if (Object.hasOwn(exports, key)) return exports[key] != null;
  const pattern = Object.keys(exports).filter(entry => entry.includes('*'))
    .sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length)
    .find(entry => {
      const [prefix, suffix] = entry.split('*');
      return key.startsWith(prefix!) && key.endsWith(suffix!) && key.length >= entry.length;
    });
  return pattern !== undefined && exports[pattern] != null;
}

/** A plugin-packaging distribution bundles its sources at build time and ships no runtime
 * dependencies, so its source imports are declared as devDependencies (see its README). */
/** Only bundled payloads inline a dev dependency. `src/` is emitted by tsc with its imports intact, so a
 *  published `dist/` module that imports a dev-only package fails to resolve once installed (FIX 23). */
function bundledAtBuild({ pkg, target, file }: { pkg: SourcePackage; target: string; file: string }): boolean {
  if (!pathRelative(pathResolve(pkg.directory), pathResolve(file)).startsWith('..')
    && pathRelative(pathResolve(pkg.directory, 'src'), pathResolve(file)).split(/[\\/]/)[0] !== '..') return false;
  return (pkg.manifest as { jini?: { kind?: string } }).jini?.kind === 'plugin-packaging'
    && pkg.manifest.devDependencies?.[`@jini-ai/${target}`] !== undefined;
}

interface LayerEdge {
  pkg: SourcePackage;
  spec: string;
  owner: string;
  target: string;
  sourcePath: string | undefined;
  declaredPeer: boolean;
  byName: Map<string, SourcePackage>;
}

function isIntegrationPeer({ pkg, target, sourcePath, declaredPeer }: LayerEdge): boolean {
  // Peer composition has the same boundary whether installation is required or opt-in.
  // A direct dependency still cannot claim the narrower integration-peer exception.
  return declaredPeer || (sourcePath !== undefined
    && pkg.manifest.peerDependencies?.[`@jini-ai/${target}`] !== undefined);
}

function hasReactPeer({ owner, target }: LayerEdge, integrationPeer: boolean): boolean {
  return (owner === 'user-management' && ['ui', 'admin', 'agentic'].includes(target) && integrationPeer)
    || (owner === 'chat' && target === 'ui');
}

// React integrations compose UI peers in their React subtree. Chat's declared UI
// dependency covers its React components/hooks/helpers, including the embed adapter,
// never its framework-free code.
function isReactIntegration(edge: LayerEdge, integrationPeer: boolean): boolean {
  const { owner, sourcePath } = edge;
  return hasReactPeer(edge, integrationPeer)
    && (sourcePath === undefined || /^src\/react\//.test(sourcePath)
      || (owner === 'chat' && /^src\/embed-widget\/react\//.test(sourcePath)));
}

// User management owns an optional admin integration; only its admin subtree may
// compose published admin entries, keeping server/core and private imports isolated.
function isAdminIntegration({ owner, target, sourcePath, spec, byName }: LayerEdge, integrationPeer: boolean): boolean {
  return owner === 'user-management' && target === 'admin' && integrationPeer
    && sourcePath !== undefined && /^src\/admin\//.test(sourcePath)
    && isPublicEntry({ spec, pkg: byName.get('@jini-ai/admin') });
}

function isReviewedLeaf({ owner, target, sourcePath, spec }: LayerEdge): boolean {
  return leafEdges.some(edge => edge.owner === owner && edge.target === target
    && (sourcePath === undefined ? spec === `@jini-ai/${edge.target}`
      : spec === edge.spec && sourcePath === edge.sourcePath));
}

function optionalPeer(pkg: SourcePackage, name: string): boolean {
  return pkg.manifest.peerDependenciesMeta?.[name]?.optional === true;
}

/** These peer declarations serve packaged .mjs leaves, never the L4 TypeScript runtime:
 * Cloudflare forms reads CMS evidence; a commerce payload leaf may re-export its opt-in host owner
 * (no package ships one today: the agent-plugins ./commerce/server re-export was retired).
 * Keep direct dependencies and all upward src imports subject to the normal layer rule. */
function isPayloadPeerDeclaration({ pkg, owner, target, sourcePath, declaredPeer }: LayerEdge): boolean {
  if (sourcePath !== undefined || !declaredPeer || owner !== 'agent-plugins') return false;
  if (!['cms', 'commerce'].includes(target)) return false;
  const manifest = pkg.manifest as { jini?: { kind?: string; optionalPeers?: Record<string, string> }; peerDependenciesMeta?: Record<string, { optional?: boolean }> };
  const name = `@jini-ai/${target}`;
  return manifest.jini?.kind === 'plugin-packaging' && optionalPeer(pkg, name)
    && Boolean(manifest.jini.optionalPeers?.[name]);
}

const defaultAdminKitLayerSpecs = new Set([
  '@jini-ai/canvas/adapters/parse5', '@jini-ai/canvas/html-editor',
  '@jini-ai/ui', '@jini-ai/ui/core', '@jini-ai/ui/fetch-query', '@jini-ai/ui/mcp-ui/surfaces',
  '@jini-ai/ui/renderers', '@jini-ai/ui/tab-strip', '@jini-ai/ui/theme', '@jini-ai/ui/visible-interval',
]);

function isDefaultAdminKitPeer({ pkg, owner, target, spec, sourcePath }: LayerEdge, integrationPeer: boolean): boolean {
  // The host may opt into the browser preset. Its higher-layer helpers may only enter through that leaf.
  if (owner !== 'admin' || !integrationPeer || !optionalPeer(pkg, `@jini-ai/${target}`)) return false;
  if (sourcePath === undefined) return target === 'canvas' || target === 'ui';
  return sourcePath === 'src/react/default-kit.ts' && defaultAdminKitLayerSpecs.has(spec);
}

function isAllowedIntegration(edge: LayerEdge): boolean {
  const peer = isIntegrationPeer(edge);
  return isDefaultAdminKitPeer(edge, peer) || isReactIntegration(edge, peer)
    || isAdminIntegration(edge, peer) || isReviewedLeaf(edge) || isPayloadPeerDeclaration(edge);
}

function isAllowedLayerEdge(edge: LayerEdge, ownerLayer: number, targetLayer: number): boolean {
  // Platform/process owns process supervision and environment reads. Desktop host can
  // declare the package for installation and use that exact entry across its layer.
  if (edge.owner === 'desktop-host' && edge.target === 'platform'
    && (edge.sourcePath === undefined || edge.spec === '@jini-ai/platform/process')) return true;
  return targetLayer < ownerLayer || sameLayerEdges.has(`${edge.owner}→${edge.target}`) || isAllowedIntegration(edge);
}

function isMcpOauthEdge(owner: string, target: string): boolean {
  return (owner === 'mcp' && target === 'oauth') || (owner === 'oauth' && target === 'mcp');
}

function checkBrowserPlatform(edge: LayerEdge, file: string, reason: string, violations: LayerViolation[]): void {
  const { sourcePath, owner, target, spec } = edge;
  if (sourcePath !== undefined && ['ui', 'chat'].includes(owner) && target === 'platform'
    // The literal-host policy has no Node imports or DNS effects; UI and Node URL
    // wrappers must reuse it rather than fork security-sensitive classification.
    && spec !== '@jini-ai/platform/fetch-with-timeout'
    && spec !== '@jini-ai/platform/net/endpoint-policy') {
    violations.push({ rule: 'L2-browser-platform', file, reason: `${reason}: only the isomorphic fetch-with-timeout and literal endpoint-policy entries are allowed` });
  }

}

function checkSourceDeclaration(edge: LayerEdge, file: string, reason: string, violations: LayerViolation[]): void {
  const { sourcePath, pkg, target, byName } = edge;
  if (sourcePath !== undefined && !bundledAtBuild({ pkg, target, file }) && !pkg.manifest.dependencies?.[`@jini-ai/${target}`]
    && !pkg.manifest.peerDependencies?.[`@jini-ai/${target}`]) {
    violations.push({ rule: 'L3-undeclared-edge', file, reason: `${reason}: production import must be a dependency or peerDependency` });
  }
  if (sourcePath !== undefined && !byName.has(`@jini-ai/${target}`)) {
    violations.push({ rule: 'L0-unlisted-package', file, reason: `${reason}: workspace package not found` });
  }
}

function isLiteralModuleCall(node: ts.Node): node is ts.CallExpression & { arguments: ts.NodeArray<ts.Expression> & { 0: ts.StringLiteral } } {
  return Boolean(ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
    || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    && node.arguments[0] && ts.isStringLiteral(node.arguments[0]));
}

export function checkPackageLayers(
  required: { repoRoot: string } = { repoRoot: REPO_ROOT },
  optional: { injection?: boolean } & InjectionOptions = {},
): LayerViolation[] {
  const root = required.repoRoot;
  const violations: LayerViolation[] = [];
  const packages = sourcePackages({ packagesDir: join(root, 'packages') });
  const byName = new Map(packages.map(pkg => [pkg.manifest.name, pkg]));
  const context = { root, violations, byName };
  for (const pkg of packages) {
    checkManifest(pkg, context);
    checkSources(pkg, context);
  }
  // L5-L7: the base-only rule, with its ratchet. Layer-table fixtures opt out; the real gate never does.
  if (optional.injection !== false) {
    const { injection: _injection, ...injection } = optional;
    violations.push(...injectionViolations({ root, packages }, injection));
  }
  return violations;
}

interface LayerCheckContext {
  root: string;
  violations: LayerViolation[];
  byName: Map<string, SourcePackage>;
}

function check({ pkg, spec, file, sourcePath, declaredPeer = false }: {
  pkg: SourcePackage; spec: string; file: string; sourcePath?: string; declaredPeer?: boolean;
}, { violations, byName }: LayerCheckContext): void {
  if (!spec.startsWith('@jini-ai/')) return;
  const owner = pkg.manifest.name.slice('@jini-ai/'.length);
  const target = spec.slice('@jini-ai/'.length).split('/')[0]!;
  const ownerLayer = layerOf(owner);
  const targetLayer = layerOf(target);
  const reason = `${owner} → ${spec}`;
  if (ownerLayer === undefined || targetLayer === undefined) {
    violations.push({ rule: 'L0-unlisted-package', file, reason: `${reason}: package missing from the approved layer table` }); return;
  }
  if (isMcpOauthEdge(owner, target)) {
    violations.push({ rule: 'L1-layer-edge', file, reason: `${reason}: MCP and OAuth must never depend on one another` }); return;
  }
  // Public self-imports select an isolated entry of the same package, not a dependency edge.
  if (owner === target && sourcePath !== undefined) return;
  const edge = { pkg, spec, owner, target, sourcePath, declaredPeer, byName };
  if (!isAllowedLayerEdge(edge, ownerLayer, targetLayer)) {
    violations.push({ rule: 'L1-layer-edge', file, reason: `${reason}: L${ownerLayer} cannot depend on L${targetLayer}` });
  }
  checkBrowserPlatform(edge, file, reason, violations);
  checkSourceDeclaration(edge, file, reason, violations);
}

function checkManifest(pkg: SourcePackage, context: LayerCheckContext): void {
  const { root, violations } = context;
  const manifestFile = relative(root, join(pkg.directory, 'package.json')).split('\\').join('/');
  if (layerOf(pkg.manifest.name.slice('@jini-ai/'.length)) === undefined) {
    violations.push({ rule: 'L0-unlisted-package', file: manifestFile, reason: 'package missing from the approved layer table' });
  }
  for (const name of Object.keys(pkg.manifest.dependencies ?? {})) check({ pkg, spec: name, file: manifestFile }, context);
  for (const name of Object.keys(pkg.manifest.peerDependencies ?? {})) check({ pkg, spec: name, file: manifestFile, declaredPeer: true }, context);

}

function checkSources(pkg: SourcePackage, context: LayerCheckContext): void {
  const { root } = context;
  for (const filename of packageSourceFiles({ directory: pkg.directory })) {
    if (filename.endsWith('.css')) continue;
    const ast = parseSource({ file: filename, source: readFileSync(filename, 'utf8') });
    const file = relative(root, filename).split('\\').join('/');
    const sourcePath = relative(pkg.directory, filename).split('\\').join('/');
    function visit(node: ts.Node): void {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
        && ts.isStringLiteral(node.moduleSpecifier)) check({ pkg, spec: node.moduleSpecifier.text, file, sourcePath }, context);
      // Dynamic and require imports are included so the rule cannot be bypassed by syntax.
      if (isLiteralModuleCall(node)) check({ pkg, spec: node.arguments[0].text, file, sourcePath }, context);
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
}
