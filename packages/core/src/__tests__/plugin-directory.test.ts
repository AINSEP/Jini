import { describe, expect, it } from 'vitest';
import { assertPluginIdentityAvailable, createPluginLookupFacade, createPluginLookup, readPluginIdentity, validatePluginIdentity } from '../../plugin-directory.js';

describe('publisher identity and live host discovery (owner 2026-10-09)', () => {
  it('reads a legacy identity extension only when explicitly configured', () => {
    const manifest = { name: 'site-rules', extensions: { previous: { id: 'publisher/site-rules', provides: ['content-analysis'] } } };
    expect(validatePluginIdentity({ manifest, namespace: 'current', legacyNamespace: 'previous' }).errors, 'the configured legacy extension must validate').toEqual([]);
    expect(readPluginIdentity({ manifest, namespace: 'current', legacyNamespace: 'previous' }), 'the configured legacy extension must supply identity and capabilities').toMatchObject({ id: 'publisher/site-rules', provides: ['content-analysis'] });
    expect(readPluginIdentity({ manifest, namespace: 'current' }).id, 'an unconfigured legacy extension must keep the existing unknown identity').toBe('unknown/site-rules');
  });

  it('uses the current extension for both identity and capabilities when both exist', () => {
    const manifest = { name: 'site-rules', extensions: {
      current: { id: 'current/site-rules', provides: ['current-analysis'] },
      previous: { id: 'publisher/site-rules', provides: ['content-analysis'] },
    } };
    expect(readPluginIdentity({ manifest, namespace: 'current', legacyNamespace: 'previous' }), 'the current extension must own both identity and capabilities').toMatchObject({ id: 'current/site-rules', provides: ['current-analysis'] });
  });

  it('refuses a null current extension even when the legacy extension is valid', () => {
    const manifest = { name: 'site-rules', extensions: { current: null, previous: { id: 'publisher/site-rules', provides: ['content-analysis'] } } };
    expect(validatePluginIdentity({ manifest, namespace: 'current', legacyNamespace: 'previous' }).errors, 'a null current extension must retain the extension shape error').toEqual(['Plugin identity extension must be an object.']);
    expect(() => readPluginIdentity({ manifest, namespace: 'current', legacyNamespace: 'previous' }), 'reading must throw the current extension shape error').toThrow(new TypeError('Plugin identity extension must be an object.'));
  });

  it('returns only copied metadata even when an injected source carries host services and paths', async () => {
    const source = { id: 'example/github', version: '1.0.0', enabled: true, family: 'agent-plugin', localId: 'github', keywords: ['repo'], provides: ['source-control'], packageRoot: '/private/package', hostService: () => 'private' };
    const lookup = createPluginLookup({ listPlugins: async () => [source] });
    const result = await lookup.getPlugin({ id: 'example/github' });
    expect(result).toEqual({ id: 'example/github', version: '1.0.0', enabled: true, family: 'agent-plugin', localId: 'github', keywords: ['repo'], provides: ['source-control'] });
    (result!.keywords as string[]).push('consumer-only');
    expect(source.keywords).toEqual(['repo']);
  });
  it('exposes only metadata methods on a plugin SDK even if its host carries mutation ports', async () => {
    const host = { ...createPluginLookup({ listPlugins: async () => [] }), getHostCapability: () => { throw new Error('must not be exposed'); }, withInstallIdentity: () => { throw new Error('must not be exposed'); } };
    const facade = createPluginLookupFacade({ lookup: host });
    expect(Object.keys(facade).sort()).toEqual(['findProviders', 'getPlugin']);
    expect(await facade.getPlugin({ id: 'missing/plugin' })).toBeNull();
    expect(await facade.findProviders({ capability: 'source-control' })).toEqual([]);
  });

  it('permits a legacy slot to acquire its publisher id, but refuses takeover and cross-family duplication', () => {
    const candidate = { id: 'example/github', family: 'agent-plugin', localId: 'github' };
    const provider = { ...candidate, id: 'unknown/github', version: '1.0.0', enabled: false, provides: [], keywords: [] };
    expect(() => assertPluginIdentityAvailable({ candidate, installed: [provider] })).not.toThrow();
    expect(() => assertPluginIdentityAvailable({ candidate, installed: [{ ...provider, id: 'vendor/github' }] })).toThrow("Plugin 'github' belongs to a different publisher identity.");
    expect(() => assertPluginIdentityAvailable({ candidate, installed: [{ ...provider, id: 'example/github', family: 'site-runtime' }] })).toThrow("Duplicate plugin id 'example/github'.");
  });
  it('gives a bundled plugin its jini id only when the host declares no section of its own', () => {
    const manifest = { name: 'charts', extensions: { jini: { id: 'jini/charts' } } };
    expect(readPluginIdentity({ manifest, namespace: 'example' }, { bundled: true })).toEqual({ id: 'jini/charts', keywords: [], provides: [], warnings: [] });
    expect(readPluginIdentity({ manifest, namespace: 'example' }, { bundled: false }).id, 'a plugin someone added cannot take a jini id').toBe('unknown/charts');
    expect(readPluginIdentity({ manifest, namespace: 'example' }).id).toBe('unknown/charts');
    const own = { name: 'charts', extensions: { jini: { id: 'jini/charts' }, example: { id: 'example/charts' } } };
    expect(readPluginIdentity({ manifest: own, namespace: 'example' }, { bundled: true }).id).toBe('example/charts');
  });

  it('keeps legacy manifests usable with an explicit warning', () => {
    expect(readPluginIdentity({ manifest: { name: 'github' }, namespace: 'example' })).toEqual({
      id: 'unknown/github', keywords: [], provides: [], warnings: ["Plugin 'github' has no publisher-qualified id; using 'unknown/github'."],
    });
  });

  it('preserves a legacy site storage id accepted by the old manifest grammar', () => {
    expect(readPluginIdentity({ manifest: { name: 'Display title' }, name: 'legacy--plugin', namespace: 'example' }).id).toBe('unknown/legacy--plugin');
  });

  it('separates publisher identity from version and permission capabilities', () => {
    expect(readPluginIdentity({ namespace: 'example', manifest: {
      name: 'github', version: '1.2.3', capabilities: ['content:read'], keywords: ['repository'],
      extensions: { example: { id: 'example/github', provides: ['source-control', 'deploy-target:fly'] } },
    } })).toEqual({ id: 'example/github', keywords: ['repository'], provides: ['source-control', 'deploy-target:fly'], warnings: [] });
  });

  it.each(['github', '../github', 'Example/github', 'example/github/extra', 'example//github', 'example/github@1.0', 'example/../github'])('rejects malformed id %s', id => {
    expect(validatePluginIdentity({ namespace: 'example', manifest: { extensions: { example: { id } } } }).errors).toEqual(['Plugin id must have the form publisher/name (lowercase letters, digits, dots and hyphens).']);
  });

  it('rejects partial invalid declarations rather than dropping malformed capabilities', () => {
    expect(validatePluginIdentity({ namespace: 'example', manifest: { keywords: ['valid', 4], extensions: { example: { id: 'example/github', provides: ['source-control', false] } } } }).errors).toEqual([
      'Plugin provides must be an array of capability names.',
    ]);
    expect(validatePluginIdentity({ namespace: 'example', manifest: { extensions: { example: [] } } }).errors).toEqual(['Plugin identity extension must be an object.']);
  });

  it('reads both families afresh, includes disabled installs, and scopes enabled filtering explicitly', async () => {
    let enabled = false;
    const lookup = createPluginLookup({ listPlugins: async () => [
      { id: 'example/github', version: '1.0.0', enabled, family: 'agent-plugin', localId: 'github', provides: ['source-control'], keywords: ['repo'] },
      { id: 'github/github', version: '2.0.0', enabled: true, family: 'site-runtime', localId: 'vendor-github', provides: ['source-control'], keywords: [] },
    ] });
    expect((await lookup.findProviders({ capability: 'source-control' })).map(p => p.id)).toEqual(['example/github', 'github/github']);
    expect((await lookup.findProviders({ capability: 'source-control' }, { enabledOnly: true })).map(p => p.id)).toEqual(['github/github']);
    expect(await lookup.getPlugin({ id: 'example/github' })).toEqual({ id: 'example/github', version: '1.0.0', enabled: false, family: 'agent-plugin', localId: 'github', provides: ['source-control'], keywords: ['repo'] });
    enabled = true;
    expect((await lookup.getPlugin({ id: 'example/github' }))?.enabled).toBe(true);
    expect(await lookup.getPlugin({ id: 'missing/plugin' })).toBeNull();
    expect(await lookup.findProviders({ capability: 'repo' })).toEqual([]);
  });

  it('drops duplicate qualified ids with a warning while retaining the incumbent and healthy providers', async () => {
    const common = { id: 'example/github', version: '1.0.0', enabled: true, localId: 'github', provides: ['source-control'], keywords: [] };
    const incumbent = { ...common, family: 'site-runtime' };
    const healthy = { ...common, id: 'vendor/healthy', localId: 'healthy', family: 'agent-plugin' };
    const warnings: string[] = [];
    const lookup = createPluginLookup({ listPlugins: async () => [incumbent, { ...common, family: 'agent-plugin' }, healthy] }, { warn: message => warnings.push(message) });
    expect(await lookup.getPlugin({ id: 'example/github' })).toEqual(incumbent);
    expect(await lookup.findProviders({ capability: 'source-control' })).toEqual([incumbent, healthy]);
    expect(warnings).toEqual(Array(2).fill("Duplicate plugin id 'example/github'; later provider omitted from metadata lookup."));
  });
});

