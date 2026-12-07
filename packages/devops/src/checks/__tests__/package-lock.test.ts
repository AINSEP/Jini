import { expect, it } from 'vitest';
import { verifyPackageLock } from '../package-lock.js';

const registry = 'https://packages.example.test/npm';
const tarball = { resolved: `${registry}/pkg/-/pkg-1.0.0.tgz` };
const refused = (entry: string) => ({ ok: false, reason: 'unapproved-resolution', entry });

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
  expect(check({ resolved })).toEqual(refused('packages["node_modules/pkg"]'));
});

it.each([{}, null, { resolved: 42 }, { ...tarball, link: true }])('rejects missing or linked installs (%j)', (entry) => {
  expect(check(entry)).toEqual(refused('packages["node_modules/pkg"]'));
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
    .toEqual({ ok: false, reason: 'missing-package', entry: 'packages["node_modules/missing"]' });
  expect(verifyPackageLock({ lockfileText, allowedRegistries: [registry] }, { requiredPackages: ['pkg/node_modules/missing'] }))
    .toEqual({ ok: false, reason: 'missing-package', entry: 'requiredPackages entry #1' });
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
  const root = makeLock({ '': { ...tarball, link: true } });
  for (const [lockfileText, entry] of [[orphan, `packages["${child}"]`], [external, `packages["${child}"]`], [root, 'packages[""]']] as const) {
    expect(verifyPackageLock({ lockfileText, allowedRegistries: [registry] })).toEqual(refused(entry));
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
  const rejectedBundle = refused('legacy dependencies (node_modules/pkg/node_modules/bundled)');
  expect(verifyLegacy({ bundled: true, resolved: 'file:../elsewhere' })).toEqual(rejectedBundle);
  expect(verifyLegacy({ version: '1.0.0' })).toEqual(rejectedBundle);
  expect(verifyLegacy({ dependencies: [] })).toEqual(rejectedBundle);
});

it('locates the first rejected modern entry without including its resolution', () => {
  const lockfileText = makeLock({
    'node_modules/pkg': tarball,
    'node_modules/pkg/node_modules/@scope/child': { resolved: 'https://user:secret@elsewhere.example.test/child.tgz' },
    'node_modules/other': {},
  });
  expect(verifyPackageLock({ lockfileText, allowedRegistries: [registry] })).toEqual({
    ok: false, reason: 'unapproved-resolution', entry: 'packages["node_modules/pkg/node_modules/@scope/child"]',
  });
});

it('uses a positional locator for an untrusted legacy key', () => {
  const lockfileText = makeLock({ 'node_modules/pkg': tarball }, { pkg: {
    ...tarball, dependencies: { 'https://secret@elsewhere.example.test/': { ...tarball } },
  } });
  expect(verifyPackageLock({ lockfileText, allowedRegistries: [registry] })).toEqual({
    ok: false, reason: 'unapproved-resolution', entry: 'legacy dependencies entry #2',
  });
});
