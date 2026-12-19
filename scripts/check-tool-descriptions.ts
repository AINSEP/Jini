/** Source-only check for in-tree catalog definitions and inline registry descriptors. */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { checkToolDescription } from '../packages/core/src/tool-description.js';
import type { Violation } from './check-engine-boundaries.js';
import { debtAtBase } from './lib/debt-base.mjs';
import { listSourceFiles } from './lib/walk-imports.js';

const RULE = 'tool-description';
const DEBT_FILE = 'scripts/tool-description-debt.json';
const TEST_SOURCE = /(?:^|\/)(?:__tests__|__fixtures__|__mocks__|tests?|fixtures)\/|\.(?:test|spec|typecheck)\.[^.]+$/;

type DeclarationIssues = readonly [tool: string, issues: readonly string[]];
type Debt = Readonly<Record<string, readonly DeclarationIssues[]>>;

function propertyName(name: ts.PropertyName | undefined): string | undefined {
  if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) return name.text;
  return undefined;
}

function propertiesOf(node: ts.ObjectLiteralExpression): Map<string, ts.Expression> {
  const properties = new Map<string, ts.Expression>();
  for (const property of node.properties) {
    if (ts.isShorthandPropertyAssignment(property)) properties.set(property.name.text, property.name);
    if (!ts.isPropertyAssignment(property)) continue;
    const name = propertyName(property.name);
    if (name !== undefined) properties.set(name, property.initializer);
  }
  return properties;
}

function isInlineRegistration(node: ts.ObjectLiteralExpression): boolean {
  const property = node.parent;
  if (!ts.isPropertyAssignment(property) || propertyName(property.name) !== 'descriptor') return false;
  const registration = property.parent;
  if (!ts.isObjectLiteralExpression(registration)) return false;
  const names = new Set(registration.properties.map(member => propertyName(member.name)));
  return names.has('handler') && names.has('policy');
}

function isDeclaredDescriptor(node: ts.ObjectLiteralExpression): boolean {
  const parent = node.parent;
  if (ts.isSatisfiesExpression(parent) || ts.isAsExpression(parent)) {
    return parent.type.getText() === 'ToolDescriptor';
  }
  return ts.isVariableDeclaration(parent) && parent.type?.getText() === 'ToolDescriptor';
}

function toolName(node: ts.ObjectLiteralExpression, properties: ReadonlyMap<string, ts.Expression>): string | undefined {
  const isCatalog = properties.has('authorization') && properties.has('sideEffects');
  const isHelper = isCheckedByHelper(node);
  if (!isCatalog && !isHelper && !isInlineRegistration(node) && !isDeclaredDescriptor(node)) return undefined;
  const name = properties.get('name') ?? properties.get('id');
  if (!name) return undefined;
  return ts.isStringLiteralLike(name) ? name.text : name.getText();
}

function isCheckedByHelper(node: ts.ObjectLiteralExpression): boolean {
  const call = node.parent;
  return ts.isCallExpression(call) && call.expression.getText() === 'defineTool';
}

function literalText(expression: ts.Expression | undefined): string | undefined {
  return expression && ts.isStringLiteralLike(expression) ? expression.text : undefined;
}

function declaredIssues(node: ts.ObjectLiteralExpression, properties: Map<string, ts.Expression>): readonly string[] {
  const purpose = literalText(properties.get('purpose'));
  const description = literalText(properties.get('description'));
  const issues = checkToolDescription({ purpose, description });
  if (!isCheckedByHelper(node)) return issues;
  // The helper checks the final text at evaluation time. Static literals can also be checked here.
  return issues.filter(issue => issue.includes('purpose') ? purpose !== undefined : description !== undefined);
}

/** Reads declarations without importing a pack or evaluating host-dependent tool factories. */
export function inspectToolDescriptions({ file, source }: { file: string; source: string }): DeclarationIssues[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const findings: DeclarationIssues[] = [];
  function visit(node: ts.Node): void {
    if (ts.isObjectLiteralExpression(node)) {
      const properties = propertiesOf(node);
      const tool = toolName(node, properties);
      if (tool !== undefined) {
        const issues = declaredIssues(node, properties);
        if (issues.length) findings.push([tool, issues]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return findings;
}

export function collectToolDescriptionDebt({ repoRoot }: { repoRoot: string }): Debt {
  const debt: Record<string, DeclarationIssues[]> = {};
  for (const path of listSourceFiles({ dir: join(repoRoot, 'packages') }, { includeJavaScript: true }).sort()) {
    const file = relative(repoRoot, path);
    if (!/^packages\/.+\/src\//.test(file) || TEST_SOURCE.test(file)) continue;
    const source = readFileSync(path, 'utf8');
    if (!/authorization|descriptor|ToolDescriptor|defineTool/.test(source)) continue;
    const issues = inspectToolDescriptions({ file, source });
    if (issues.length) debt[file] = issues;
  }
  return debt;
}

function countIssues(declarations: readonly DeclarationIssues[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [tool, issues] of declarations) {
    for (const issue of issues) {
      const reason = `${tool}: ${issue}`;
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
  }
  return counts;
}

/** Compare each tool and finding so fixing one tool cannot grant an allowance to another. */
export function toolDescriptionGrowth({ current, ceiling }: { current: Debt; ceiling: Debt }): Violation[] {
  return Object.entries(current).flatMap(([file, declarations]) => {
    const allowed = countIssues(ceiling[file] ?? []);
    return [...countIssues(declarations)].flatMap(([reason, count]) => {
      const extra = count - (allowed.get(reason) ?? 0);
      return extra > 0 ? [{ rule: RULE, file, reason: `${reason} (${extra} beyond baseline)` }] : [];
    });
  });
}

/** Report new findings, stale allowances, and attempted increases against CI's trusted base. */
export function checkToolDescriptions(
  { repoRoot }: { repoRoot: string },
  options: { baseRef?: string | undefined; firstCommit?: string | undefined } = {},
): Violation[] {
  const ceiling = JSON.parse(readFileSync(join(repoRoot, DEBT_FILE), 'utf8')) as Debt;
  const trusted = debtAtBase({ root: repoRoot, file: DEBT_FILE }, {
    baseRef: options.baseRef || 'HEAD',
    firstCommit: options.firstCommit || '',
    // At adoption, derive the ceiling from the declared tools at the trusted commit.
    whenMissing: read => Object.fromEntries(Object.keys(ceiling).map(file => [
      file, inspectToolDescriptions({ file, source: read(file) ?? '' }),
    ])),
  }) as Debt;
  const current = collectToolDescriptionDebt({ repoRoot });
  return [
    ...toolDescriptionGrowth({ current, ceiling }),
    ...toolDescriptionGrowth({ current: ceiling, ceiling: current }).map(violation => ({
      ...violation, reason: `Remove stale allowance in ${DEBT_FILE}: ${violation.reason}`,
    })),
    ...toolDescriptionGrowth({ current: ceiling, ceiling: trusted }).map(violation => ({
      ...violation, reason: `Allowance grew against the trusted base in ${DEBT_FILE}: ${violation.reason}`,
    })),
  ];
}
