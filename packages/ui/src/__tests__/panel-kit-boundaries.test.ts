// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { assertNoConsumerNames } from '../../../../scripts/lib/assert-no-consumer-names.mjs';
const forbidden = /(?:@jini-ai\/(?:admin|cms|user-management)(?:\/|$)|(?:^|\/)apps\/|#src\/)/;
function forbiddenImports(source: string): string[] {
  return imports(source).filter(value => forbidden.test(value));
}
function imports(source: string): string[] {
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
it('keeps every production source independent of apps and admin/cms/user-management', () => {
  const files = sourceFiles(fileURLToPath(new URL('../', import.meta.url)));
  expect(files.length).toBeGreaterThan(0);
  // Each file is read and parsed once, and both checks use the same specifiers.
  const specifiers = files.map(path => ({ path, values: imports(readFileSync(path, 'utf8')) }));
  const violations = specifiers.flatMap(({ path, values }) => values.filter(value => forbidden.test(value)).map(value => `${path}: ${value}`));
  expect(violations).toEqual([]);
  // No import may name a consumer app; `imports` returns decoded text, so escapes cannot hide one.
  // The name check hashes every substring, so give it each distinct specifier once.
  assertNoConsumerNames([...new Set(specifiers.flatMap(({ values }) => values))].join('\n'), 'ui import specifiers');
});
