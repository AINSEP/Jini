import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { expandManifest } from '../lib/exports-map.mjs';
import { join, posix } from 'node:path';
import { expect, it } from 'vitest';
import { fixture, run } from '../testing/packed-fixture.js';
import { assertLocalPackedSiblings, packedRetryDependencies, packedSiblingClosure, pnpmInstalledPackages, rewritePackedDependencies } from '../lib/packed-install-dependencies.js';
import { assertPackedSiblingImports, verifyPackedProbe, planPackedProbeRetries } from '../check-packed-install.js';
import { probePackedBrowserImport } from '../lib/packed-browser-import.js';
import { packedUses, pnpmInstallArgs } from '../lib/packed-use.js';
import { isolatedNpmArgs, npmFailure, pnpmEnv, pnpmFailure, probeFailureDescription } from '../lib/packed-install-diagnostics.js';
import {
  allowsMissingPackedPeer, blockedPackedPeers, hasRequireExport, isPackedBrowserAsset, isPackedBrowserModule, isPackedElectronAsset, isPackedNativeAsset, isPackedPayloadAsset, packedImportPaths, type PackedInstallManifest,
} from '../lib/packed-install-policy.js';

const manifest = {
  name: '@jini-ai/sample',
  exports: {
    '.': { types: './types.d.ts', import: './index.js' },
    './adapter': './adapter.js',
    './features/*': { types: './features/*.d.ts', import: './features/*.js' },
    './features/internal': null,
    './theme': './theme.css',
    './catalog': './catalog.json',
  },
  peerDependencies: { driver: '*', second: '*' },
  peerDependenciesMeta: { driver: { optional: true }, second: { optional: true } },
  jini: { optionalPeerEntries: { driver: ['./adapter'] },
    optionalPeers: { driver: 'opt-in: import @jini-ai/sample/adapter — Install driver for this adapter.' } },
};

it('covers public module, JSON and asset specifiers from a packed wildcard without importing blocked or type-only targets', () => {
  const packedPaths = ['package/index.js', 'package/adapter.js', 'package/features/ready.js', 'package/features/ready.d.ts',
    'package/features/internal.js', 'package/theme.css', 'package/catalog.json'];
  expect(packedImportPaths({ manifest, packedPaths })).toEqual([
    '.', './adapter', './features/ready', './theme', './catalog',
  ]);
});

it('probes the root of a package with a main entry but no exports map', () => {
  expect(packedImportPaths({ manifest: { name: manifest.name, main: './index.js' }, packedPaths: ['package/index.js'] })).toEqual(['.']);
});

it.each([{}, { './types': { types: './index.d.ts' } }, { './no-runtime/*': null }])(
  'rejects an explicit exports map that would probe no entries: %j', exports => {
    expect(() => packedImportPaths({ manifest: { name: manifest.name, exports }, packedPaths: ['package/index.d.ts'] }))
      .toThrow('NO_PACKED_EXPORT_ENTRIES');
  },
);

it('allows only the named absent optional peer on its documented opt-in subpath', () => {
  expect(allowsMissingPackedPeer({ manifest, subpath: './adapter', peer: 'driver' })).toBe(true);
  expect(allowsMissingPackedPeer({ manifest, subpath: '.', peer: 'driver' })).toBe(false);
  expect(allowsMissingPackedPeer({ manifest, subpath: './adapter', peer: 'second' })).toBe(false);
  expect(allowsMissingPackedPeer({ manifest, subpath: './adapter/other', peer: 'driver' })).toBe(false);
});

it('uses structured opt-in entries rather than treating human-facing prose as permission', () => {
  const proseOnly = { ...manifest, jini: { optionalPeers: manifest.jini.optionalPeers } };
  expect(allowsMissingPackedPeer({ manifest: proseOnly, subpath: './adapter', peer: 'driver' })).toBe(false);
  const structured = { ...manifest, jini: {
    optionalPeers: { driver: 'opt-in: a host chooses this adapter — Install driver before using it.' },
    optionalPeerEntries: { driver: ['./adapter', './features/*'] },
  } };
  expect(allowsMissingPackedPeer({ manifest: structured, subpath: './adapter', peer: 'driver' })).toBe(true);
  expect(allowsMissingPackedPeer({ manifest: structured, subpath: './features/ready', peer: 'driver' })).toBe(true);
  expect(allowsMissingPackedPeer({ manifest: structured, subpath: './features-extra/ready', peer: 'driver' })).toBe(false);
});

it('does not treat an undeclared or installed driver as an exempt missing peer', () => {
  const required = { ...manifest, peerDependenciesMeta: {} };
  expect(allowsMissingPackedPeer({ manifest: required, subpath: './adapter', peer: 'driver' })).toBe(false);
  expect(allowsMissingPackedPeer({ manifest, subpath: './adapter', peer: 'driver', present: true })).toBe(false);
});

it('does not probe a blocked family shadowing an exported wildcard', () => {
  const withBlock = { ...manifest, exports: { './public/*': './files/*', './public/private/*': null } };
  expect(packedImportPaths({ manifest: withBlock,
    packedPaths: ['package/files/main.js', 'package/files/private/hidden.js'] })).toEqual(['./public/main.js']);
});

