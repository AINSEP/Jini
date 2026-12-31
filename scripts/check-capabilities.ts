/**
 * CAP — CAPABILITIES.md covers every public entry point. Both files document its exports.
 *
 * CAPABILITIES.md is the file app sessions read to find out what Jini already provides. When it
 * goes stale, apps rebuild what Jini has: one consumer wrote its own model picker (hiding free models)
 * because the agent-runtime rows never mentioned `createNativeAgentRuntime` or `./model-selection`.
 * Nothing failed when those exports shipped without a row, so the file drifted for months. This
 * check makes that drift a guard failure.
 *
 * ## Rules
 *
 * - **CAP-package-missing**: the guide never names a public `@jini-ai/*` package.
 * - **CAP-subpath-missing**: a public entry has no Entry point or Prefix / Subpaths row in the guide.
 * - **CAP-index-subpath-missing**: a public entry has no Key exports table row in the full export index.
 *   Wildcard keys such as `./styles/*` must appear literally.
 * - **CAP-export-missing**: neither file lists a public name for its entry in Key exports or Use.
 * - **CAP-unknown-package** / **CAP-unknown-subpath**: either file names a package or subpath that
 *   does not exist. A concrete path under a wildcard key (`@jini-ai/ui/styles/file-tree.css`) exists.
 *   Placeholders written with `<…>` (`@jini-ai/agent-plugins/<id>`) are prose, not specifiers.
 * - **CAP-stale-export**: in a table whose header has a `Key exports` or `Use` column, a row whose
 *   entry cell names exactly one entry lists an identifier that entry's source does not export.
 *   This is what caught `agentHandle`, `parseQuestionForm` and `createObservabilityPort` still being
 *   advertised after they were removed.
 *
 * Export names are read syntactically from the entry's source (the `dist/` target mapped back to
 * `src/`), following relative and `@jini-ai/*` `export *` chains. An entry whose source cannot be
 * found, or that is CSS/JSON, is only coverage-checked.
 *
 * `--suggest` prints an index row for each path missing from either file, with exports and runtime read
 * from source. Import observations in the index are maintained separately.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import type { Violation } from './check-engine-boundaries.js';
import { sourcePackages, type PackageManifest } from './lib/package-sources.js';
import { REPO_ROOT } from './lib/walk-imports.js';

const DOC = 'CAPABILITIES.md';
const INDEX = 'CAPABILITIES-INDEX.md';

interface Manifest extends PackageManifest {
  jini?: { runtime?: string; entries?: Record<string, string> };
}
export interface PublicEntry {
  packageName: string;
  /** Manifest path relative to the repo root, for error messages. */
  manifestFile: string;
  /** The `exports` key, e.g. `.` or `./model-selection`. */
  key: string;
  /** The import specifier, e.g. `@jini-ai/agent-runtime/model-selection`. */
  specifier: string;
  sourceFile: string | undefined;
  /** The runtime export target as the manifest writes it, whether or not the file exists yet. */
  target?: string | undefined;
  runtime: string | undefined;
}
export interface PackageInfo { name: string; manifestFile: string; private: boolean; entries: PublicEntry[] }
export interface ExportedName { name: string; typeOnly: boolean }

function specifierOf(name: string, key: string): string {
  return key === '.' ? name : `${name}/${key.replace(/^\.\//, '')}`;
}

/** The first runtime target; `types` last because a `.d.ts` maps to the same source. */
function exportTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(exportTarget).find(Boolean);
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  for (const condition of ['source', 'import', 'node', 'browser', 'default', 'require', 'types']) {
    const target = record[condition] === undefined ? undefined : exportTarget(record[condition]);
    if (target) return target;
  }
  return undefined;
}

function firstFile(candidates: string[]): string | undefined {
  return candidates.find(file => existsSync(file) && statSync(file).isFile());
}

function moduleCandidates(base: string): string[] {
  return ['.ts', '.tsx', '.mts', '/index.ts', '/index.tsx', '.mjs', '.js', ''].map(suffix => base + suffix);
}

