import { expect, it } from 'vitest';
import { verifyPackageLock } from '../package-lock.js';

const registry = 'https://packages.example.test/npm';
const tarball = { resolved: `${registry}/pkg/-/pkg-1.0.0.tgz` };
const refused = { ok: false, reason: 'unapproved-resolution' };

const makeLock = (packages: Record<string, unknown>, legacy?: unknown): string => JSON.stringify({
  lockfileVersion: legacy === undefined ? 3 : 2,
  packages: { '': {}, ...packages },
  dependencies: legacy,
});

const check = (entry: unknown, allowedRegistries = [registry]) => verifyPackageLock({
  lockfileText: makeLock({ 'node_modules/pkg': entry }), allowedRegistries,
});

it('accepts package tarballs from multiple injected origins and path prefixes', () => {
  const otherRegistry = 'https://other.example.test:8443';
  const lockfileText = makeLock({
    'node_modules/pkg': tarball,
    'node_modules/@scope/other': { resolved: `${otherRegistry}/@scope%2Fother/-/other-1.0.0.tgz?download=1` },
  });
  expect(verifyPackageLock({ lockfileText, allowedRegistries: [registry, otherRegistry] }, {
    requiredPackages: ['pkg', '@scope/other'],
  })).toEqual({ ok: true });
});

it.each([
  'https://evil.example.test/npm/pkg.tgz', 'http://packages.example.test/npm/pkg.tgz',
  'https://packages.example.test:8443/npm/pkg.tgz', 'https://packages.example.test/npm-other/pkg.tgz',
  'https://packages.example.test/npm/../elsewhere/pkg.tgz', 'https://packages.example.test/npm/%2e%2e/elsewhere/pkg.tgz',
  'https://packages.example.test/npm/pkg%2Felsewhere.tgz', 'https://packages.example.test/npm/pkg%5Celsewhere.tgz',
  'https://packages.example.test/npm/pkg%252felsewhere.tgz', 'https://user:secret@packages.example.test/npm/pkg.tgz',
  'https://packages.example.test/npm/pkg.tgz#fragment', 'https://packages.example.test/npm/pkg.tgz#',
  'https://packages.example.test/npm/pkg\\elsewhere.tgz', 'https://packages.example.test/npm/',
  '//packages.example.test/npm/pkg.tgz', 'file:../local.tgz', 'git+https://packages.example.test/npm/pkg', '../local',
])('rejects a resolution outside registry policy (%s)', (resolved) => {
  expect(check({ resolved })).toEqual(refused);
});

it.each([{}, null, { resolved: 42 }, { ...tarball, link: true }])('rejects missing or linked installs (%j)', (entry) => {
  expect(check(entry)).toEqual(refused);
});

it.each([
  '', 'https://secret@packages.example.test/npm', 'https://packages.example.test/npm?query=1',
  'https://packages.example.test/npm#', 'https://packages.example.test/npm%2Fpath', 'file:///tmp/registry',
])('fails closed on invalid registry configuration (%s)', (value) => {
  expect(check(tarball, [registry, value])).toEqual({ ok: false, reason: 'invalid-registry' });
});

it('requires a nonempty allowlist and the requested direct package entries', () => {
  expect(check(tarball, [])).toEqual({ ok: false, reason: 'invalid-registry' });
  const lockfileText = makeLock({ 'node_modules/pkg': tarball, 'node_modules/pkg/node_modules/missing': tarball });
  expect(verifyPackageLock({ lockfileText, allowedRegistries: [registry] }, { requiredPackages: ['missing'] }))
    .toEqual({ ok: false, reason: 'missing-package' });
  expect(verifyPackageLock({ lockfileText, allowedRegistries: [registry] }, { requiredPackages: ['pkg/node_modules/missing'] }))
    .toEqual({ ok: false, reason: 'missing-package' });
});

it.each(['{', 'null', '{"lockfileVersion":1,"packages":{"":{}}}', '{"lockfileVersion":3,"packages":[]}'])
  ('requires a verifiable v2/v3 package tree (%s)', (lockfileText) => {
    expect(verifyPackageLock({ lockfileText, allowedRegistries: [registry] })).toEqual({ ok: false, reason: 'invalid-lockfile' });
  });

it('exempts only the root and bundles covered by a verified parent tarball', () => {
  const child = 'node_modules/pkg/node_modules/bundled';
  const orphan = makeLock({ [child]: { inBundle: true } });
  const bundled = makeLock({ 'node_modules/pkg': tarball, [child]: { inBundle: true } });
  const external = makeLock({ 'node_modules/pkg': tarball, [child]: { inBundle: true, resolved: '../bundle' } });
  for (const lockfileText of [orphan, external, makeLock({ '': { ...tarball, link: true } })]) {
    expect(verifyPackageLock({ lockfileText, allowedRegistries: [registry] })).toEqual(refused);
  }
  expect(verifyPackageLock({ lockfileText: bundled, allowedRegistries: [registry] })).toEqual({ ok: true });
});

it('checks the v2 legacy tree as well, including nested resolutions and bundled entries', () => {
  const packages = {
    'node_modules/pkg': tarball,
    'node_modules/pkg/node_modules/bundled': { inBundle: true },
  };
  const verifyLegacy = (entry: unknown) => verifyPackageLock({
    lockfileText: makeLock(packages, { pkg: { ...tarball, dependencies: { bundled: entry } } }),
    allowedRegistries: [registry],
  });
  expect(verifyLegacy({ bundled: true })).toEqual({ ok: true });
  expect(verifyLegacy({ bundled: true, resolved: 'file:../elsewhere' })).toEqual(refused);
  expect(verifyLegacy({ version: '1.0.0' })).toEqual(refused);
  expect(verifyLegacy({ dependencies: [] })).toEqual(refused);
});