it('probes a declared require variant without assuming that every package has one', () => {
  const dual = { ...manifest, exports: { './features/*': { import: './module/*.js', require: './common/*.cjs' } } };
  expect(hasRequireExport({ manifest: dual, subpath: './features/ready' })).toBe(true);
  expect(hasRequireExport({ manifest, subpath: './features/ready' })).toBe(false);
});

it('resolves plugin payload files without executing their host scripts, but imports library exports', () => {
  const distribution = { name: manifest.name, jini: { kind: 'plugin-packaging' },
    exports: { './payload/*': './payload/*', './library-*': { import: './lib/*.js' }, './payload/library': './lib.js' } };
  expect(isPackedPayloadAsset({ manifest: distribution, subpath: './payload/client.js' })).toBe(true);
  expect(isPackedPayloadAsset({ manifest: distribution, subpath: './payload/library' })).toBe(false);
  expect(isPackedPayloadAsset({ manifest: distribution, subpath: './library-a' })).toBe(false);
  expect(isPackedPayloadAsset({ manifest, subpath: './payload/client.js' })).toBe(false);
});

it.each([
  ['canvas', './annotation-canvas', 'react-dom'],
  ['canvas', './sketch-editor', '@jini-ai/ui'],
  ['canvas', './html-editor', '@jini-ai/ui'],
  ['canvas', './adapters/excalidraw', '@jini-ai/ui'],
  ['canvas', './adapters/grapesjs', '@jini-ai/ui'],
  ['cms', './media/plugins/document-text/mammoth', 'mammoth'],
  ['cms', './media/plugins/document-text/unpdf', 'unpdf'],
  ['commerce', './repo', 'kysely'],
  ['commerce', './payments/ledger/sql', 'kysely'],
  ['file-processor', './read/pdf', 'unpdf'],
  ['file-processor', './read/docx', 'mammoth'],
  ['file-processor', './read/xlsx', 'exceljs'],
  ['file-processor', './write/pdf', 'pdf-lib'],
  ['file-processor', './write/pptx', 'pptxgenjs'],
  ['file-processor', './write/docx', 'docx'],
])('documents the host install for %s %s with peer %s', (directory, subpath, peer) => {
  const files = new URL(`../../packages/${directory}/`, import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('package.json', files), 'utf8')) as PackedInstallManifest;
  const readme = readFileSync(new URL('README.md', files), 'utf8');
  expect(allowsMissingPackedPeer({ manifest, subpath, peer })).toBe(true);
  expect(allowsMissingPackedPeer({ manifest, subpath: '.', peer })).toBe(false);
  // The README must identify the same opt-in entry independently of the manifest wording.
  expect(readme.split('\n\n').some(section => section.includes(subpath.slice(1)) && section.includes(peer))).toBe(true);
  // Documentation does not authorize a failed probe without the explicit manifest entry.
  const metadataWithoutSubpath = { ...manifest, jini: { optionalPeers: { [peer]: `opt-in: host adapter — Install ${peer}.` } } };
  expect(allowsMissingPackedPeer({ manifest: metadataWithoutSubpath, subpath, peer })).toBe(false);
});

it.each([
  ['./screens/email/EmailTemplateEditor', 'email.css'],
  ['./screens/media/Media', 'media.css'],
])('ships the %s stylesheet beside the built entry and marks it as a side effect', (subpath, sheet) => {
  const admin = new URL('../../packages/admin/', import.meta.url);
  const manifestUrl = new URL('package.json', admin);
  const manifest = expandManifest(JSON.parse(readFileSync(manifestUrl, 'utf8')), manifestUrl);
  const target = manifest.exports[subpath!].import as string;
  const stylesheet = `./${posix.join(posix.dirname(target), sheet!)}`;
  expect(existsSync(new URL(stylesheet, admin)), stylesheet).toBe(true);
  expect(manifest.sideEffects).toContain(stylesheet);
});

