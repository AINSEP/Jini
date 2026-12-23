/** L8: a `var(--jini-*)` read with no fallback needs a value a host is sure to have: one declared by
 * the token sheet (`ui/styles/variables.css`), by the package's own CSS, or set by its own script.
 * Anything else computes to nothing (no size, gap or fill) without any error. Unlike L7 this reads
 * the whole package, because some stylesheets ship outside `src`.
 * Reads inside a custom property are skipped: an alias left unset on purpose makes its readers'
 * fallbacks apply, and a reader without one is reported here. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import type { SourcePackage } from './package-sources.js';
import type { Finding } from './injection-debt.js';

const RULE = 'L8-css-undefined';
const TOKEN_SHEET = 'packages/ui/src/styles/variables.css';
const SKIPPED = new Set(['__tests__', 'tests', 'e2e', 'fixtures', 'vendor', 'node_modules', 'dist', '.git']);
const DECLARATION = /(^|[;{}])\s*(--[\w-]+)\s*:([^;{}]*)/g;
const CUSTOM_PROPERTY = /^--[\w-]+$/;

interface Declaration { name: string; value: string }
interface VarRead { name: string; fallback: string | undefined; end: number }

const readCss = (path: string): string => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const declarationsOf = (css: string): Declaration[] =>
  [...css.matchAll(DECLARATION)].map(match => ({ name: match[2]!, value: match[3]! }));

function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')' && (depth -= 1) === 0) return index;
  }
  return text.length;
}

/** The `var(` at `start`. A custom property name holds no comma, so the first one starts the fallback. */
function varAt(text: string, start: number): VarRead {
  const end = closingParen(text, start + 3);
  const inner = text.slice(start + 4, end);
  const comma = inner.indexOf(',');
  if (comma < 0) return { name: inner.trim(), fallback: undefined, end };
  return { name: inner.slice(0, comma).trim(), fallback: inner.slice(comma + 1), end };
}

function resolves(value: string, known: ReadonlySet<string>): boolean {
  for (let start = value.indexOf('var('); start >= 0;) {
    const { name, fallback, end } = varAt(value, start);
    if (!known.has(name) && (fallback === undefined || !resolves(fallback, known))) return false;
    start = value.indexOf('var(', end);
  }
  return true;
}

/** Fixed point: an alias counts only once everything it reads does. */
function resolvableNames(declarations: readonly Declaration[]): Set<string> {
  const known = new Set<string>();
  for (let before = -1; known.size > before;) {
    before = known.size;
    for (const { name, value } of declarations) if (resolves(value, known)) known.add(name);
  }
  return known;
}

function assetFiles(directory: string, nested: ReadonlySet<string>): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const child = join(directory, entry.name);
    if (entry.isDirectory()) return SKIPPED.has(entry.name) || nested.has(child) ? [] : assetFiles(child, nested);
    return /\.(?:css|[cm]?[jt]sx?)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [child] : [];
  });
}

function stringValue(node: ts.Node | undefined): string | undefined {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function propertyWrite(node: ts.Node): ts.Expression | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  if (node.expression.name.text !== 'setProperty' || node.arguments.length < 2) return undefined;
  return node.arguments[0];
}

function styleDeclarations(node: ts.Node): Declaration[] {
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) return declarationsOf(node.text);
  if (!ts.isPropertyAssignment(node)) return [];
  const name = stringValue(ts.isComputedPropertyName(node.name) ? node.name.expression : node.name);
  if (!name || !CUSTOM_PROPERTY.test(name)) return [];
  return [{ name, value: stringValue(node.initializer) ?? '' }];
}

function scriptDefinitions(file: string): Declaration[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  const literals = new Map<string, string>();
  const writes: ts.Expression[] = [];
  const declarations: Declaration[] = [];
  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const value = stringValue(node.initializer);
      if (value && CUSTOM_PROPERTY.test(value)) literals.set(node.name.text, value);
    }
    const write = propertyWrite(node);
    if (write) writes.push(write);
    declarations.push(...styleDeclarations(node));
    node.forEachChild(visit);
  }
  visit(source);
  for (const write of writes) {
    const name = ts.isIdentifier(write) ? literals.get(write.text) : stringValue(write);
    if (name && CUSTOM_PROPERTY.test(name)) declarations.push({ name, value: '' });
  }
  return declarations;
}

function unreadableNames(value: string, known: ReadonlySet<string>): string[] {
  const missing: string[] = [];
  const references = /(?<![\w-])var\(/g;
  for (let match = references.exec(value); match; match = references.exec(value)) {
    const { name, fallback, end } = varAt(value, match.index);
    if (!known.has(name)) {
      if (fallback !== undefined) missing.push(...unreadableNames(fallback, known));
      else if (name.startsWith('--jini-')) missing.push(name);
    }
    references.lastIndex = end + 1;
  }
  return missing;
}

function undefinedReads(required: { css: string; file: string; known: ReadonlySet<string> }): Finding[] {
  const rules = required.css.replace(DECLARATION, '$1');
  return unreadableNames(rules, required.known).map(name => ({
    rule: RULE, file: required.file, spec: name, kind: 'css-var',
    reason: `CSS reads ${name}, which nothing defines: add a fallback or declare it`,
  }));
}

function packageFindings(required: { root: string; directory: string; nested: ReadonlySet<string>; tokens: readonly Declaration[] }): Finding[] {
  const files = assetFiles(required.directory, required.nested);
  const sheets = files.filter(file => file.endsWith('.css')).map(file => ({ file, css: readCss(file) }));
  if (sheets.length === 0) return [];
  const known = resolvableNames([
    ...required.tokens, ...sheets.flatMap(sheet => declarationsOf(sheet.css)),
    ...files.filter(file => !file.endsWith('.css')).flatMap(scriptDefinitions),
  ]);
  return sheets.flatMap(sheet => undefinedReads({
    css: sheet.css, file: relative(required.root, sheet.file).split('\\').join('/'), known,
  }));
}

export function cssUndefinedFindings(
  required: { root: string; packages: readonly SourcePackage[] },
  _optional: Record<string, never> = {},
): Finding[] {
  const tokenSheet = join(required.root, TOKEN_SHEET);
  if (!existsSync(tokenSheet)) return [];
  const tokens = declarationsOf(readCss(tokenSheet));
  const nested = new Set(required.packages.map(pkg => pkg.directory));
  return required.packages.flatMap(pkg => packageFindings({ root: required.root, directory: pkg.directory, nested, tokens }));
}
