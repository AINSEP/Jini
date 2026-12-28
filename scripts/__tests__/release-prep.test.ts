import { describe, expect, it } from 'vitest';
import {
  trialVersion,
  assertNextVersion, bumpLockfile, bumpManifest, bumpPluginVersion, changedPluginIds, driftedPluginIds, foldChangelog,
  parseChangeset, planPluginBumps, selectLockstep, splitChangesets, verifyRelease,
  type Manifest, type VerifyInput,
} from '../lib/release-prep-plan.js';

const manifest = (path: string, body: Record<string, unknown>): Manifest => ({ path, text: `${JSON.stringify(body, null, 2)}\n` });
const core = manifest('packages/core/package.json', { name: '@jini-ai/core', version: '1.0.0' });
const forms = manifest('packages/forms/package.json', { name: '@jini-ai/forms', version: '0.7.0' });
const fixture = manifest('packages/fixture/package.json', { name: '@jini-ai/fixture', version: '1.0.0', private: true });
const distribution = manifest('packages/provider-plugins/package.json', {
  name: '@jini-ai/provider-plugins',
  version: '1.0.0',
  exports: { './xai': './plugins/xai/1.0.0/jini.plugin.json' },
  peerDependencies: { '@jini-ai/core': '^0.9.9' },
  devDependencies: { '@jini-ai/core': '^0.7.0' },
});
const lockstep = new Set(['@jini-ai/core', '@jini-ai/provider-plugins']);
const bump = { current: '1.0.0', next: '1.0.1', lockstep };

describe('release version and package set', () => {
  it('tries an install at the next patch unless the checkout already carries an unpublished version', () => {
    expect(trialVersion({ current: '0.7.9', published: true })).toBe('0.7.10');
    expect(trialVersion({ current: '0.7.10', published: false })).toBeUndefined();
  });

  it.each(['1.0.0', '0.9.0', 'next'])('rejects %s after 1.0.0', next => {
    expect(() => assertNextVersion({ current: '1.0.0', next })).toThrow(next);
  });

  it('takes public packages on the current version and lists other public versions', () => {
    const { lockstep: members, others } = selectLockstep({ manifests: [core, forms, fixture], current: '1.0.0' });
    expect(members).toEqual([core]);
    expect(others).toEqual([{ name: '@jini-ai/forms', version: '0.7.0' }]);
  });
});

describe('version coupling', () => {
  it('moves the version, export paths and distribution peers, keeping older floors', () => {
    expect(JSON.parse(bumpManifest(distribution, bump))).toEqual({
      name: '@jini-ai/provider-plugins',
      version: '1.0.1',
      exports: { './xai': './plugins/xai/1.0.1/jini.plugin.json' },
      peerDependencies: { '@jini-ai/core': '^1.0.1' },
      devDependencies: { '@jini-ai/core': '^0.7.0' },
    });
  });

  it('moves only lockfile specifiers that name the outgoing version', () => {
    const lock = "      '@jini-ai/core':\n        specifier: ^1.0.0\n      other:\n        specifier: ^1.0.0\n";
    expect(bumpLockfile(lock, bump)).toBe("      '@jini-ai/core':\n        specifier: ^1.0.1\n      other:\n        specifier: ^1.0.0\n");
  });
});

describe('changeset folding', () => {
  const changeset = parseChangeset({ file: '.changeset/a.md', text: '---\n"@jini-ai/core": patch\n---\n\nFirst line.\n\nSecond line.\n' })!;

  it('reads the packages and joins paragraphs into one bullet', () => {
    expect(changeset).toEqual({ file: '.changeset/a.md', packages: ['@jini-ai/core'], entry: '- First line. Second line.' });
    expect(parseChangeset({ file: '.changeset/README.md', text: '# Changesets\n' })).toBeNull();
  });

  it('prepends the version section below the title', () => {
    expect(foldChangelog({ text: '# Changelog\n\n## 1.0.0\n\n- Old.\n', version: '1.0.1', entries: [changeset.entry] }))
      .toBe('# Changelog\n\n## 1.0.1\n\n- First line. Second line.\n\n## 1.0.0\n\n- Old.\n');
  });

  it('takes over an Unreleased section', () => {
    expect(foldChangelog({ text: '## Unreleased\n\n- Waiting.\n', version: '1.0.1', entries: ['- New.'] }))
      .toBe('## 1.0.1\n\n- New.\n\n- Waiting.\n');
  });

  it('does not add an entry the changelog already holds', () => {
    const text = '## 1.0.0\n\n- First line. Second line.\n';
    expect(foldChangelog({ text, version: '1.0.1', entries: [changeset.entry] })).toBe(text);
  });

  it('leaves a changeset naming a package outside the lockstep set for a person', () => {
    const outside = { file: '.changeset/b.md', packages: ['@jini-ai/core', '@jini-ai/forms'], entry: '- B.' };
    expect(splitChangesets({ changesets: [changeset, outside], lockstep })).toEqual({ foldable: [changeset], manual: [outside] });
  });
});