function sourceForTarget(directory: string, target: string): string | undefined {
  if (target.includes('*')) return undefined;
  const relativeTarget = target.replace(/^\.\//, '');
  if (/\.(?:css|json)$/.test(relativeTarget)) {
    return firstFile([join(directory, relativeTarget), join(directory, relativeTarget.replace(/^dist\//, 'src/'))]);
  }
  const stem = relativeTarget.replace(/^dist\//, 'src/').replace(/\.d\.ts$/, '').replace(/\.[cm]?jsx?$/, '');
  return firstFile(moduleCandidates(join(directory, stem)));
}

export function publicPackages({ repoRoot = REPO_ROOT }: { repoRoot?: string } = {}): PackageInfo[] {
  return sourcePackages({ packagesDir: join(repoRoot, 'packages') }).map(({ directory, manifest }) => {
    const pkg = manifest as Manifest;
    const manifestFile = relative(repoRoot, join(directory, 'package.json'));
    const entries = Object.entries(pkg.exports ?? {}).map(([key, value]): PublicEntry => {
      const target = exportTarget(value);
      return {
        packageName: pkg.name, manifestFile, key, specifier: specifierOf(pkg.name, key),
        sourceFile: target ? sourceForTarget(directory, target) : undefined,
        target,
        runtime: pkg.jini?.entries?.[key] ?? pkg.jini?.runtime,
      };
    });
    return { name: pkg.name, manifestFile, private: pkg.private === true, entries };
  });
}

// ---------------------------------------------------------------------------------------------
// Export names, read from source.

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some(modifier => modifier.kind === kind);
}

function declarationNames(statement: ts.Statement): ExportedName[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations
      .flatMap(declaration => ts.isIdentifier(declaration.name) ? [{ name: declaration.name.text, typeOnly: false }] : []);
  }
  if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) return [{ name: statement.name.text, typeOnly: true }];
  const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    return [{ name: isDefault ? 'default' : statement.name?.text ?? 'default', typeOnly: false }];
  }
  if (ts.isEnumDeclaration(statement) || (ts.isModuleDeclaration(statement) && ts.isIdentifier(statement.name))) {
    return [{ name: (statement.name as ts.Identifier).text, typeOnly: false }];
  }
  return [];
}

export type ResolveSpecifier = (fromFile: string, specifier: string) => string | undefined;

function exportDeclarationNames(
  statement: ts.ExportDeclaration,
  context: { file: string; resolveSpecifier: ResolveSpecifier; seen: Set<string> },
): ExportedName[] {
  const clause = statement.exportClause;
  if (clause && ts.isNamedExports(clause)) {
    return clause.elements.map(element => ({ name: element.name.text, typeOnly: statement.isTypeOnly || element.isTypeOnly }));
  }
  if (clause && ts.isNamespaceExport(clause)) return [{ name: clause.name.text, typeOnly: statement.isTypeOnly }];
  if (!statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
  const target = context.resolveSpecifier(context.file, statement.moduleSpecifier.text);
  if (!target) return [];
  return readExportedNames(target, context)
    .filter(entry => entry.name !== 'default') // export * never forwards the default.
    .map(entry => ({ name: entry.name, typeOnly: entry.typeOnly || statement.isTypeOnly }));
}

function readExportedNames(file: string, context: { resolveSpecifier: ResolveSpecifier; seen: Set<string> }): ExportedName[] {
  if (context.seen.has(file) || !/\.(?:[cm]?[jt]sx?)$/.test(file)) return [];
  context.seen.add(file);
  const kind = /\.[cm]?jsx?$/.test(file) ? ts.ScriptKind.JS : file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, kind);
  const names: ExportedName[] = [];
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) names.push(...exportDeclarationNames(statement, { ...context, file }));
    else if (ts.isExportAssignment(statement)) names.push({ name: 'default', typeOnly: false });
    else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) names.push(...declarationNames(statement));
  }
  return [...new Map(names.map(entry => [entry.name, entry])).values()];
}

/** Every name a module exports, following relative and `@jini-ai/*` re-export chains. */
export function exportedNames(file: string, { resolveSpecifier = relativeOnly }: { resolveSpecifier?: ResolveSpecifier } = {}): ExportedName[] {
  return readExportedNames(file, { resolveSpecifier, seen: new Set() });
}

export function relativeOnly(fromFile: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  return firstFile(moduleCandidates(resolve(dirname(fromFile), specifier).replace(/\.[cm]?jsx?$/, '')));
}

export function workspaceResolver(packages: PackageInfo[]): ResolveSpecifier {
  const sources = new Map(packages.flatMap(pkg => pkg.entries.map(entry => [entry.specifier, entry.sourceFile] as const)));
  return (fromFile, specifier) => relativeOnly(fromFile, specifier) ?? sources.get(specifier);
}

// ---------------------------------------------------------------------------------------------
// The document.

export interface DocToken { specifier: string; line: number }
export interface DocRow {
  line: number;
  entryTokens: string[];
  keyIdentifiers: string[];
  isExportListing: boolean;
}

const TOKEN = /`(@jini-ai\/[^`\s]+)/g;