it('resolves CSS side effects without evaluating the stylesheet and reports missing assets', () => {
  const directory = fixture('packed-css-probe-');
  const name = '@jini-ai/css-probe';
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, type: 'module', exports: './index.mjs' }));
    writeFileSync(join(directory, 'index.mjs'), "import './sheet.css';");
    writeFileSync(join(directory, 'sheet.css'), 'body { display: block; }');
    writeFileSync(join(directory, 'probe-input.json'), JSON.stringify({ name, entries: [{ subpath: '.' }] }));
    cpSync(new URL('../lib/packed-install-probe.mjs', import.meta.url), join(directory, 'probe.mjs'));
    expect(run(directory, "import './probe.mjs';").status).toBe(0);
    expect(JSON.parse(readFileSync(join(directory, 'probe-result.json'), 'utf8'))).toEqual([]);
    rmSync(join(directory, 'sheet.css'));
    expect(run(directory, "import './probe.mjs';").status).toBe(0);
    expect(JSON.parse(readFileSync(join(directory, 'probe-result.json'), 'utf8'))).toEqual([
      expect.objectContaining({ subpath: '.', code: 'ERR_MODULE_NOT_FOUND', mode: 'import' }),
    ]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it('isolates npm user and global config with distinct scratch files', () => {
  const args = isolatedNpmArgs({ user: '/tmp/fixture/user.npmrc', global: '/tmp/fixture/global.npmrc' });
  expect(args).toEqual(['--userconfig=/tmp/fixture/user.npmrc', '--globalconfig=/tmp/fixture/global.npmrc']);
  expect(() => isolatedNpmArgs({ user: '/dev/null', global: '/dev/null' })).toThrow('NPM_CONFIG_DUPLICATE');
});

it('reports only the npm code and relevant package specifier from a long failure', () => {
  expect(npmFailure({ output: [
    'npm error code ETARGET',
    'npm error notarget No matching version found for @jini-ai/example@^0.7.8.',
    'npm error Log files under /private/path contain secret=do-not-print',
  ].join('\n') })).toEqual({ code: 'ETARGET', specifier: '@jini-ai/example@^0.7.8' });
  expect(npmFailure({ output: 'Exit prior to config file resolving\ncause\ndouble-loading config "/dev/null" as "global", previously loaded as "user"' }))
    .toEqual({ code: 'NPM_CONFIG_DUPLICATE' });
});

it('reports the requesting package, wanted peer range and found version from ERESOLVE', () => {
  const output = [
    'npm error code ERESOLVE',
    'npm error ERESOLVE could not resolve',
    'npm error Found: react@19.3.1 peer',
    'npm error node_modules/react',
    'npm error   peer react@"^19.3.1" from react-dom@19.3.1',
    'npm error Could not resolve dependency:',
    'npm error peer react@"^16.8 || ^17.0 || ^18.0" from @radix-ui/react-tabs@1.0.2',
    'npm error Conflicting peer dependency: react@18.3.1',
    'npm error For a full report see /private/path',
  ].join('\n');
  expect(npmFailure({ output })).toEqual({
    code: 'ERESOLVE', conflict: '@radix-ui/react-tabs@1.0.2 wants react@"^16.8 || ^17.0 || ^18.0"; found react@19.3.1',
  });
  expect(npmFailure({ output: output.replace('^16.8 || ^17.0 || ^18.0', 'file:/private/path') }))
    .toEqual({ code: 'ERESOLVE' });
});

it('prints the failing export and missing module without absolute paths or arbitrary report text', () => {
  expect(probeFailureDescription({ subpath: './tools', mode: 'import', code: 'ERR_MODULE_NOT_FOUND', specifier: '@jini-ai/example/tools' }))
    .toBe('./tools (import): ERR_MODULE_NOT_FOUND missing @jini-ai/example/tools');
  expect(probeFailureDescription({ subpath: './tools', mode: 'import', code: 'arbitrary message', specifier: '/private/path' }))
    .toBe('./tools (import): IMPORT_FAILED while loading ./tools');
  expect(probeFailureDescription({ subpath: './tools', mode: 'import', code: 'ERR_PACKAGE_PATH_NOT_EXPORTED', specifier: '@jini-ai/example/style.css' }))
    .toBe('./tools (import): ERR_PACKAGE_PATH_NOT_EXPORTED while loading @jini-ai/example/style.css');
});

it('uses candidate archives for workspace and semver siblings without installing optional peers', () => {
  const siblings = new Map([['@jini-ai/example', { archive: '/tmp/example.tgz', version: '0.7.8' }]]);
  const localManifest = { name: '@jini-ai/sample', dependencies: { '@jini-ai/example': 'workspace:^', external: '^3.0.0' } };
  expect(rewritePackedDependencies({ manifest: localManifest, siblings }).dependencies)
    .toEqual({ '@jini-ai/example': 'file:/tmp/example.tgz', external: '^3.0.0' });
  const semverPeer = { name: localManifest.name, peerDependencies: { '@jini-ai/example': '^0.7.8' } };
  expect(rewritePackedDependencies({ manifest: semverPeer, siblings }).peerDependencies)
    .toEqual({ '@jini-ai/example': 'file:/tmp/example.tgz' });
  const optional = { ...semverPeer, peerDependenciesMeta: { '@jini-ai/example': { optional: true } } };
  expect(rewritePackedDependencies({ manifest: optional, siblings }).peerDependencies).toEqual(semverPeer.peerDependencies);
  const incompatible = { ...localManifest, dependencies: { '@jini-ai/example': '^0.6.0' } };
  expect(() => rewritePackedDependencies({ manifest: incompatible, siblings })).toThrow();
});

it('packs required and documented retry siblings without adding unrelated root packages', () => {
  const names = packedSiblingClosure({
    selected: ['consumer'],
    manifests: new Map([
      ['consumer', { name: 'consumer', dependencies: { required: '*' }, peerDependencies: { optional: '*', ignored: '*' },
        peerDependenciesMeta: { optional: { optional: true }, ignored: { optional: true } },
        jini: { optionalPeerEntries: { optional: ['./adapter'] }, optionalPeers: { optional: 'opt-in: sample adapter — Install optional.' } } }],
      ['required', { name: 'required', peerDependencies: { shared: '*' } }],
      ['shared', { name: 'shared' }],
      ['optional', { name: 'optional' }],
      ['ignored', { name: 'ignored' }],
      ['unrelated', { name: 'unrelated' }],
    ]),
  });
  expect(names).toEqual(['consumer', 'required', 'shared', 'optional']);
});

it('verifies npm actually resolved installed workspace siblings from the candidate archives', () => {
  const archives = new Map([['@jini-ai/example', { archive: '/tmp/archives/example.tgz' }]]);
  const installed = { 'node_modules/external/node_modules/@jini-ai/example': { resolved: 'file:../archives/example.tgz' } };
  expect(() => assertLocalPackedSiblings({ consumer: '/tmp/consumer', installed, archives })).not.toThrow();
  Object.values(installed)[0]!.resolved = 'https://registry.npmjs.org/example/-/example-0.7.8.tgz';
  expect(() => assertLocalPackedSiblings({ consumer: '/tmp/consumer', installed, archives })).toThrow('NONLOCAL_WORKSPACE_ARCHIVE');
});


it('reads the same local archives from a pnpm lock, and rejects a sibling from the registry', () => {
  const archives = new Map([['@jini-ai/example', { archive: '/tmp/archives/example.tgz' }]]);
  const lock = (sibling: string) => pnpmInstalledPackages({ lock: `lockfileVersion: '9.0'\npackages:\n  external@3.0.0:\n    resolution: {integrity: sha512-a}\n${sibling}` });
  const local = "  '@jini-ai/example@file:../archives/example.tgz':\n    resolution: {integrity: sha512-b, tarball: file:../archives/example.tgz}\n";
  const published = "  '@jini-ai/example@0.7.8':\n    resolution: {integrity: sha512-c}\n";
  const check = (installed: ReturnType<typeof lock>) => () => assertLocalPackedSiblings({ consumer: '/tmp/consumer', installed, archives });
  expect(check(lock(local))).not.toThrow();
  for (const siblings of [published, local + published, local.replaceAll('archives/example', 'other/example')]) {
    expect(check(lock(siblings))).toThrow('NONLOCAL_WORKSPACE_ARCHIVE');
  }
  expect(() => pnpmInstalledPackages({ lock: "lockfileVersion: '9.0'\n" })).toThrow('MISSING_INSTALL_INVENTORY');
  expect(() => pnpmInstalledPackages({ lock: '' })).toThrow('MISSING_INSTALL_INVENTORY');
});

it('reports only the pnpm code and the package it names', () => {
  expect(pnpmFailure({ output: [' ERR_PNPM_NO_MATCHING_VERSION  No matching version found for @jini-ai/example@^0.7.8 while fetching it from https://token@registry.invalid/',
    'This error happened while installing a direct dependency of /private/path'].join('\n') }))
    .toEqual({ code: 'ERR_PNPM_NO_MATCHING_VERSION', specifier: '@jini-ai/example@^0.7.8' });
  expect(pnpmFailure({ output: ' ERR_PNPM_FETCH_404  GET https://registry.invalid/example: Not Found - 404\n\nexample is not in the npm registry, or you have no permission to fetch it.' }))
    .toEqual({ code: 'ERR_PNPM_FETCH_404', specifier: 'example' });
  expect(pnpmFailure({ output: 'secret=do-not-print' })).toEqual({});
});

it('keeps the settings files of the person out of a pnpm install', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'packed-pnpm-config-'));
  try {
    const [user, global] = [join(scratch, 'user.npmrc'), join(scratch, 'global.npmrc')];
    for (const path of [user, global]) writeFileSync(path, '');
    mkdirSync(join(scratch, 'personal/pnpm'), { recursive: true });
    writeFileSync(join(scratch, 'personal/pnpm/rc'), 'fetch-retries=7\n');
    writeFileSync(join(scratch, 'personal/npmrc'), 'fetch-timeout=7\n');
    const read = (args: string[], env: Record<string, string>) => ['fetch-retries', 'fetch-timeout'].map(name =>
      execFileSync('pnpm', [...args, 'config', 'get', name], { cwd: scratch, encoding: 'utf8', env: { ...process.env, ...env } }).trim());
    const personal = { XDG_CONFIG_HOME: join(scratch, 'personal'), NPM_CONFIG_USERCONFIG: join(scratch, 'personal/npmrc') };
    expect(read([], personal)).toEqual(['7', '7']);
    const isolated = pnpmInstallArgs({ archive: 'x.tgz', scratch, user, global }).filter(arg => arg.startsWith('--config.'));
    expect(read(isolated, { ...personal, ...pnpmEnv({ scratch }) })).not.toContain('7');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 30_000);

