/** R16 keeps query-builder imports on the persistence side of repository ports. */
import { existsSync, readdirSync, readFileSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { runtimeImportReferences } from '../packages/devops/src/packaging/electron/typescript.js';
import type { Violation } from './check-engine-boundaries.js';
import { debtAtBase } from './lib/debt-base.mjs';
import { moveKyselyDebt } from './lib/debt-moves.mjs';
import { workspacePackageGlobs } from './lib/pack-jini-packages.js';

const RULE = 'R16-kysely-isolation';
const DEBT_PATH = 'scripts/kysely-isolation-debt.json';
const TOOLING_ROOTS = ['foundry', 'scripts', 'development'];
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_PATH = /(?:^|\/)(?:__tests__|__fixtures__|__mocks__|tests?|fixtures)\/|\.(?:test|spec|typecheck)\.[^.]+$/;
const GENERATED_OR_DEPENDENCY = new Set(['.git', 'dist', 'node_modules', '.next', 'coverage']);

function exempt(file: string): boolean {
  // Chat's store split has a separate decision and inventory in CODEX-REPORT.md.
  return file.startsWith('packages/chat/') || file.startsWith('packages/db/')
    || file.split('/').slice(0, -1).includes('sql') || TEST_PATH.test(file);
}

function isKysely(specifier: string): boolean {
  return specifier === 'kysely' || specifier.startsWith('kysely/');
}

function moduleRequireSpecifier(node: ts.Node): ts.Expression | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const call = node.expression;
  if (!ts.isPropertyAccessExpression(call) && !ts.isElementAccessExpression(call)) return undefined;
  if (!ts.isIdentifier(call.expression) || call.expression.text !== 'module') return undefined;
  const property = ts.isPropertyAccessExpression(call) ? call.name
    : ts.isStringLiteralLike(call.argumentExpression) ? call.argumentExpression : undefined;
  return property?.text === 'require' ? node.arguments[0] : undefined;
}

function supplementalImportLines({ tree }: { tree: ts.SourceFile }): number[] {
  const lines: number[] = [];
  function visit(node: ts.Node): void {
    const specifier = ts.isJSDocImportTag(node) ? node.moduleSpecifier
      : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal : moduleRequireSpecifier(node);
    if (specifier && ts.isStringLiteralLike(specifier) && isKysely(specifier.text)) {
      lines.push(tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1);
    }
    // JavaScript adapter declarations can reference a package from a JSDoc import type.
    for (const doc of ts.getJSDocCommentsAndTags(node)) {
      if (ts.isJSDoc(doc) && doc.parent === node) ts.forEachChild(doc, visit);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return lines;
}

export function inspectKyselyImports({ file, source }: { file: string; source: string }): number[] {
  if (exempt(file)) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const imports = runtimeImportReferences({ compiler: ts, file, source }, { tree });
  return [...imports.filter(ref => isKysely(ref.specifier)).map(ref => ref.line), ...supplementalImportLines({ tree })]
    .sort((a, b) => a - b);
}

function scanDirectory(
  { entry, file }: { entry: Dirent; file: string },
  { roots }: { roots?: ReadonlySet<string> } = {},
): boolean {
  return (roots?.has(entry.name) ?? true) && !GENERATED_OR_DEPENDENCY.has(entry.name) && !exempt(`${file}/`);
}

function* sourcePaths(
  { repoRoot, directory }: { repoRoot: string; directory: string },
  options: { roots?: ReadonlySet<string> } = {},
): Generator<string> {
  const path = join(repoRoot, directory);
  if (!existsSync(path)) return;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isFile() && SOURCE_FILE.test(file) && !exempt(file)) yield file;
    if (entry.isDirectory() && scanDirectory({ entry, file }, options)) yield* sourcePaths({ repoRoot, directory: file });
  }
}

/** Compare counts per file so removing an import frees no allowance in another file. */
export function diffKyselyDebt(
  { current, debt }: { current: ReadonlyMap<string, readonly number[]>; debt: Readonly<Record<string, number>> },
): Violation[] {
  const violations: Violation[] = [];
  for (const [file, lines] of current) {
    const allowed = Object.hasOwn(debt, file) ? debt[file]! : 0;
    if (lines.length > allowed) violations.push({ rule: RULE, file,
      reason: `Kysely imports at line(s) ${lines.join(', ')}. Move them to the feature's sql/ adapter.` });
  }
  for (const [file, allowed] of Object.entries(debt)) {
    const count = current.get(file)?.length ?? 0;
    if (!Number.isSafeInteger(allowed) || allowed < 1 || count < allowed) violations.push({
      rule: RULE, file, reason: `Stale or invalid debt count. Set it to ${count} in ${DEBT_PATH}, or delete the row when zero.`,
    });
  }
  return violations;
}

function collectKyselyImports({ repoRoot }: { repoRoot: string }): Map<string, readonly number[]> {
  // Scan the whole top-level family for each workspace entry, including sources beside src/.
  const roots = new Set([...TOOLING_ROOTS, ...workspacePackageGlobs({ workspaceRoot: repoRoot }).map(glob => glob.split('/')[0]!)]);
  const current = new Map<string, readonly number[]>();
  for (const file of sourcePaths({ repoRoot, directory: '' }, { roots })) {
    const source = readFileSync(join(repoRoot, file), 'utf8');
    // The escape check also admits source with an escaped spelling of the module specifier.
    if (!source.includes('kysely') && !/\\[ux]/.test(source)) continue;
    const lines = inspectKyselyImports({ file, source });
    if (lines.length) current.set(file, lines);
  }
  return current;
}

export function debtGrowth({ debt, base }: { debt: Record<string, number>; base: Readonly<Record<string, number>> }): Violation[] {
  const trusted = moveKyselyDebt(base);
  return Object.entries(debt).flatMap(([file, count]) => {
    const allowed = Object.hasOwn(trusted, file) ? trusted[file]! : 0;
    if (count <= allowed) return [];
    return [{ rule: RULE, file,
      reason: `Allowance in ${DEBT_PATH} grew from ${allowed} to ${count} against the trusted base.` }];
  });
}

export function checkKyselyIsolation(
  { repoRoot }: { repoRoot: string },
  options: { baseRef?: string; firstCommit?: string } = {},
): Violation[] {
  const debt = JSON.parse(readFileSync(join(repoRoot, DEBT_PATH), 'utf8')) as Record<string, number>;
  const base = debtAtBase({ root: repoRoot, file: DEBT_PATH }, {
    ...options,
    // The rollout's PR base has no debt file. Derive its ceiling from the same files at that commit.
    whenMissing: read => Object.fromEntries(Object.keys(debt).map(file => [
      file, inspectKyselyImports({ file, source: read(file) ?? '' }).length,
    ])),
  }) as Record<string, number>;
  const current = collectKyselyImports({ repoRoot });
  return [...diffKyselyDebt({ current, debt }), ...debtGrowth({ debt, base })];
}
