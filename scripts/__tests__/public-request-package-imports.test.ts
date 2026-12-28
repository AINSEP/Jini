import { readFileSync } from 'node:fs';
import { expandManifest } from '../lib/exports-map.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cmsFiles = [
  'content-types/errors', 'content-types/tool-registrations',
  'core/entity-liveness', 'core/index', 'core/commands/command', 'core/form-collection',
  'entries/tool-registrations', 'media/list-page', 'media/tool-registrations', 'media/convert-video-tool',
  'widgets/config-validation', 'widgets/payload-fields', 'widgets/embed-service', 'widgets/agent-tools',
  'widgets/tool-registrations', 'widgets/tool-handlers.areas', 'widgets/tool-handlers.instances',
  'widgets/document-embed-refs', 'navigation/tool-registrations', 'seo/tool-registrations',
].map(file => `cms/src/${file}.ts`);
const files = [...cmsFiles,
  ...['anthropic-messages', 'openai-chat-request', 'google-messages', 'connection-guard', 'tool-turn']
    .map(file => `agent-runtime/src/providers/${file}.ts`),
  'observability/src/core/secrets-only.ts', 'integrations/src/api-connections/connect.ts',
  'plugins/src/host/contributions.ts',
];

interface Manifest {
  exports: Record<string, { types: string; import: string; default: string }>;
  jini: { entries: Record<string, string> };
}

function manifest({ pkg }: { pkg: string }): Manifest {
  return expandManifest(JSON.parse(readFileSync(resolve(root, 'packages', pkg, 'package.json'), 'utf8')), resolve(root, 'packages', pkg));
}

/** Mixed imports remain executable if any binding is a value. */
function erasedImport({ clause }: { clause: ts.ImportClause | undefined }): boolean {
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const bindings = clause.namedBindings;
  return !clause.name && bindings !== undefined && ts.isNamedImports(bindings)
    && bindings.elements.length > 0 && bindings.elements.every(item => item.isTypeOnly);
}

function runtimeSpecifier({ node }: { node: ts.Node }): string | undefined {
  if (ts.isImportDeclaration(node)) {
    if (erasedImport({ clause: node.importClause })) return undefined;
    return ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
  }
  return exportSpecifier({ node });
}

function exportSpecifier({ node }: { node: ts.Node }): string | undefined {
  if (!ts.isExportDeclaration(node) || node.isTypeOnly || !node.moduleSpecifier) return undefined;
  const clause = node.exportClause;
  if (clause && ts.isNamedExports(clause) && clause.elements.every(item => item.isTypeOnly)) return undefined;
  return ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
}

function callSpecifier({ node }: { node: ts.Node }): string | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword;
  const required = ts.isIdentifier(node.expression) && node.expression.text === 'require';
  const argument = node.arguments[0];
  return (dynamic || required) && argument && ts.isStringLiteral(argument) ? argument.text : undefined;
}

function executableImports({ source }: { source: string }): string[] {
  const imports: string[] = [];
  const tree = ts.createSourceFile('entry.ts', source, ts.ScriptTarget.Latest, true);
  function visit({ node }: { node: ts.Node }): void {
    const specifier = runtimeSpecifier({ node }) ?? callSpecifier({ node });
    if (specifier !== undefined) imports.push(specifier);
    ts.forEachChild(node, child => visit({ node: child }));
  }
  visit({ node: tree });
  return imports;
}

it.each(files)('%s uses published core leaves for public-request dependencies', file => {
  const source = readFileSync(resolve(root, 'packages', file), 'utf8');
  const imports = executableImports({ source });
  expect(imports.filter(specifier => specifier === '@jini-ai/core')).toEqual([]);
  const core = manifest({ pkg: 'core' });
  for (const specifier of imports.filter(value => value.startsWith('@jini-ai/core/'))) {
    const subpath = `./${specifier.slice('@jini-ai/core/'.length)}`;
    expect(Object.hasOwn(core.exports, subpath), specifier).toBe(true);
  }
});

const leafOwners = [
  'tool-input-errors', 'tool-permissions', 'registration-kit', 'host-read-vocabulary',
  'redaction', 'origin-validation', 'tool-exposure',
];

it.each(leafOwners)('publishes core/%s with executable and declaration targets', leaf => {
  const core = manifest({ pkg: 'core' });
  expect(core.exports[`./${leaf}`]).toEqual({
    types: `./dist/${leaf}.d.ts`, import: `./dist/${leaf}.js`, default: `./dist/${leaf}.js`,
  });
  expect(core.jini.entries[`./${leaf}`]).toBe('universal');
});

it.each(leafOwners)('core/%s has no transitive runtime edge to a package root', leaf => {
  const pending = [resolve(root, 'packages/core/src', `${leaf}.ts`)];
  const visited = new Set<string>();
  const roots: string[] = [];
  for (const file of pending) {
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, 'utf8');
    for (const specifier of executableImports({ source })) {
      if (/^@jini-ai\/[^/]+$/.test(specifier)) roots.push(`${file} -> ${specifier}`);
      if (specifier.startsWith('.')) {
        const target = resolve(file, '..', specifier.replace(/\.js$/, '.ts'));
        expect(target).not.toBe(resolve(root, 'packages/core/src/index.ts'));
        pending.push(target);
      }
    }
  }
  expect(roots).toEqual([]);
});

it('detects deferred root imports while allowing erased type imports', () => {
  expect(executableImports({ source: `import type { ToolHandler } from '@jini-ai/core';
    import { type ToolRegistration } from '@jini-ai/core';
    export type { Principal } from '@jini-ai/core';
    function later() { return import('@jini-ai/core'); }
    function legacy() { return require('@jini-ai/core'); }` }))
    .toEqual(['@jini-ai/core', '@jini-ai/core']);
});

it('publishes the cookie-consent contract without changing the existing root contract', () => {
  const consent = manifest({ pkg: 'cookie-consent' });
  expect(consent.exports['./contract']).toEqual({
    types: './dist/contract.d.ts', import: './dist/contract.js', default: './dist/contract.js',
  });
  expect(consent.exports['./contract']).toEqual(consent.exports['.']);
  expect(consent.jini.entries['./contract']).toBe('universal');
});