function isPlaceholder(specifier: string): boolean {
  return /[<>]/.test(specifier) || specifier.split('/')[1]!.includes('*');
}

function tokensIn(text: string): string[] {
  return [...text.matchAll(TOKEN)].map(match => match[1]!.replace(/[.,;:)]+$/, '')).filter(token => !isPlaceholder(token));
}

/** Leading identifier of each code span: `createNativeAgentRuntime().detectAgents` checks `createNativeAgentRuntime`. */
function identifiersIn(text: string): string[] {
  return [...text.matchAll(/`([A-Za-z_$][\w$]*)(?=[`(.])/g)].map(match => match[1]!);
}

function splitRow(line: string): string[] {
  return line.replace(/^\|/, '').replace(/\|\s*$/, '').split(/(?<!\\)\|/).map(cell => cell.trim());
}

/** Under a package heading, each leaf shares the row's prefix. A dot means no prefix. */
function compactEntries(packageName: string, cells: string[]): string[] {
  const prefix = cells[0]!.replaceAll('`', '');
  const root = prefix === '.' ? packageName : `${packageName}/${prefix}`;
  return (cells[1] ?? '').replaceAll('`', '').split(/\s+/).filter(Boolean).map(path => `${root}/${path}`);
}

interface DocDescription {
  specifier: string;
  text: string;
  names: string[];
  guardKeywords: string[];
  guardDependencies: string[];
  guardSignals: string[];
}

export function parseDoc(text: string): { tokens: DocToken[]; rows: DocRow[]; descriptions: DocDescription[] } {
  const tokens: DocToken[] = [];
  const rows: DocRow[] = [];
  const descriptions: DocDescription[] = [];
  let packageName: string | undefined;
  let header: string[] | undefined;
  text.split('\n').forEach((line, index) => {
    const addTokens = (names: string[]) => tokens.push(...names.map(specifier => ({ specifier, line: index + 1 })));
    if (line.startsWith('## ')) packageName = tokensIn(line)[0];
    if (!line.startsWith('|')) { header = undefined; addTokens(tokensIn(line)); return; }
    if (/^\|[\s|:-]+\|?\s*$/.test(line)) return;
    const cells = splitRow(line);
    if (packageName && header?.[0] === 'Prefix' && header[1] === 'Subpaths') {
      const entryTokens = compactEntries(packageName, cells);
      addTokens(entryTokens);
      rows.push({ line: index + 1, entryTokens, keyIdentifiers: [], isExportListing: false });
      return;
    }
    addTokens(tokensIn(line));
    if (!header) { header = cells; return; }
    const keyColumn = header.findIndex(cell => /^(?:Key exports|Use$)/.test(cell));
    const entryColumn = header.findIndex(cell => cell.startsWith('Entry') || cell === 'Import');
    rows.push({
      line: index + 1,
      entryTokens: tokensIn(cells[entryColumn] ?? ''),
      keyIdentifiers: identifiersIn(cells[keyColumn] ?? ''),
      isExportListing: header[keyColumn]?.startsWith('Key exports') ?? false,
    });
    const description = describeRow(header, cells, rows.at(-1)!);
    if (description) descriptions.push(description);
  });
  return { tokens, rows, descriptions };
}

function guardColumn(header: string[], cells: string[], key: string): string[] {
  return (cells[header.indexOf(key)] ?? '').replaceAll('`', '').split(',').map(value => value.trim()).filter(Boolean);
}

function describeRow(header: string[], cells: string[], row: DocRow): DocDescription | undefined {
  const specifier = row.entryTokens[0];
  // Grouped rows describe collections and cannot assign intent to a single entry.
  if (!specifier || row.entryTokens.length !== 1) return undefined;
  const column = header.findIndex(cell => /^(?:I want to|Capabilit|Description|Purpose|What it|What you|Provides)/i.test(cell));
  return {
    specifier,
    text: cells[column] ?? '',
    names: row.keyIdentifiers,
    guardDependencies: guardColumn(header, cells, 'Guard dependencies'),
    guardSignals: guardColumn(header, cells, 'Guard signals'),
    guardKeywords: (cells[header.indexOf('Guard keywords')] ?? '').split(',').map(word => word.trim()).filter(Boolean),
  };
}

// ---------------------------------------------------------------------------------------------
// The check.

function wildcardMatches(key: string, subpath: string): boolean {
  if (!key.includes('*')) return false;
  const [prefix, suffix] = key.split('*') as [string, string];
  return subpath.length > prefix.length + suffix.length - 1 && subpath.startsWith(prefix) && subpath.endsWith(suffix);
}

