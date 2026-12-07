import { expect, it } from 'vitest';
import { allowsMissingPackedPeer, hasRequireExport, isPackedPayloadAsset, packedImportPaths } from '../lib/packed-install-policy.js';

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
  jini: { optionalPeers: { driver: 'opt-in: import @jini-ai/sample/adapter — Install driver for this adapter.' } },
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

it('allows only the named absent optional peer on its documented opt-in subpath', () => {
  expect(allowsMissingPackedPeer({ manifest, subpath: './adapter', peer: 'driver' })).toBe(true);
  expect(allowsMissingPackedPeer({ manifest, subpath: '.', peer: 'driver' })).toBe(false);
  expect(allowsMissingPackedPeer({ manifest, subpath: './adapter', peer: 'second' })).toBe(false);
  expect(allowsMissingPackedPeer({ manifest, subpath: './adapter/other', peer: 'driver' })).toBe(false);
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
