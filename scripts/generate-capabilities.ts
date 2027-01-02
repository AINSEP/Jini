import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import type { Capability } from '../packages/devops/src/jini-first/index.js';
import { exportedNames, keyExportNames, parseDoc, publicPackages, relativeOnly, workspaceResolver, type PublicEntry } from './check-capabilities.js';
import type { Violation } from './check-engine-boundaries.js';
import type { PackageManifest } from './lib/package-sources.js';
import { REPO_ROOT } from './lib/walk-imports.js';

const FILE = 'packages/devops/capabilities.json';
const SHARED = new Set(['react', 'react-dom', 'typescript', 'electron', 'zod', 'express', 'undici']);
const PROVIDERS = /\/agent-plugins\/charts-(recharts|echarts)$/;

interface Manifest extends PackageManifest {
  description?: string;
  jini?: {
    optionalPeerEntries?: Record<string, string[]>;
    optionalPeers?: Record<string, string>;
  };
}

function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest;
}

function isMetaResolve(node: ts.Node): node is ts.CallExpression {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && ts.isMetaProperty(node.expression.expression) && node.expression.name.text === 'resolve';
}

/** A package located with `import.meta.resolve('…')` is used without being imported, such as a program to run. */
function resolvedNames(file: string, source: string): string[] {
  if (!source.includes('import.meta.resolve')) return [];
  const names: string[] = [];
  function visit(node: ts.Node): void {
    const [target] = isMetaResolve(node) ? node.arguments : [];
    if (target && ts.isStringLiteralLike(target)) names.push(target.text);
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest));
  return names;
}

function imports(file: string, cache: Map<string, string[]>): string[] {
  const previous = cache.get(file);
  if (previous) return previous;
  const source = readFileSync(file, 'utf8');
  const names = [...ts.preProcessFile(source, true, true).importedFiles.map(item => item.fileName), ...resolvedNames(file, source)];
  cache.set(file, names);
  return names;
}

