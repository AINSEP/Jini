import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// This contract intentionally checks the real manifest. A merge fragment alone does not make a
// package subpath resolvable; the coordinator must apply it before this package can be released.
it('publishes every isolated extraction entry with its browser or universal classification', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const merge = JSON.parse(readFileSync(new URL('./fixtures/chat-subpaths.json', import.meta.url), 'utf8'));
  for (const [entry, value] of Object.entries(merge.exports)) {
    expect(manifest.exports[entry]).toEqual(value);
    expect(manifest.jini.entries[entry]).toBe(merge.jini.entries[entry]);
    expect(manifest.typesVersions['*'][entry.slice(2)]).toEqual(merge.typesVersions['*'][entry.slice(2)]);
  }
  expect(manifest.exports['./browser/page-actions']).toBeUndefined();
  expect(manifest.dependencies['@jini-ai/db']).toBe('workspace:^');
  expect(manifest.devDependencies).not.toHaveProperty('@jini-ai/db');
  expect(manifest.jini.optionalPeerEntries).not.toHaveProperty('@jini-ai/db');
  expect(manifest.peerDependenciesMeta).not.toHaveProperty('@jini-ai/db');
  expect(manifest.devDependencies['@jini-ai/db']).toBeUndefined();
  expect(manifest.jini.optionalPeerEntries['@jini-ai/db']).toBeUndefined();
  const expectedPeers = {
    'kysely': '^0.29.6',
    'react': '^18.3.0 || ^19.0.0',
    'react-dom': '^18.3.0 || ^19.0.0',
    'better-sqlite3': '^13.0.0',
    '@electric-sql/pglite': '0.5.8',
    'pg': '^8.23.0',
    '@mcp-ui/client': '7.1.1',
    '@radix-ui/react-checkbox': '^1.3.11',
    '@radix-ui/react-label': '^2.1.15',
    '@radix-ui/react-radio-group': '^1.4.7',
    '@radix-ui/react-select': '^2.3.7',
    '@radix-ui/react-slot': '^1.3.3',
    '@jini-ai/ui': '^0.7.12',
    // Drawn screens load Open UI only from their own opt-in entry.
    '@openuidev/react-ui': '0.20.6',
    '@openuidev/react-lang': '1.3.1',
    '@openuidev/react-components': '0.0.8',
  };
  expect(manifest.peerDependencies).toEqual(expectedPeers);
  expect(manifest.peerDependenciesMeta).toEqual(
    Object.fromEntries(Object.keys(expectedPeers).map(name => [name, { optional: true }])),
  );
  expect(manifest.devDependencies['@ag-ui/core']).toBe('1.0.4');
  expect(manifest.devDependencies['@jini-ai/agent-runtime']).toBeUndefined();
  // Default widget/bridge features need these at runtime; the dependency contract makes
  // them regular dependencies. Only opt-in subpaths and host UI peers remain optional.
  expect(manifest.dependencies).toEqual({
    '@ag-ui/core': '1.0.4',
    // Durable run recovery uses Agent Runtime outside the optional React entries.
    '@jini-ai/agent-runtime': 'workspace:^',
    '@jini-ai/core': 'workspace:^',
    // A regular dependency: only core and protocol may be host-supplied without a layer exception.
    '@jini-ai/db': 'workspace:^',
    '@jini-ai/observability': 'workspace:^',
    // Wave B: core's run-activity reads A2UI surface ids from protocol, so it is required (7b601411).
    '@jini-ai/protocol': 'workspace:^',
    // The default React attachment preview loads the CSV and TSV parser at runtime.
    'papaparse': '5.7.1',
    'zod': '^4.6.6',
  });
});

it('publishes direct universal AG-UI server and resume entries', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  for (const [entry, module] of [['./server/ag-ui', 'server'], ['./server/ag-ui/resume', 'resume']]) {
    const target = `./dist/core/ag-ui/${module}`;
    expect(manifest.exports[entry!]).toStrictEqual({ types: `${target}.d.ts`, import: `${target}.js`, default: `${target}.js` });
    expect(manifest.typesVersions['*'][entry!.slice(2)]).toStrictEqual([`${target}.d.ts`]);
    expect(manifest.jini.entries[entry!]).toBe('universal');
  }
  expect(manifest.peerDependenciesMeta).not.toHaveProperty('@ag-ui/core');
  expect(manifest.peerDependencies).not.toHaveProperty('@ag-ui/core');
  expect(manifest.jini.optionalPeers).not.toHaveProperty('@ag-ui/core');
  expect(manifest.dependencies['@ag-ui/core']).toBe('1.0.4');
  expect(manifest.dependencies.express).toBeUndefined();
});

it('declares zod as a required runtime dependency of default chat entries', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  // packages/README.md, "Optional peer dependencies — the convention": default-entry runtime
  // libraries require regular dependencies. core/index -> run-activity -> protocol/a2ui loads
  // zod/v3 schemas at runtime, independently of opt-in AG-UI; deferring a load cannot fix installation.
  expect(manifest.dependencies.zod).toBe('^4.6.6');
  expect(manifest.peerDependencies).not.toHaveProperty('zod');
  expect(manifest.peerDependenciesMeta).not.toHaveProperty('zod');
  expect(manifest.jini.optionalPeers).not.toHaveProperty('zod');
});