it('only prepares a React retry for explicitly declared React subpaths', () => {
  const react = { ...manifest, peerDependencies: { react: '^19', 'react-dom': '^19' },
    peerDependenciesMeta: { react: { optional: true }, 'react-dom': { optional: true } },
    jini: { optionalPeerEntries: { react: ['./screens/*'], 'react-dom': ['./screens/*'] }, optionalPeers: {
      react: 'opt-in: import @jini-ai/sample/screens/* — Install react for screens.',
      'react-dom': 'opt-in: import @jini-ai/sample/screens/* — Install react-dom for screens.',
    } },
  };
  const failures = ['.', './screens/a', './screens/nested/b', './screens-extra/a'].map(subpath => ({
    subpath, peer: 'react', code: 'ERR_MODULE_NOT_FOUND', mode: 'import',
  }));
  expect(planPackedProbeRetries({ manifest: react, failures })).toEqual({
    failed: [failures[0], failures[3]],
    retries: [{ peers: ['react', 'react-dom'], subpaths: ['./screens/a', './screens/nested/b'] }],
  });
});

it('uses declared retry peer ranges and resolves Jini peers from their compatible candidate archive', () => {
  const optional = { ...manifest, peerDependencies: { driver: '^2.1', '@jini-ai/adapter': '^0.7.8' } };
  const siblings = new Map([['@jini-ai/adapter', { version: '0.7.9', archive: '/tmp/adapter.tgz' }]]);
  expect(packedRetryDependencies({ manifest: optional, peers: [], siblings })).toEqual({});
  expect(packedRetryDependencies({ manifest: optional, peers: ['driver', '@jini-ai/adapter'], siblings }))
    .toEqual({ driver: '^2.1', '@jini-ai/adapter': 'file:/tmp/adapter.tgz' });
});