describe('changed agent plugins', () => {
  it('counts only published files of known plugins', () => {
    const changed = changedPluginIds({
      changedFiles: ['plugins/office/page.mjs', 'plugins/sheets/a.test.mjs', 'plugins/src/x.ts', 'elsewhere/office/a'],
      root: 'plugins', ids: ['office', 'sheets'], isPublished: ({ path }) => !path.includes('.test.'),
    });
    expect([...changed]).toEqual(['office']);
  });

  it('advances changed plugins once, never new or unchanged ones', () => {
    expect(planPluginBumps([
      { id: 'stale', changed: true, baseVersion: '0.1.0', version: '0.1.0' },
      { id: 'done', changed: true, baseVersion: '0.1.0', version: '0.2.0' },
      { id: 'new', changed: true, version: '0.1.0' },
      { id: 'same', changed: false, baseVersion: '0.1.0', version: '0.1.0' },
    ])).toEqual([{ id: 'stale', from: '0.1.0', to: '0.1.1' }]);
  });

  it('updates the manifest and tests that restate the version', () => {
    const version = { from: '0.1.0', to: '0.1.1' };
    expect(bumpPluginVersion({ text: '{ "version": "0.1.0" }', ...version })).toBe('{ "version": "0.1.1" }');
    expect(bumpPluginVersion({ text: "{ version: '0.1.0', other: '0.1.0' }", ...version })).toBe("{ version: '0.1.1', other: '0.1.0' }");
  });

  it('finds agent payloads whose digests differ from the release', () => {
    const entry = (id: string, hash: string) => ({ id, kind: 'agent', version: '1.0.0', expectedDigests: { 'a.cjs': hash } });
    expect([...driftedPluginIds({ released: [entry('a', '1'), entry('b', '1')], built: [entry('a', '2'), entry('b', '1'), entry('c', '1')] })])
      .toEqual(['a']);
  });
});

describe('release verification', () => {
  const released = manifest('packages/core/package.json', { name: '@jini-ai/core', version: '1.0.1' });
  const consistent: VerifyInput = {
    current: '1.0.0', next: '1.0.1', lockstep,
    manifests: [released, { ...distribution, text: bumpManifest(distribution, bump) }],
    lockfile: '', pendingChangesets: [],
    plugins: [{ id: 'office', changed: true, baseVersion: '0.1.0', version: '0.1.1' }],
    pluginCatalog: [{ id: 'office', kind: 'agent', version: '1.0.1', pluginVersion: '0.1.1' }],
    providerCatalog: [{ id: 'xai', version: '1.0.1' }],
  };

  it('accepts a consistent release', () => {
    expect(verifyRelease(consistent)).toEqual([]);
  });

  it.each<[string, Partial<VerifyInput>, string]>([
    ['a leftover version', { manifests: [core] }, 'packages/core/package.json: version: found 1.0.0, expected 1.0.1'],
    ['a stale export path and peer', { manifests: [released, distribution] }, './plugins/xai/1.0.0/jini.plugin.json'],
    ['a peer range mismatch', { manifests: [released, distribution] }, '@jini-ai/core: ^0.9.9 must be ^1.0.1'],
    ['a lockfile specifier', { lockfile: "'@jini-ai/core':\n  specifier: ^1.0.0\n" }, 'specifier of @jini-ai/core: found 1.0.0'],
    ['a remaining changeset', { pendingChangesets: ['.changeset/a.md'] }, '.changeset/a.md: changeset: found still present'],
    ['an unadvanced plugin', { plugins: [{ id: 'office', changed: true, baseVersion: '0.1.1', version: '0.1.1' }] },
      'office/plugin.json: version (plugin files changed): found 0.1.1, expected above 0.1.1'],
    ['a stale plugin catalog', { pluginCatalog: [{ id: 'office', kind: 'agent', version: '1.0.1', pluginVersion: '0.1.0' }] },
      'agent:office.pluginVersion: found 0.1.0, expected 0.1.1'],
    ['a stale provider catalog', { providerCatalog: [{ id: 'xai', version: '1.0.0' }] }, 'provider:xai.version: found 1.0.0'],
  ])('reports %s', (_label, drift, message) => {
    expect(verifyRelease({ ...consistent, ...drift }).join('\n')).toContain(message);
  });
});
