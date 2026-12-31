// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parseSync } from 'oxc-parser';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { assertNoConsumerNames } from '../../../../scripts/lib/assert-no-consumer-names.mjs';
const forbidden = /(?:@jini-ai\/(?:admin|cms|user-management)(?:\/|$)|(?:^|\/)apps\/|#src\/)/;
const literalCandidate = /@jini-ai\/(?:admin|cms|user-management)|apps\/|#src\//;
// A marker can also use numeric or identity escapes, or span a line continuation.
// The single-letter control escapes (b, f, n, r, t, v) cannot contribute to a marker.
const markerEscape = /\\(?:(?![bfnrtv])[a-z]|[0-7@/#\r\n\u2028\u2029-])/u;
function hasForbiddenLiteral(source: string): boolean {
  if (!literalCandidate.test(source) && !markerEscape.test(source)) return false;
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, source);
  // Look at every possible opening quote so JSX, comments, or regular expressions cannot
  // hide the opening quote of a real import. The AST still distinguishes imports from text.
  for (const quote of source.matchAll(/['"]/g)) {
    scanner.resetTokenState(quote.index);
    if (scanner.scan() === ts.SyntaxKind.StringLiteral && forbidden.test(scanner.getTokenValue())) return true;
  }
  return false;
}
function forbiddenImports(source: string, specifiers = () => imports(source)): string[] {
  if (!hasForbiddenLiteral(source)) return [];
  return specifiers().filter(value => forbidden.test(value));
}
function imports(source: string, visit = () => fullImports(source)): string[] {
  // The module record avoids building a JavaScript AST for ordinary static imports.
  // Use the full visitor for require (including escaped identifiers) and expression arguments.
  if (/\brequire\b|\\u/.test(source)) return visit();
  const parsed = parseSync('source.tsx', source);
  const { staticImports, staticExports, dynamicImports } = parsed.module;
  if (parsed.errors.length || dynamicImports.length || staticExports.some(item => !item.entries.length)) {
    return visit();
  }
  // Re-exporting a local import can list the original request in both collections.
  const requests = new Map(staticImports.map(({ moduleRequest }) => [moduleRequest.start, moduleRequest.value]));
  for (const item of staticExports) {
    for (const { moduleRequest } of item.entries) {
      if (moduleRequest) requests.set(moduleRequest.start, moduleRequest.value);
    }
  }
  return [...requests].sort(([a], [b]) => a - b).map(([, value]) => value);
}

function visitImports(source: string, visit: () => string[]): string[] {
  // Independently check every static specifier with the TypeScript dependency scanner.
  // Expression arguments and escaped names need the syntax tree for precise decoding.
  if (/\brequire\b|\\u|\bimport\s*\(/.test(source)) return visit();
  return ts.preProcessFile(source, true, true).importedFiles.map(file => file.fileName);
}

function fullImports(source: string): string[] {
  // Comments cannot hold an import, so their JSDoc is not parsed.
  const tree = ts.createSourceFile('source.tsx', source,
    { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone }, false, ts.ScriptKind.TSX);
  const result: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) result.push(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const value = node.arguments[0];
      if (value && ts.isStringLiteral(value)) result.push(value.text);
    }
    if (ts.isExternalModuleReference(node) && node.expression && ts.isStringLiteral(node.expression)) result.push(node.expression.text);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return result;
}
function sourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(path) && !/\.test\./.test(path) ? [path] : [];
  });
}
it('detects forbidden static, dynamic, type, require and re-export imports', () => {
  const fixture = `import type { X } from '@jini-ai/admin/core'; export * from '@jini-ai/cms'; import('@jini-ai/user-management'); require('../apps/admin/api'); import Y = require('#src/api');`;
  expect(forbiddenImports(fixture)).toHaveLength(5);
  expect(forbiddenImports(`const text = '@jini-ai/admin'; /* export * from '@jini-ai/cms' */`)).toEqual([]);
  expect(forbiddenImports(String.raw`import '\x40jini-ai\x2fadmin';`)).toEqual(['@jini-ai/admin']);
  expect(forbiddenImports(String.raw`import '\@jini-ai/cms';`)).toEqual(['@jini-ai/cms']);
  expect(forbiddenImports("import '@jini-ai/c" + "\\" + "\n" + "ms';")).toEqual(['@jini-ai/cms']);
});
function inventory() {
  const files = sourceFiles(fileURLToPath(new URL('../', import.meta.url)));
  // Each file is read and parsed once, and both checks use the same specifiers.
  return files.map(path => {
    const source = readFileSync(path, 'utf8');
    let parsed: string[] | undefined;
    const visit = () => parsed ??= fullImports(source);
    return { path, source, values: imports(source, visit), visit };
  });
}

let snapshot: ReturnType<typeof inventory> | undefined;
it('keeps every production source independent of apps and admin/cms/user-management', () => {
  const specifiers = snapshot ??= inventory();
  expect(specifiers.length).toBeGreaterThan(0);
  const violations = specifiers.flatMap(({ path, source, values }) => forbiddenImports(source, () => values).map(value => `${path}: ${value}`));
  expect(violations).toEqual([]);
  // No import may name a consumer app; `imports` returns decoded text, so escapes cannot hide one.
  // The name check hashes every substring, so give it each distinct specifier once.
  assertNoConsumerNames([...new Set(specifiers.flatMap(({ values }) => values))].join('\n'), 'ui import specifiers');
});

it('agrees with the TypeScript dependency scanner for every production file', () => {
  const specifiers = snapshot ??= inventory();
  expect(specifiers.length).toBeGreaterThan(0);
  for (const { path, source, values, visit } of specifiers) {
    expect(values, path).toEqual(visitImports(source, visit));
  }
});