it('resolves only the declared browser bundles as assets, not ordinary browser module exports', () => {
  const consent = JSON.parse(readFileSync(new URL('../../packages/cookie-consent/package.json', import.meta.url), 'utf8')) as PackedInstallManifest;
  expect(isPackedBrowserAsset({ manifest: consent, subpath: './client.min.js' })).toBe(true);
  expect(isPackedBrowserAsset({ manifest: consent, subpath: './extensions.min.js' })).toBe(true);
  expect(isPackedBrowserAsset({ manifest: consent, subpath: './client' })).toBe(false);
  expect(isPackedBrowserAsset({ manifest: consent, subpath: './react' })).toBe(false);
  expect(probeFailureDescription({ subpath: './client.min.js', mode: 'asset', code: 'ENOENT' }))
    .toBe('./client.min.js (asset): ENOENT while loading ./client.min.js');
});

it.each([
  ['cms', ['posts/sql/repo', 'publish/transfer/sql/backstop-audit-repo', 'forms/sql', 'taxonomy/sql', 'entries/sql',
    'trash/sql', 'trash/site/adapters/marker-sql', 'posts/sql', 'trash/site/adapters/media',
    'trash/site/adapters/post', 'publish/content/sql/raw-row-sqlite', 'trash/site/adapters/redirect']],
  ['user-management', ['identity/repo', 'identity/repo.authentication', 'identity/repo.authorization', 'project-keys/sql/attachments']],
] as const)('documents the exact Kysely opt-in exports for %s', (directory, exports) => {
  const files = new URL(`../../packages/${directory}/`, import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('package.json', files), 'utf8')) as PackedInstallManifest;
  for (const entry of exports) {
    expect(allowsMissingPackedPeer({ manifest, subpath: `./${entry}`, peer: 'kysely' }), entry).toBe(true);
  }
  expect(allowsMissingPackedPeer({ manifest, subpath: '.', peer: 'kysely' })).toBe(false);
});

it('reports a second missing module after installing a declared peer for the failed export', async () => {
  const first = { subpath: './adapter', peer: 'driver', code: 'ERR_MODULE_NOT_FOUND', mode: 'import' };
  const hidden = { ...first, peer: 'undeclared' };
  const observed: unknown[] = [];
  const failed = await verifyPackedProbe({ manifest, failures: [first],
    retry: async group => { observed.push(group); return [hidden]; },
  });
  expect(observed).toEqual([{ peers: ['driver'], subpaths: ['./adapter'] }]);
  expect(failed).toEqual([hidden]);
});

