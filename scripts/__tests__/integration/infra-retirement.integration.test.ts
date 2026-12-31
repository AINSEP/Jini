/**
 * RT-2 retirement contract: database shims have moved to @jini-ai/db; infra owns events.
 * This is a read-only source/manifest check; it never loads host code or opens a database.
 * The old j05 whole-workspace deletion assertion predates the retained event-outbox API
 * documented in packages/infra/README.md. Check the removed surface and its consumers instead.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const jiniRoot = fileURLToPath(new URL('../../../', import.meta.url));
const cmsHostRoot = resolve(jiniRoot, '../Tovu');
const infraName = '@jini-ai/infra';
const infraRoot = join(jiniRoot, 'packages/infra');
const retainedEntries = [
  './events/outbox', './events/outbox/sql', './events/memory-bus', './events/domain-outbox',
  './events/outbox-trace-parent', './subject-erasure', './notifications', './notifications/types',
];
const retainedImports = new Set(retainedEntries.map(entry => `${infraName}${entry.slice(1)}`));
const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);

// Derive the inventory from disk, rather than a hand-kept consumer list. Never follow symlinks
// or descend into live sites, installed dependencies, generated output or git internals.
function filesUnder({ directory }: { directory: string }): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (['sites', 'node_modules', 'dist', '.git'].includes(entry.name)) return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return filesUnder({ directory: path });
    return entry.isFile() ? [path] : [];
  });
}

function moduleSpecifierOf({ node }: { node: ts.Node }): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isCallExpression(node)) return callSpecifierOf({ node });
  return undefined;
}

function callSpecifierOf({ node }: { node: ts.CallExpression }): ts.Node | undefined {
  const expression = node.expression;
  const isModuleCall = expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(expression) && expression.text === 'require');
  return isModuleCall ? node.arguments[0] : undefined;
}

function importsOf({ source, path = 'fixture.ts' }: { source: string; path?: string }): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];
  function visit(node: ts.Node): void {
    const specifier = moduleSpecifierOf({ node });
    if (specifier && ts.isStringLiteralLike(specifier)) specifiers.push(specifier.text);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return specifiers;
}

const jiniConsumers = readdirSync(join(jiniRoot, 'packages'), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && entry.name !== 'infra')
  .flatMap(entry => filesUnder({ directory: join(jiniRoot, 'packages', entry.name) }));
const consumers = [{ repo: 'Jini', files: jiniConsumers }];
// Nightly checks out Jini alone. A sibling checkout extends the real inventory when present;
// its absence must not prevent Jini's own assertions from loading and running.
if (existsSync(cmsHostRoot)) consumers.push({ repo: 'CMS host',
  files: ['apps', 'development'].flatMap(dir => filesUnder({ directory: join(cmsHostRoot, dir) })) });

test('the import observation sees static, type-only, re-export, dynamic and CommonJS reaches', () => {
  // Positive controls prevent a negative scan passing because its parser cannot see imports.
  assert.deepEqual(importsOf({ source: [
    "import {\n value\n} from '@jini-ai/infra/db/core';",
    "import type { Port } from '@jini-ai/infra/db/core';",
    "export * from '@jini-ai/infra/db/sqlite';",
    "const adapter = import('@jini-ai/infra/db/sqlite');",
    "const old = require('@jini-ai/infra');",
    "import oldApi = require('@jini-ai/infra/db/core');",
    "type Alias = import('@jini-ai/infra/db/core').Port;",
  ].join('\n') }), [
    `${infraName}/db/core`, `${infraName}/db/core`, `${infraName}/db/sqlite`,
    `${infraName}/db/sqlite`, infraName, `${infraName}/db/core`, `${infraName}/db/core`,
  ]);
  assert.deepEqual(importsOf({ source: [
    "// import old from '@jini-ai/infra';",
    "/* export * from '@jini-ai/infra/db/core'; */",
    'const history = "import old from \'@jini-ai/infra\';";',
    "import { value } from '@jini-ai/db/core';",
  ].join('\n') }), ['@jini-ai/db/core']);
});

