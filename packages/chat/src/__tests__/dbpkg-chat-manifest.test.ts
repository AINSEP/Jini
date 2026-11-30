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
  const expectedPeers = {
    'react': '^18.3.0 || ^19.0.0',
    'react-dom': '^18.3.0 || ^19.0.0',
    'better-sqlite3': '^13.0.0',
    '@electric-sql/pglite': '0.5.8',
    'pg': '^8.23.0',
    '@ag-ui/core': '1.0.4',
    'zod': '^3.25.18 || ^4.0.0',
    '@mcp-ui/client': '7.1.1',
    '@radix-ui/react-checkbox': '^1.3.11',
    '@radix-ui/react-label': '^2.1.15',
    '@radix-ui/react-radio-group': '^1.4.7',
    '@radix-ui/react-select': '^2.3.7',
    '@radix-ui/react-slot': '^1.3.3',
    '@jini-ai/agent-runtime': '^0.7.3-next.3',
    '@jini-ai/ui': '^0.7.3-next.3',
  };
  expect(manifest.peerDependencies).toEqual(expectedPeers);
  expect(manifest.peerDependenciesMeta).toEqual(
    Object.fromEntries(Object.keys(expectedPeers).map(name => [name, { optional: true }])),
  );
  expect(manifest.devDependencies['@ag-ui/core']).toBe('1.0.4');
  expect(manifest.devDependencies['@jini-ai/agent-runtime']).toBe('workspace:*');
  // Default widget/bridge features need these at runtime; the dependency contract makes
  // them regular dependencies. Only opt-in subpaths and host UI peers remain optional.
  expect(manifest.dependencies).toEqual({
    '@jini-ai/core': 'workspace:^',
    '@jini-ai/db': 'workspace:^',
    '@jini-ai/diagnostics': 'workspace:^',
    // Wave B: core's run-activity reads A2UI surface ids from protocol, so it is required (7b601411).
    '@jini-ai/protocol': 'workspace:^',
    'kysely': '^0.29.6',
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
  expect(manifest.peerDependenciesMeta['@ag-ui/core']).toStrictEqual({ optional: true });
  expect(manifest.dependencies['@ag-ui/core']).toBeUndefined();
  expect(manifest.dependencies.express).toBeUndefined();
});

it('declares the schema validator peer for opt-in AG-UI entries', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  // A dev dependency is absent from a published consumer's install, where AG-UI schemas need it.
  expect(manifest.peerDependencies.zod).toBe('^3.25.18 || ^4.0.0');
  expect(manifest.peerDependenciesMeta.zod).toEqual({ optional: true });
  expect(manifest.jini.optionalPeers.zod).toBe(
    'opt-in: ag ui schema validation; import @jini-ai/chat/core/ag-ui — AG UI schema validation could not load zod. Install zod alongside @ag-ui/core to enable this feature, or check its installed version.',
  );
  expect(manifest.dependencies).not.toHaveProperty('zod');
});