it('does not let a transitively installed React peer mask a default entry import', () => {
  const directory = fixture('packed-react-probe-');
  const name = '@jini-ai/react-probe';
  const entry = { subpath: '.' };
  try {
    for (const dependency of [name, 'react']) {
      const location = join(directory, 'node_modules', dependency);
      mkdirSync(location, { recursive: true });
      writeFileSync(join(location, 'package.json'), JSON.stringify({ name: dependency, type: 'module', exports: './index.mjs' }));
      writeFileSync(join(location, 'index.mjs'), dependency === name ? "import 'react';" : 'export {};');
    }
    cpSync(new URL('../lib/packed-install-probe.mjs', import.meta.url), join(directory, 'probe.mjs'));
    writeFileSync(join(directory, 'probe-input.json'), JSON.stringify({ name, entries: [entry], blocked: ['react'] }));
    expect(run(directory, "import './probe.mjs';").status).toBe(0);
    const failures = JSON.parse(readFileSync(join(directory, 'probe-result.json'), 'utf8'));
    expect(failures).toEqual([expect.objectContaining({ ...entry, code: 'ERR_MODULE_NOT_FOUND', peer: 'react', present: false })]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it('identifies a wrapped optional import only when the probe withheld the peer', () => {
  const directory = fixture('packed-wrapped-peer-');
  const name = '@jini-ai/wrapped-peer';
  const location = join(directory, 'node_modules', name);
  try {
    mkdirSync(location, { recursive: true });
    const entries = [{ subpath: './adapter' }, { subpath: './unrelated' }];
    const exports = { './adapter': './adapter.mjs', './unrelated': './unrelated.mjs' };
    writeFileSync(join(location, 'package.json'), JSON.stringify({ name, type: 'module', exports }));
    const wrap = "throw Object.assign(new Error('Feature unavailable', { cause }), { code: cause.code });";
    writeFileSync(join(location, 'adapter.mjs'), `try { await import('kysely'); } catch (cause) { ${wrap} }`);
    writeFileSync(join(location, 'unrelated.mjs'), `const cause = Object.assign(new Error("Cannot find package 'kysely'"),
      { code: 'ERR_MODULE_NOT_FOUND', blockedPeer: 'kysely' }); ${wrap}`);
    cpSync(new URL('../lib/packed-install-probe.mjs', import.meta.url), join(directory, 'probe.mjs'));
    writeFileSync(join(directory, 'probe-input.json'), JSON.stringify({ name, entries, blocked: ['kysely'] }));
    expect(run(directory, "import './probe.mjs';").status).toBe(0);
    const failures = JSON.parse(readFileSync(join(directory, 'probe-result.json'), 'utf8'));
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatchObject({ subpath: './adapter', code: 'ERR_MODULE_NOT_FOUND', peer: 'kysely', present: false });
    expect(failures[1]).toMatchObject({ subpath: './unrelated', code: 'ERR_MODULE_NOT_FOUND' });
    expect(failures[1]).not.toHaveProperty('peer');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it('resolves bundler-conditional CSS exports without allowing private CSS paths', () => {
  const directory = fixture('packed-conditional-css-');
  const name = '@jini-ai/conditional-css';
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, type: 'module', exports: {
      '.': './index.mjs', './broken': './broken.mjs', './throws': './throws.mjs', './style.css': { production: './style.css' },
    } }));
    writeFileSync(join(directory, 'index.mjs'), `import '${name}/style.css';`);
    writeFileSync(join(directory, 'style.css'), 'body { display: block; }');
    writeFileSync(join(directory, 'broken.mjs'), `import '${name}/private.css';`);
    writeFileSync(join(directory, 'private.css'), 'body { display: block; }');
    writeFileSync(join(directory, 'throws.mjs'), "throw new TypeError('user-supplied text');");
    const entries = ['.', './broken', './throws'].map(subpath => ({ subpath }));
    writeFileSync(join(directory, 'probe-input.json'), JSON.stringify({ name, entries }));
    cpSync(new URL('../lib/packed-install-probe.mjs', import.meta.url), join(directory, 'probe.mjs'));
    expect(run(directory, "import './probe.mjs';").status).toBe(0);
    expect(JSON.parse(readFileSync(join(directory, 'probe-result.json'), 'utf8'))).toEqual([
      expect.objectContaining({ subpath: './broken', code: 'ERR_PACKAGE_PATH_NOT_EXPORTED', specifier: `${name}/private.css` }),
      expect.objectContaining({ subpath: './throws', code: 'TYPE_ERROR', specifier: `${name}/throws` }),
    ]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it('checks the Electron preload as a file, not a Node module, and leaves ordinary desktop modules executable', () => {
  const voice = JSON.parse(readFileSync(new URL('../../packages/voice/package.json', import.meta.url), 'utf8')) as PackedInstallManifest;
  expect(isPackedElectronAsset({ manifest: voice, subpath: './desktop/preload' })).toBe(true);
  expect(isPackedElectronAsset({ manifest: voice, subpath: './desktop' })).toBe(false);
  const multipleTargets = { ...voice, exports: { './desktop/preload': { electron: './preload.mjs', import: './normal.mjs' } } };
  expect(isPackedElectronAsset({ manifest: multipleTargets, subpath: './desktop/preload' })).toBe(false);

  const directory = fixture('packed-electron-');
  const name = '@jini-ai/with-preload';
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, type: 'module', exports: {
      './preload': { electron: './preload.mjs' },
    } }));
    writeFileSync(join(directory, 'preload.mjs'), "import { contextBridge } from 'electron';");
    const entries = [{ subpath: './preload', electron: true, asset: true }];
    writeFileSync(join(directory, 'probe-input.json'), JSON.stringify({ name, entries }));
    cpSync(new URL('../lib/packed-install-probe.mjs', import.meta.url), join(directory, 'probe.mjs'));
    expect(run(directory, "import './probe.mjs';").status).toBe(0);
    expect(JSON.parse(readFileSync(join(directory, 'probe-result.json'), 'utf8'))).toEqual([]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it('checks a React Native-only entry as a host file resolved by the react-native condition', () => {
  const native = {
    name: manifest.name,
    exports: { './view': { types: './view.d.ts', 'react-native': './view.js' } },
    peerDependencies: { 'react-native': '*' },
    peerDependenciesMeta: { 'react-native': { optional: true } },
    jini: {
      entries: { './view': 'react-native' },
      optionalPeerEntries: { 'react-native': ['./view'] },
      optionalPeers: { 'react-native': 'opt-in: native view; import @jini-ai/sample/view — Install react-native for the view.' },
    },
  };
  expect(isPackedNativeAsset({ manifest: native, subpath: './view' })).toBe(true);
  expect(isPackedNativeAsset({ manifest: native, subpath: '.' })).toBe(false);
  // Any Node-reachable alias - even to the SAME file - would let Node load and execute the entry.
  const withDefault = { ...native, exports: { './view': { types: './view.d.ts', 'react-native': './view.js', default: './view.js' } } };
  expect(isPackedNativeAsset({ manifest: withDefault, subpath: './view' })).toBe(false);
  const withImport = { ...native, exports: { './view': { types: './view.d.ts', 'react-native': './view.js', import: './view.js' } } };
  expect(isPackedNativeAsset({ manifest: withImport, subpath: './view' })).toBe(false);
  // React Native is a host peer: the native entry needs the structured opt-in record, not prose.
  expect(isPackedNativeAsset({ manifest: { ...native, jini: { ...native.jini, optionalPeerEntries: {} } }, subpath: './view' })).toBe(false);
});

it('resolves a native-only export with the react-native condition without executing it', () => {
  const directory = fixture('packed-native-probe-');
  const name = '@jini-ai/native-probe';
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, type: 'module', exports: { './view': { 'react-native': './view.mjs' } } }));
    // Importing this in Node would fail: react-native is absent and its Flow source cannot be parsed.
    writeFileSync(join(directory, 'view.mjs'), "import 'react-native'; export const view = 1;");
    writeFileSync(join(directory, 'probe-input.json'), JSON.stringify({ name, entries: [{ subpath: './view', native: true, asset: true }] }));
    cpSync(new URL('../lib/packed-install-probe.mjs', import.meta.url), join(directory, 'probe.mjs'));
    expect(run(directory, "import './probe.mjs';").status).toBe(0);
    expect(JSON.parse(readFileSync(join(directory, 'probe-result.json'), 'utf8'))).toEqual([]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it('classifies the real app-modules native entry as a native asset, not its universal entries', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../packages/rn-app-modules/package.json', import.meta.url), 'utf8')) as PackedInstallManifest;
  expect(isPackedNativeAsset({ manifest, subpath: './notifications' })).toBe(true);
  expect(isPackedNativeAsset({ manifest, subpath: './notifications/core' })).toBe(false);
  expect(isPackedNativeAsset({ manifest, subpath: './notifications/testing' })).toBe(false);
  expect(allowsMissingPackedPeer({ manifest, subpath: './notifications', peer: 'react-native' })).toBe(true);
  expect(allowsMissingPackedPeer({ manifest, subpath: './notifications', peer: 'react' })).toBe(true);
  expect(allowsMissingPackedPeer({ manifest, subpath: './notifications/core', peer: 'react' })).toBe(false);
});

it('bundles the explicit browser module without evaluating its window access or hiding an undeclared dependency', () => {
  const canvas = JSON.parse(readFileSync(new URL('../../packages/canvas/package.json', import.meta.url), 'utf8')) as PackedInstallManifest;
  expect(isPackedBrowserModule({ manifest: canvas, subpath: './adapters/excalidraw' })).toBe(true);
  expect(isPackedBrowserModule({ manifest: canvas, subpath: './adapters/grapesjs' })).toBe(false);
  expect(isPackedBrowserModule({ manifest: canvas, subpath: '.' })).toBe(false);

  const consumer = fixture('packed-browser-');
  const name = '@jini-ai/browser-probe';
  const subpath = './adapter';
  try {
    writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name, type: 'module', exports: {
      [subpath]: { browser: './index.mjs' }, './style.css': { production: './style.css' },
    } }));
    writeFileSync(join(consumer, 'index.mjs'), `import '${name}/style.css'; export const page = window.location;`);
    writeFileSync(join(consumer, 'style.css'), 'body { display: block; }');
    expect(probePackedBrowserImport({ consumer, name, subpath })).toEqual([]);
    writeFileSync(join(consumer, 'index.mjs'), "import 'undeclared-dependency'; export const page = window.location;");
    expect(probePackedBrowserImport({ consumer, name, subpath })).toEqual([
      expect.objectContaining({ subpath, code: 'ERR_MODULE_NOT_FOUND', specifier: 'undeclared-dependency', peer: 'undeclared-dependency' }),
    ]);
  } finally { rmSync(consumer, { recursive: true, force: true }); }
});

it('does not admit a hoisted optional peer in a browser bundle until its retry', () => {
  const consumer = fixture('packed-browser-peer-');
  const name = '@jini-ai/browser-probe';
  const subpath = './adapter';
  const driver = join(consumer, 'node_modules', 'optional-driver');
  try {
    mkdirSync(driver, { recursive: true });
    writeFileSync(join(driver, 'package.json'), JSON.stringify({ name: 'optional-driver', exports: { './leaf': './leaf.mjs' } }));
    writeFileSync(join(driver, 'leaf.mjs'), 'export const enabled = true;');
    writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name, exports: { [subpath]: { browser: './index.mjs' } } }));
    writeFileSync(join(consumer, 'index.mjs'), "export { enabled } from 'optional-driver/leaf';");
    expect(probePackedBrowserImport({ consumer, name, subpath }, { blocked: ['optional-driver'] })).toEqual([
      { subpath, code: 'ERR_MODULE_NOT_FOUND', specifier: 'optional-driver/leaf', peer: 'optional-driver', present: false, mode: 'browser' },
    ]);
    expect(probePackedBrowserImport({ consumer, name, subpath })).toEqual([]);
  } finally { rmSync(consumer, { recursive: true, force: true }); }
});

