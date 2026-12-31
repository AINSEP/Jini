// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { assertNoConsumerNames } from '../../../../scripts/lib/assert-no-consumer-names.mjs';
const forbidden = /(?:@jini-ai\/(?:admin|cms|user-management)(?:\/|$)|(?:^|\/)apps\/|#src\/)/;
const literalCandidate = /@jini-ai\/(?:admin|cms|user-management)|apps\/|#src\//;
// A marker can also use numeric or identity escapes, or span a line continuation.
// The single-letter control escapes (b, f, n, r, t, v) cannot contribute to a marker.
const markerEscape = /\\(?:(?![bfnrtv])[a-z]|[0-7@\/#\r\n\u2028\u2029-])/u;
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
function forbiddenImports(source: string): string[] {
  if (!hasForbiddenLiteral(source)) return [];
  return imports(source).filter(value => forbidden.test(value));
}
function imports(source: string): string[] {
  const tree = ts.createSourceFile('source.tsx', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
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
it('keeps every production source independent of apps and admin/cms/user-management', () => {
  const files = sourceFiles(fileURLToPath(new URL('../', import.meta.url)));
  expect(files.length).toBeGreaterThan(0);
  const violations = files.flatMap(path => {
    const source = readFileSync(path, 'utf8');
    return forbiddenImports(source).map(value => `${path}: ${value}`);
  });
  expect(violations).toEqual([]);
  // No import may name a consumer app. The pre-processor returns decoded text, so escapes cannot
  // hide one, and it is far cheaper than a syntax tree per file, which timed out under coverage.
  const specifiers = new Set(files.flatMap(path => ts.preProcessFile(readFileSync(path, 'utf8'), true, true)
    .importedFiles.map(file => file.fileName)));
  assertNoConsumerNames([...specifiers].join('\n'), 'ui import specifiers');
});