// fxpid: advisory metadata and family-scoped legacy identities must not disable healthy providers.
describe('plugin identity review regressions', () => {
  it.each([{ keywords: ['repository', 4, ''] }, { keywords: 'repository' }, { keywords: null }])('warns and normalizes previously accepted keywords %j', ({ keywords }) => {
    const manifest = { name: 'bridge', keywords, extensions: { example: { id: 'example/bridge' } } };
    expect(validatePluginIdentity({ manifest, namespace: 'example' }).errors).toEqual([]);
    expect(readPluginIdentity({ manifest, namespace: 'example' })).toEqual({
      id: 'example/bridge', provides: [], keywords: Array.isArray(keywords) ? ['repository'] : [],
      warnings: ['Plugin keywords must be an array of nonempty strings; invalid keywords were ignored.'],
    });
  });

  it('permits equal fallback ids across families and allows an explicit family lookup', async () => {
    const common = { id: 'unknown/bridge', localId: 'bridge', version: '1.0.0', enabled: true, provides: ['source-control'], keywords: [] };
    const agent = { ...common, family: 'agent-plugin' };
    const site = { ...common, family: 'site-runtime' };
    expect(() => assertPluginIdentityAvailable({ candidate: agent, installed: [site] })).not.toThrow();
    const lookup = createPluginLookup({ listPlugins: async () => [site, agent] });
    expect(await lookup.findProviders({ capability: 'source-control' })).toEqual([site, agent]);
    expect(await lookup.getPlugin({ id: common.id })).toBeNull();
    expect(await lookup.getPlugin({ id: common.id, family: 'agent-plugin' })).toEqual(agent);
    const warnings: string[] = [];
    const duplicate = createPluginLookup({ listPlugins: async () => [agent, agent] }, { warn: message => warnings.push(message) });
    expect(await duplicate.getPlugin({ id: common.id })).toEqual(agent);
    expect(warnings).toEqual(["Duplicate plugin id 'unknown/bridge'; later provider omitted from metadata lookup."]);
  });

  it('reserves unknown for inferred legacy ids and rejects a publisher declaring it', () => {
    const manifest = { name: 'bridge', extensions: { example: { id: 'unknown/bridge' } } };
    expect(validatePluginIdentity({ manifest, namespace: 'example' }).errors).toEqual(["Plugin publisher 'unknown' is reserved for legacy identities."]);
    expect(() => readPluginIdentity({ manifest, namespace: 'example' })).toThrow("Plugin publisher 'unknown' is reserved for legacy identities.");
    expect(readPluginIdentity({ manifest: { name: 'bridge' }, namespace: 'example' }).id).toBe('unknown/bridge');
  });
});