it('keeps the Excalidraw retry on React 18 without narrowing the other Canvas editors', () => {
  const canvas = JSON.parse(readFileSync(new URL('../../packages/canvas/package.json', import.meta.url), 'utf8')) as PackedInstallManifest;
  const siblings = new Map();
  const peers = ['react', 'react-dom'];
  expect(packedRetryDependencies({ manifest: canvas, peers, siblings }, { subpath: './adapters/excalidraw' }))
    .toEqual({ react: '^18.3.1', 'react-dom': '^18.3.1' });
  expect(packedRetryDependencies({ manifest: canvas, peers, siblings }, { subpath: './annotation-canvas' }))
    .toEqual({ react: '^18.3.0 || ^19.0.0', 'react-dom': '^18.3.0 || ^19.0.0' });
  expect(allowsMissingPackedPeer({ manifest: canvas, peer: 'react-dom', subpath: './adapters/excalidraw' })).toBe(true);
});

it('does not pool opt-in entries with different peer ranges or extend the published peer range', () => {
  const entries = { ...manifest, peerDependencies: { react: '^18 || ^19' }, peerDependenciesMeta: { react: { optional: true } },
    jini: { optionalPeerEntries: { react: ['./editor/*'] },
      optionalPeers: { react: 'opt-in: import @jini-ai/sample/editor/* — Install react for editors.' },
      optionalPeerRanges: { './editor/old': { react: '^18' }, './editor/invalid': { react: '^20' } } },
  };
  const failures = ['./editor/old', './editor/new'].map(subpath => ({
    subpath, peer: 'react', code: 'ERR_MODULE_NOT_FOUND', mode: 'import',
  }));
  expect(planPackedProbeRetries({ manifest: entries, failures }).retries.map(group => group.subpaths))
    .toEqual([['./editor/old'], ['./editor/new']]);
  expect(() => packedRetryDependencies({ manifest: entries, peers: ['react'], siblings: new Map() }, { subpath: './editor/invalid' }))
    .toThrow('INVALID_SUBPATH_PEER_RANGE');
});

