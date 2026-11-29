import { createConsoleLogger } from '@jini-ai/core/primitives';
import { afterEach, expect, test, vi } from 'vitest';
import { readInstalledAgentPluginIdentity } from '../../host-tools/identity.js';
import { readPluginMaturity, readProviderPluginLink } from '../../host-tools/identity.js';
import { loadAgentPluginSearchCandidates } from '../../host-tools/search-tool.js';
import { loadInstalledAgentPluginToolSources } from '../../host-tools/skill-tool.js';

afterEach(() => { vi.restoreAllMocks(); });
const BANNED = ['boom', 'SECRETSECRET', 'host-tools-log-safety'];
const secretError = (): Error => new Error('boom api_key=SECRETSECRETSECRETSECRET');
const plugin = { pluginId: 'alpha', packageRoot: '/nonexistent/alpha', archiveDigest: 'd1', skills: [{ name: 's1', skillPath: 'skills/s1/SKILL.md' }] };
function ports(report: ReturnType<typeof createConsoleLogger>) {
  return {
    report,
    layout: { forWorkspace: () => ({ root: '/nonexistent/ws', pluginPackagesDir: () => '/nonexistent/pkgs' }) },
    lifecycle: {
      listInstalledPlugins: async () => [plugin], readBundledAgentPluginDigests: async () => ({}),
      preferBundledAgentPluginDigests: ({ installed }: { installed: unknown }) => installed,
      readInstalledSkillMarkdown: async () => { throw secretError(); },
      readInstalledMcpServerIds: async () => { throw secretError(); },
    },
    activations: { readAgentPluginActivations: async () => ({}), isAgentPluginActive: () => true,
      filterActiveAgentPlugins: ({ items }: { items: unknown }) => items },
  } as never;
}
function printed(spy: { mock: { calls: unknown[][] } }): string { return spy.mock.calls.flat().map(String).join('\n'); }

test('search skips a broken skill and plugin with class-only warnings', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await loadAgentPluginSearchCandidates({ workspaceId: 'ws', ports: ports(createConsoleLogger({ prefix: '[agent-plugins]' })) })).toEqual([]);
  expect(warn.mock.calls.map(call => call.join(' '))).toEqual([
    "[agent-plugins] Plugin skill could not be read; skipped from search. Error",
    "[agent-plugins] Plugin excluded from search. Error",
  ]);
  for (const banned of BANNED) expect(printed(warn)).not.toContain(banned);
});

test('tool sources skip a broken plugin with a class-only warning', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await loadInstalledAgentPluginToolSources({ workspaceId: 'ws', ports: ports(createConsoleLogger({ prefix: '[agent-plugins]' })) })).toEqual([]);
  expect(warn.mock.calls.map(call => call.join(' '))).toEqual(["[agent-plugins] Plugin tool source skipped. Error"]);
  for (const banned of BANNED) expect(printed(warn)).not.toContain(banned);
});

test('legacy-only manifest produces the same capability decisions before and after boot', async () => {
  const legacyIdentity = { namespace: 'alpha', warning: 'Alpha legacy' };
  const manifest = { name: 'alpha', extensions: { alpha: { id: 'publisher/alpha', maturity: 'soon', providerPlugin: 'provider-alpha' } } };
  expect(readPluginMaturity({ manifest }, { legacyIdentity })).toBe('soon');
  expect(readProviderPluginLink({ manifest }, { legacyIdentity })).toBe('provider-alpha');
  const identity = await readInstalledAgentPluginIdentity({ plugin }, { legacyIdentity, readText: async () => JSON.stringify(manifest) });
  expect(identity).toMatchObject({ id: 'publisher/alpha', maturity: 'soon', providerPlugin: 'provider-alpha' });
  expect(readPluginMaturity({ manifest })).toBeUndefined();
});

test.each([
  new Error('/private/package/plugin.json could not be opened'),
  new SyntaxError('/private/package/plugin.json contains invalid content'),
])('does not reveal errors reading an installed identity manifest ($name)', async fault => {
  const readText = vi.fn(async (_filePath: string) => { throw fault; });
  await expect(readInstalledAgentPluginIdentity({ plugin }, { readText }))
    .rejects.toThrow(/^The installed plugin identity manifest could not be read\.$/);
  expect(readText.mock.calls).toEqual([['/nonexistent/alpha/plugin.json']]);
});

test('unknown maturity and malformed provider links read as absent and warn through the injected sink or the console', () => {
  const manifest = { name: 'alpha', extensions: { jini: { id: 'publisher/alpha', maturity: 'beta', providerPlugin: 'Not An Id' } } };
  const sink = vi.fn();
  expect(readPluginMaturity({ manifest }, { warn: sink })).toBeUndefined();
  expect(readProviderPluginLink({ manifest }, { warn: sink })).toBeUndefined();
  expect(sink.mock.calls).toEqual([
    ['[agent-plugins] Unknown extensions.jini.maturity ignored; expected "untested" or "soon".'],
    ['[agent-plugins] Invalid extensions.jini.providerPlugin ignored; expected a plugin id.'],
  ]);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(readPluginMaturity({ manifest })).toBeUndefined();
  expect(readProviderPluginLink({ manifest: { extensions: { jini: { providerPlugin: 7 } } } })).toBeUndefined();
  expect(warn.mock.calls.map(call => call.join(' ').trim())).toEqual([
    '[agent-plugins] Unknown extensions.jini.maturity ignored; expected "untested" or "soon".',
    '[agent-plugins] Invalid extensions.jini.providerPlugin ignored; expected a plugin id.',
  ]);
  expect(readPluginMaturity({ manifest: { extensions: { jini: { maturity: 'untested' } } } })).toBe('untested');
});