// Structural refusals: each one returns before any identity field is interpreted.
describe('plugin identity structural validation', () => {
  it.each([null, 'manifest', ['name'], 7])('refuses a non-object manifest %j', manifest => {
    expect(validatePluginIdentity({ manifest, namespace: 'example' }).errors).toEqual(['Plugin manifest must be an object.']);
  });

  it.each(['example', ['example'], null])('refuses non-object extensions %j and reads nothing further', extensions => {
    const manifest = { name: 'bridge', extensions, keywords: 'not-an-array' };
    expect(validatePluginIdentity({ manifest, namespace: 'example' }).errors).toEqual(['Plugin extensions must be an object.']);
    expect(() => readPluginIdentity({ manifest, namespace: 'example' })).toThrow(new TypeError('Plugin extensions must be an object.'));
  });

  it('treats a manifest whose extensions omit the namespace as legacy rather than invalid', () => {
    expect(validatePluginIdentity({ manifest: { extensions: { other: { id: 'bad id' } } }, namespace: 'example' }).errors).toEqual([]);
  });

  it.each([42, 'a'.repeat(64) + '/' + 'b'.repeat(65)])('refuses a non-string or over-long declared id %j', id => {
    expect(validatePluginIdentity({ manifest: { extensions: { example: { id } } }, namespace: 'example' }).errors).toEqual([
      'Plugin id must have the form publisher/name (lowercase letters, digits, dots and hyphens).',
    ]);
  });

  it('accepts an id at exactly the 129-character limit', () => {
    const id = 'a'.repeat(64) + '/' + 'b'.repeat(64);
    expect(readPluginIdentity({ manifest: { extensions: { example: { id } } }, namespace: 'example' }).id).toBe(id);
  });

  it.each([{}, { name: 42 }, { name: 'Has Spaces' }, { name: '../escape' }])('refuses a legacy identity without a valid local name %j', manifest => {
    expect(() => readPluginIdentity({ manifest, namespace: 'example' })).toThrow(new TypeError('A valid plugin name is required for a legacy identity.'));
  });

  it('keeps an extension that declares only provides as a legacy identity that still publishes capabilities', () => {
    expect(readPluginIdentity({ manifest: { name: 'bridge', extensions: { example: { provides: ['source-control'] } } }, namespace: 'example' })).toEqual({
      id: 'unknown/bridge', keywords: [], provides: ['source-control'], warnings: ["Plugin 'bridge' has no publisher-qualified id; using 'unknown/bridge'."],
    });
  });

  it('lets an explicit storage name rescue a manifest whose own name is unusable', () => {
    expect(readPluginIdentity({ manifest: { name: 'Has Spaces' }, name: 'has-spaces', namespace: 'example' }).id).toBe('unknown/has-spaces');
  });

  it('refuses a provides list that is not an array or holds an over-long capability', () => {
    const errors = (provides: unknown) => validatePluginIdentity({ manifest: { extensions: { example: { id: 'example/x', provides } } }, namespace: 'example' }).errors;
    expect(errors('source-control')).toEqual(['Plugin provides must be an array of capability names.']);
    expect(errors(['a'.repeat(130)])).toEqual(['Plugin provides must be an array of capability names.']);
    expect(errors(['deploy-target:fly'])).toEqual([]);
  });
});