it('rejects an undeclared sibling import that Node can resolve through another dependency', () => {
  const consumer = fixture('packed-direct-dependency-');
  const name = '@jini-ai/sample';
  const sibling = '@jini-ai/leaf';
  const bridge = '@jini-ai/bridge';
  const source = `export { value } from '${sibling}/leaf';`;
  const owner = { name, type: 'module', exports: './index.mjs', dependencies: { [bridge]: '*' },
    devDependencies: { [sibling]: '*' } };
  try {
    writeFileSync(join(consumer, 'package.json'), JSON.stringify(owner));
    writeFileSync(join(consumer, 'index.mjs'), source);
    const leaf = join(consumer, 'node_modules', sibling);
    mkdirSync(leaf, { recursive: true });
    writeFileSync(join(leaf, 'package.json'), JSON.stringify({ name: sibling, type: 'module', exports: { './leaf': './leaf.js' } }));
    writeFileSync(join(leaf, 'leaf.js'), 'export const value = 1;');
    const bridgeRoot = join(consumer, 'node_modules', bridge);
    mkdirSync(bridgeRoot, { recursive: true });
    writeFileSync(join(bridgeRoot, 'package.json'), JSON.stringify({ name: bridge, dependencies: { [sibling]: '*' } }));
    expect(run(consumer, "import './index.mjs';").status).toBe(0);
    const archive = { packedPaths: ['package/index.mjs'], readSource: () => source };
    expect(() => assertPackedSiblingImports({ ...archive, manifest: owner })).toThrow('UNDECLARED_SIBLING_IMPORT');
    expect(() => assertPackedSiblingImports({ ...archive, manifest: { ...owner, peerDependencies: { [sibling]: '*' } } })).not.toThrow();
  } finally { rmSync(consumer, { recursive: true, force: true }); }
});

it('blocks every unadmitted optional peer, even if it is not a framework', () => {
  const host = { ...manifest, peerDependencies: { ...manifest.peerDependencies, react: '^19', required: '*' },
    peerDependenciesMeta: { ...manifest.peerDependenciesMeta, react: { optional: true }, required: { optional: false } } };
  expect(blockedPackedPeers({ manifest: host, peers: ['driver'] })).toEqual(['second', 'react']);
});

it('fails a packed use whose program version or turn is not the expected one', async () => {
  const consumer = mkdtempSync(join(tmpdir(), 'packed-use-'));
  const use = packedUses.get('@jini-ai/agent-harness')!;
  const input = { consumer, dependencies: { 'opencode-ai': '1.2.3' } };
  const answer = (seen: object) => ({ runNode: async () => JSON.stringify(seen) });
  try {
    await use(input, answer({ version: '1.2.3', reason: 'done', text: 'packed reply' }));
    await expect(use(input, answer({ version: '1.2.4', reason: 'error', text: 'packed reply' })))
      .rejects.toMatchObject({ code: 'PACKED_USE_MISMATCH', detail: 'version, reason' });
  } finally { rmSync(consumer, { recursive: true, force: true }); }
});