test('retired database entries are rejected while the retained public entries are allowed', () => {
  const imports = importsOf({ source: [
    ...retainedEntries.map(entry => `import '${infraName}${entry.slice(1)}';`),
    `export * from '${infraName}/db/core';`, `import '${infraName}/db/sqlite';`,
  ].join('\n') });
  assert.deepEqual(imports.filter(specifier => isRetiredImport({ specifier })), [`${infraName}/db/core`, `${infraName}/db/sqlite`]);
});

function isRetiredImport({ specifier }: { specifier: string }): boolean {
  return (specifier === infraName || specifier.startsWith(`${infraName}/`)) && !retainedImports.has(specifier);
}

for (const { repo, files } of consumers) {
  test(`${repo} consumers have no imports or re-exports of retired infra entries`, () => {
    const sourceFiles = files.filter(path => sourceExtensions.has(extname(path)));
    assert.ok(sourceFiles.length > 0, `${repo} source inventory must not be empty`);
    const reaches = sourceFiles.flatMap(path => importsOf({ source: readFileSync(path, 'utf8'), path })
      .filter(specifier => isRetiredImport({ specifier }))
      .map(specifier => ({ path, specifier })));
    assert.deepEqual(reaches, [], 'Retirement requires every consumer import to move first');
  });

  test(`${repo} consumer manifests declare infra only for retained public entry consumers`, () => {
    const manifests = files.filter(path => path.endsWith('/package.json'));
    if (repo === 'CMS host') manifests.push(join(cmsHostRoot, 'package.json'));
    assert.ok(manifests.length > 0, `${repo} manifest inventory must not be empty`);
    const dependencies = manifests.flatMap(path => {
      const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, unknown>>;
      // A dependency is still valid for the event owner, but a leftover shim-only dependency is not.
      const directory = path.slice(0, -'package.json'.length);
      const usesRetainedEntry = files.filter(file => file.startsWith(directory) && sourceExtensions.has(extname(file)))
        .some(file => importsOf({ source: readFileSync(file, 'utf8'), path: file }).some(specifier => retainedImports.has(specifier)));
      return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
        .filter(section => Object.hasOwn(manifest[section] ?? {}, infraName) && !usesRetainedEntry)
        .map(section => ({ path, section }));
    });
    assert.deepEqual(dependencies, [], 'Retirement requires every consumer dependency to move first');
  });
}

test('RT-2 removes database shim source and generated leftovers', () => {
  for (const directory of ['src/db', 'dist/db']) {
    assert.equal(existsSync(join(infraRoot, directory)), false, 'Retired database shims must not remain in infra');
  }
});

test('infra publishes only retained public entries and has no runtime database-package dependency', () => {
  const manifest = JSON.parse(readFileSync(join(infraRoot, 'package.json'), 'utf8')) as {
    exports: Record<string, unknown>; typesVersions: Record<string, Record<string, unknown>>;
    dependencies?: Record<string, unknown>; peerDependencies?: Record<string, unknown>;
    optionalDependencies?: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(manifest.exports).sort(), [...retainedEntries].sort());
  assert.deepEqual(Object.keys(manifest.typesVersions['*'] ?? {}).sort(), retainedEntries.map(entry => entry.slice(2)).sort());
  for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const) {
    assert.equal(Object.hasOwn(manifest[section] ?? {}, '@jini-ai/db'), false, 'The host must supply the database kernel');
  }
});

test('only Infra test fixtures may import the database package', () => {
  // The SQL conformance fixtures compose real kernels; the published adapter uses the host port.
  const runtime = filesUnder({ directory: join(infraRoot, 'src') })
    .filter(path => sourceExtensions.has(extname(path)) && !path.split(sep).includes('__tests__'));
  assert.ok(runtime.length > 0, 'The Infra runtime inventory must not be empty');
  const reaches = runtime.flatMap(path => importsOf({ source: readFileSync(path, 'utf8'), path })
    .filter(specifier => specifier === '@jini-ai/db' || specifier.startsWith('@jini-ai/db/'))
    .map(specifier => ({ path, specifier })));
  assert.deepEqual(reaches, []);
});
