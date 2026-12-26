/** R17. New registries compose the frozen registry. Tools depend on ports, never adapters.
 * Inspect syntax only, including JS, tests, type imports and lazy imports. Keep debt per
 * declaration/specifier so removing one violation cannot pay for another in the same file.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { runtimeImportReferences } from '../packages/devops/src/packaging/electron/typescript.js';
import type { Violation } from './check-engine-boundaries.js';
import { debtAtBase } from './lib/debt-base.mjs';
import { isMainModule } from './lib/is-main-module.js';
import { listSourceFiles, REPO_ROOT } from './lib/walk-imports.js';

const RULE = 'R17-module-contract';
const BASELINE = 'scripts/module-contract-baseline.json';
const CORE = 'packages/core/src/provider-registry.ts';

function registryName(node: ts.Node): string | undefined {
  // A string value describes a member (e.g. its expected type); it cannot be a factory or a registry.
  if (ts.isPropertyAssignment(node) && ts.isStringLiteralLike(node.initializer)) return undefined;
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    const name = node.name?.text;
    return name?.endsWith('Registry') ? name : undefined;
  }
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body
    || (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) && node.initializer) {
    const name = node.name;
    if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) && /^create.*Registry$/.test(name.text)) return name.text;
    if (name && ts.isIdentifier(name) && 'initializer' in node && node.initializer
      && ts.isClassExpression(node.initializer) && !node.initializer.name && name.text.endsWith('Registry')) return name.text;
  }
  return undefined;
}

function registryFactories(tree: ts.SourceFile): Set<string> {
  const names = new Set(['createProviderRegistry']);
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const binding of bindings.elements) {
      if (binding.propertyName?.text === 'createProviderRegistry') names.add(binding.name.text);
    }
  }
  return names;
}

function composes(node: ts.Node, factories: ReadonlySet<string>): boolean {
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (ts.isIdentifier(callee) && factories.has(callee.text)) return true;
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'createProviderRegistry') return true;
  }
  return ts.forEachChild(node, child => composes(child, factories) || undefined) === true;
}

export function inspectModuleContract({ file, source }: { file: string; source: string }): string[] {
  const tool = file.includes('/tools/');
  if (file === CORE || (!tool && !/Registry|\\u/.test(source))) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const factories = registryFactories(tree);
  const hits: string[] = [];
  function inspectImport(specifier: string): void {
    if (/(^|\/)adapters(?:\/|$)/.test(specifier)) hits.push(`${file}#adapter ${specifier}`);
  }
  if (tool) {
    for (const ref of runtimeImportReferences({ compiler: ts, file, source }, { tree })) inspectImport(ref.specifier);
  }
  function visit(node: ts.Node): void {
    const name = registryName(node);
    if (name && !composes(node, factories)) hits.push(`${file}#registry ${name}`);
    if (tool && ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteralLike(node.argument.literal)) inspectImport(node.argument.literal.text);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return hits;
}

function inventory(repoRoot: string): string[] {
  // Git's ignore rules exclude versioned bundles such as provider-plugins/plugins/ while
  // keeping tracked files and new source that developers have yet to stage.
  const sourceFiles = new Set(execFileSync('git', [
    'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'packages',
  ], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\0'));
  const hits: string[] = [];
  for (const path of listSourceFiles({ dir: join(repoRoot, 'packages') }, { includeJavaScript: true })) {
    const file = relative(repoRoot, path).split('\\').join('/');
    if (!sourceFiles.has(file)) continue;
    hits.push(...inspectModuleContract({ file, source: readFileSync(path, 'utf8') }));
  }
  return hits.sort();
}

function baseline(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(row => typeof row !== 'string' || !/^packages\/[^#]+#(registry|adapter) .+/.test(row))) {
    throw new Error(`Invalid ${BASELINE}`);
  }
  return value;
}

/** Multiset subtraction also catches duplicate declarations of a previously exempt name. */
function compare(rows: string[], allowed: string[]): { matched: string[]; extra: string[] } {
  const remaining = new Map<string, number>();
  for (const key of allowed) remaining.set(key, (remaining.get(key) ?? 0) + 1);
  const matched: string[] = [];
  const extra: string[] = [];
  for (const key of rows) {
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      remaining.set(key, count - 1);
      matched.push(key);
    } else extra.push(key);
  }
  return { matched, extra };
}

function violations(rows: string[], message: string): Violation[] {
  return rows.map(key => ({
    rule: RULE, file: key.slice(0, key.indexOf('#')), reason: `${message} ${key.slice(key.indexOf('#') + 1)}`,
  }));
}

export function checkModuleContract(
  { repoRoot }: { repoRoot: string } = { repoRoot: REPO_ROOT },
  options: { baseRef?: string; firstCommit?: string } = {},
): Violation[] {
  const debt = baseline(JSON.parse(readFileSync(join(repoRoot, BASELINE), 'utf8')));
  const base = baseline(debtAtBase({ root: repoRoot, file: BASELINE }, {
    baseRef: process.env.KYSELY_ISOLATION_BASE_REF || 'HEAD',
    firstCommit: process.env.KYSELY_ISOLATION_FIRST_PUSH_COMMIT || '',
    ...options,
    // For first adoption, check each proposed exception against the original source.
    whenMissing: read => [...new Set(debt.map(row => row.slice(0, row.indexOf('#'))))]
      .flatMap(file => inspectModuleContract({ file, source: read(file) ?? '' })),
  }));
  const current = inventory(repoRoot);
  const { matched, extra: added } = compare(current, debt);
  const { matched: reported } = compare(matched, base);
  if (reported.length) console.info(`[guard] ${RULE} existing (${reported.length}) from ${BASELINE}:\n  ${reported.join('\n  ')}`);
  return [
    ...violations(added, 'Compose createProviderRegistry or move adapter imports out of tools:'),
    ...violations(compare(debt, current).extra, `Remove stale row from ${BASELINE}:`),
    ...violations(compare(debt, base).extra, `Cannot grow ${BASELINE} against the trusted base:`),
  ];
}

if (isMainModule({ moduleUrl: import.meta.url, entryPath: process.argv[1] })) {
  const violations = checkModuleContract();
  for (const item of violations) console.error(`[guard] ${item.rule} ${item.file}: ${item.reason}`);
  if (violations.length) process.exitCode = 1;
  else console.log('[guard] module contract ok');
}