function dependencies(file: string | undefined, cache: Map<string, string[]>, seen = new Set<string>()): string[] {
  // Public exports with no source (glob/assets) cannot establish package ownership.
  if (!file || seen.has(file) || !/\.[cm]?[jt]sx?$/.test(file)) return [];
  seen.add(file);
  return imports(file, cache).flatMap(name => name.startsWith('.')
    ? dependencies(relativeOnly(file, name), cache, seen)
    : [name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/')]);
}

function dependencyNames(manifest: Manifest): string[] {
  return Object.keys({
    ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies,
    ...manifest.jini?.optionalPeers,
  }).filter(name => !name.startsWith('@jini-ai/') && !SHARED.has(name));
}

function peerEntry(name: string, manifest: Manifest, entry: PublicEntry): boolean {
  return manifest.jini?.optionalPeerEntries?.[name]?.includes(entry.key)
    ?? manifest.jini?.optionalPeers?.[name]?.includes(`import ${entry.specifier}`)
    ?? false;
}

function wraps(entry: PublicEntry, manifest: Manifest, cache: Map<string, string[]>, providers: Set<string>): string[] {
  const provider = PROVIDERS.exec(entry.specifier)?.[1];
  // Chart agent plugins activate the matching published browser provider.
  if (provider && providers.has(provider)) return [provider];
  const used = new Set(dependencies(entry.sourceFile, cache));
  return dependencyNames(manifest).filter(name => {
    // Explicit opt-in routing beats incidental use through a broad barrel.
    if (manifest.jini?.optionalPeerEntries?.[name]) return peerEntry(name, manifest, entry);
    return peerEntry(name, manifest, entry) || used.has(name);
  }).sort();
}

function importLine(specifier: string, file: string | undefined, name: string | undefined, typeOnly: boolean): string {
  if (file?.endsWith('.json')) return `import capability from '${specifier}' with { type: 'json' };`;
  if (name === 'default') return `import capability from '${specifier}';`;
  if (!name) return `import '${specifier}';`;
  return `import ${typeOnly ? 'type ' : ''}{ ${name} } from '${specifier}';`;
}

// Keep previously indexed factories searchable when a new factory becomes the example import.
const additionalIdentifiers = new Map([
  ['@jini-ai/integrations/credentialed-http/tools', ['createCredentialSaveHandlers', 'createSavedTokenTools']],
]);

function capabilityEntry(entry: PublicEntry, context: GenerationContext): Omit<Capability, 'guardPhrases'> {
  const rows = context.rows.get(entry.specifier) ?? [];
  const reviewed = rows.find(row => row.guardKeywords.length);
  const preferred = reviewed ?? rows.find(row => row.text);
  const names = entry.sourceFile ? exportedNames(entry.sourceFile, { resolveSpecifier: context.resolver }) : [];
  const named = preferred?.names.find(name => names.some(item => item.name === name));
  const name = named ?? keyExportNames(names, 1)[0];
  const manifest = context.manifests.get(entry.manifestFile)!;
  const guardSignals = [...new Set(rows.flatMap(row => row.guardSignals))];
  const keywords = [...new Set([entry.specifier.replace('@jini-ai/', ''), ...rows.flatMap(row => row.text ? [row.text, ...row.names] : []), ...keyExportNames(names)])];
  return {
    entryPoint: entry.specifier,
    capability: preferred?.text ?? `${manifest.description ?? manifest.name} (${entry.key})`,
    keywords,
    wraps: [...new Set([...wraps(entry, manifest, context.imports, context.providers),
      ...rows.flatMap(row => row.guardDependencies)])].sort(),
    ...(guardSignals.length ? { guardSignals } : {}),
    // Some JSON targets are written by the build, so their import line must not depend on the file existing.
    importLine: importLine(entry.specifier, entry.sourceFile ?? entry.target, name, names.find(item => item.name === name)?.typeOnly ?? false),
    guardKeywords: reviewed?.guardKeywords ?? [],
    guardIdentifiers: additionalIdentifiers.get(entry.specifier) ?? (name && /^(?:create|use|build|start|register|mount|open|make)[A-Z][a-z]+[A-Z]/.test(name) ? [name] : []),
  };
}

interface GenerationContext {
  rows: Map<string, ReturnType<typeof parseDoc>['descriptions']>;
  manifests: Map<string, Manifest>;
  resolver: ReturnType<typeof workspaceResolver>;
  imports: Map<string, string[]>;
  providers: Set<string>;
}

export function generateCapabilities(repoRoot = REPO_ROOT): string {
  // `plugins/` targets are written by the package build. Reading them would make the manifest, and so
  // its staleness check, differ between a built checkout and a fresh one.
  const packages = publicPackages({ repoRoot }).filter(pkg => !pkg.private).map(pkg => ({ ...pkg,
    entries: pkg.entries.map(entry => /^(\.\/)?plugins\//.test(entry.target ?? '') ? { ...entry, sourceFile: undefined } : entry) }));
  const manifests = new Map(packages.map(pkg => [pkg.manifestFile, readManifest(join(repoRoot, pkg.manifestFile))]));
  const descriptions = ['CAPABILITIES.md', 'CAPABILITIES-INDEX.md'].flatMap(file =>
    parseDoc(readFileSync(join(repoRoot, file), 'utf8')).descriptions);
  const rows: GenerationContext['rows'] = new Map();
  for (const description of descriptions) {
    const existing = rows.get(description.specifier);
    // Descriptions are ordered by the guide, so retain append order within each entry.
    if (existing) existing.push(description);
    else rows.set(description.specifier, [description]);
  }
  const providerPackage = manifests.get(join('packages', 'provider-plugins', 'package.json'));
  const context: GenerationContext = {
    rows, manifests, resolver: workspaceResolver(packages),
    imports: new Map(),
    // Browser provider bundles embed their chart engines at build time.
    providers: new Set(Object.keys({ ...providerPackage?.dependencies, ...providerPackage?.devDependencies })),
  };
  const entries = packages.flatMap(pkg => pkg.entries).filter(entry => !entry.specifier.includes('*'))
    .map(entry => capabilityEntry(entry, context)).sort((a, b) => a.entryPoint < b.entryPoint ? -1 : 1);
  // One row per line, each decided by its own entry, so changes to different exports merge cleanly.
  return '[\n' + entries.map(entry => '  ' + JSON.stringify(entry)).join(',\n') + '\n]\n';
}

export function checkCapabilityManifest(repoRoot: string): Violation[] {
  const file = join(repoRoot, FILE);
  if (existsSync(file) && readFileSync(file, 'utf8') === generateCapabilities(repoRoot)) return [];
  return [{ rule: 'CAP-manifest-stale', file: FILE, reason: 'Run node --import tsx scripts/generate-capabilities.ts and commit the generated manifest.' }];
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  writeFileSync(join(REPO_ROOT, FILE), generateCapabilities());
}