function packageOf(specifier: string): string {
  return specifier.split('/').slice(0, 2).join('/');
}

type CapabilityDoc = ReturnType<typeof parseDoc> & { file: string };

function unknownTokenViolations(doc: CapabilityDoc, packages: Map<string, PackageInfo>): Violation[] {
  const violations: Violation[] = [];
  const reported = new Set<string>();
  const rowEntries = new Set(doc.rows.flatMap(row => row.entryTokens));
  for (const { specifier, line } of doc.tokens) {
    if (reported.has(specifier)) continue;
    const pkg = packages.get(packageOf(specifier));
    const file = `${doc.file}:${line}`;
    if (!pkg) {
      reported.add(specifier);
      violations.push({ rule: 'CAP-unknown-package', file, reason: `\`${specifier}\` names package ${packageOf(specifier)}, which is not a package under packages/. Remove the row or correct the package name.` });
      continue;
    }
    const key = specifier === pkg.name ? '.' : `./${specifier.slice(pkg.name.length + 1)}`;
    // Package headings can name packages that expose only subpaths. Import rows need a real root.
    if (key === '.' && !rowEntries.has(specifier)) continue;
    if (pkg.entries.some(entry => entry.key === key || wildcardMatches(entry.key, key))) continue;
    reported.add(specifier);
    violations.push({ rule: 'CAP-unknown-subpath', file, reason: `\`${specifier}\` is not an export of ${pkg.name}: ${pkg.manifestFile} has no "${key}" key in "exports". Remove the row, or rename it to the subpath that replaced it.` });
  }
  return violations;
}

function missingPackageViolations(packages: PackageInfo[], guide: CapabilityDoc): Violation[] {
  const named = new Set(guide.tokens.map(token => token.specifier));
  const violations: Violation[] = [];
  for (const pkg of packages.filter(candidate => !candidate.private)) {
    if (!named.has(pkg.name) && !pkg.entries.some(entry => named.has(entry.specifier))) {
      violations.push({ rule: 'CAP-package-missing', file: pkg.manifestFile, reason: `${pkg.name} is a public package but ${DOC} never names it. Add a section with a row per export, or set "private": true if it is internal.` });
    }
  }
  return violations;
}

function missingSubpathViolations(packages: PackageInfo[], doc: CapabilityDoc): Violation[] {
  const isIndex = doc.file === INDEX;
  // A task lookup in the index cannot stand in for its detailed export listing.
  const rows = isIndex ? doc.rows.filter(row => row.isExportListing) : doc.rows;
  const rowEntries = new Set(rows.flatMap(row => row.entryTokens));
  const rule = isIndex ? 'CAP-index-subpath-missing' : 'CAP-subpath-missing';
  return packages.filter(pkg => !pkg.private)
    .flatMap(pkg => pkg.entries.filter(entry => !rowEntries.has(entry.specifier)))
    .map(entry => ({
      rule,
      file: entry.manifestFile,
      reason: `${entry.packageName} exports "${entry.key}" but no ${doc.file} table row names \`${entry.specifier}\`. Add a row in ${doc.file}. Run \`node --import tsx scripts/check-capabilities.ts --suggest\` for the index row.`,
    }));
}

interface Listing { name: string; file: string }

/** Only attribute identifiers to unambiguous rows, even when several rows describe one barrel. */
function listingsByEntry(docs: CapabilityDoc[]): Map<string, Listing[]> {
  const listings = new Map<string, Listing[]>();
  for (const doc of docs) {
    for (const row of doc.rows) {
      for (const specifier of row.entryTokens) {
        const names = listings.get(specifier) ?? [];
        if (row.entryTokens.length === 1) {
          for (const name of row.keyIdentifiers) names.push({ file: `${doc.file}:${row.line}`, name });
        }
        listings.set(specifier, names);
      }
    }
  }
  return listings;
}