describe('plugin identity admission across slots', () => {
  const provider = (overrides: Record<string, unknown>) => ({ id: 'example/github', family: 'agent-plugin', localId: 'github', version: '1.0.0', enabled: true, provides: [], keywords: [], ...overrides }) as Parameters<typeof assertPluginIdentityAvailable>[0]['installed'][number];

  it('admits a reinstall of the same identity into its own slot and ignores unrelated providers', () => {
    const candidate = { id: 'example/github', family: 'agent-plugin', localId: 'github' };
    expect(() => assertPluginIdentityAvailable({ candidate, installed: [provider({}), provider({ id: 'vendor/other', localId: 'other' })] })).not.toThrow();
    expect(() => assertPluginIdentityAvailable({ candidate, installed: [] })).not.toThrow();
  });

  it('refuses a qualified id reused by another slot of the same family', () => {
    const candidate = { id: 'example/github', family: 'agent-plugin', localId: 'github-fork' };
    expect(() => assertPluginIdentityAvailable({ candidate, installed: [provider({})] })).toThrow("Duplicate plugin id 'example/github'.");
  });

  it('refuses a legacy fallback id that collides inside one family under a different slot', () => {
    // Same family, so the family-scoped legacy exemption does not apply.
    const candidate = { id: 'unknown/bridge', family: 'agent-plugin', localId: 'bridge' };
    expect(() => assertPluginIdentityAvailable({ candidate, installed: [provider({ id: 'unknown/bridge', localId: 'renamed' })] })).toThrow("Duplicate plugin id 'unknown/bridge'.");
  });

  it('checks every installed provider, not only the first', () => {
    const candidate = { id: 'example/github', family: 'agent-plugin', localId: 'github' };
    expect(() => assertPluginIdentityAvailable({ candidate, installed: [provider({ id: 'vendor/other', localId: 'other' }), provider({ id: 'vendor/github' })] })).toThrow("Plugin 'github' belongs to a different publisher identity.");
  });
});