function exportViolations(docs: CapabilityDoc[], packages: PackageInfo[], resolveSpecifier: ResolveSpecifier): Violation[] {
  const listings = listingsByEntry(docs);
  const cache = new Map<string, Set<string>>();
  const violations: Violation[] = [];
  for (const pkg of packages) {
    for (const entry of pkg.entries) {
      const { specifier, sourceFile } = entry;
      const listed = listings.get(specifier);
      // Missing rows are reported by missingSubpathViolations.
      if (!sourceFile || !listed || /\.(?:css|json)$/.test(sourceFile)) continue;
      if (!cache.has(sourceFile)) {
        cache.set(sourceFile, new Set(exportedNames(sourceFile, { resolveSpecifier }).map(item => item.name)));
      }
      const names = cache.get(sourceFile)!;
      for (const { name, file } of listed.filter(item => !names.has(item.name))) {
        violations.push({ rule: 'CAP-stale-export', file, reason: `\`${name}\` is listed for \`${specifier}\`, but that entry (${sourceFile.replace(/^.*?packages\//, 'packages/')}) does not export it. Replace it with a name the entry exports, or remove it.` });
      }
      const documented = new Set(listed.map(item => item.name));
      const missing = [...names].filter(name => !documented.has(name));
      if (!pkg.private && missing.length) {
        violations.push({
          rule: 'CAP-export-missing', file: entry.manifestFile,
          reason: `Add these undocumented exports of \`${specifier}\` to ${INDEX}: ${missing.map(name => `\`${name}\``).join(', ')}`,
        });
      }
    }
  }
  return violations;
}

export function checkCapabilities({ repoRoot = REPO_ROOT, docText }: { repoRoot?: string; docText?: string } = {}): Violation[] {
  const docs: CapabilityDoc[] = [];
  for (const file of [DOC, INDEX]) {
    const path = join(repoRoot, file);
    const override = file === DOC ? docText : undefined;
    if (override === undefined && !existsSync(path)) {
      return [{ rule: 'CAP-doc-missing', file, reason: `${file} is missing at the repo root. Restore it to check capability coverage.` }];
    }
    docs.push({ file, ...parseDoc(override ?? readFileSync(path, 'utf8')) });
  }
  const packages = publicPackages({ repoRoot });
  const byName = new Map(packages.map(pkg => [pkg.name, pkg]));
  const resolveSpecifier = workspaceResolver(packages);
  return [
    ...missingPackageViolations(packages, docs[0]!),
    ...docs.flatMap(doc => missingSubpathViolations(packages, doc)),
    ...docs.flatMap(doc => unknownTokenViolations(doc, byName)),
    ...exportViolations(docs, packages, resolveSpecifier),
  ];
}

// ---------------------------------------------------------------------------------------------
// --suggest: ready rows for missing subpaths.

const VERB = /^(?:create|define|bind|build|mount|register|run|use|make|open|start|resolve|read|parse|validate|apply)[A-Z]/;

/** Up to `limit` names, factories first, then functions/components, then constants, then types. */
export function keyExportNames(names: ExportedName[], limit = 3): string[] {
  const rank = ({ name, typeOnly }: ExportedName): number => {
    if (typeOnly) return 4;
    if (VERB.test(name)) return 0;
    if (/^[A-Z0-9_]+$/.test(name)) return 3;
    return /^[a-z]/.test(name) ? 1 : 2;
  };
  return names.map((name, index) => ({ name, index })).filter(({ name }) => name.name !== 'default' || names.length === 1)
    .sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index).slice(0, limit).map(({ name }) => name.name);
}

export function suggestRow(entry: PublicEntry, resolveSpecifier: ResolveSpecifier = relativeOnly): string {
  const isAsset = !entry.sourceFile || /\.(?:css|json)$/.test(entry.sourceFile);
  const all = isAsset ? [] : exportedNames(entry.sourceFile!, { resolveSpecifier });
  const names = [...new Set([...keyExportNames(all), ...all.map(item => item.name)])];
  const keyCell = isAsset ? (entry.key.includes('*') ? 'files under this path' : 'asset') : names.map(name => `\`${name}\``).join(', ') || 'side-effect module';
  return `| \`${entry.specifier}\` | ${keyCell} | ${entry.runtime ?? ''} | unscanned |`;
}

function suggest(repoRoot: string): void {
  const packages = publicPackages({ repoRoot });
  const missing = new Set(checkCapabilities({ repoRoot }).filter(v => v.rule === 'CAP-subpath-missing' || v.rule === 'CAP-index-subpath-missing')
    .map(v => /no .* table row names `([^`]+)`/.exec(v.reason)?.[1]));
  const resolver = workspaceResolver(packages);
  for (const entry of packages.flatMap(pkg => pkg.entries).filter(candidate => missing.has(candidate.specifier))) {
    console.log(suggestRow(entry, resolver));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.dirname, 'check-capabilities.ts')) {
  if (process.argv.includes('--suggest')) suggest(REPO_ROOT);
  else {
    const violations = checkCapabilities();
    for (const violation of violations) console.error(`[capabilities] ${violation.rule} ${violation.file}: ${violation.reason}`);
    console.log(violations.length ? `${violations.length} capability index violation(s).` : '[capabilities] ok');
    process.exitCode = violations.length ? 1 : 0;
  }
}
