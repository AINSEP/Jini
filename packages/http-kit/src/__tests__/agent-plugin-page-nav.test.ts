import { expect, it, vi } from 'vitest';
import { createAgentPluginPageHandler } from '../agent-plugin-pages.js';

it('reads only valid active trusted navigation declarations and orders them by priority', async () => {
  const page = { route: '/library', label: 'Library', html: 'ui/index.html', group: 'content', icon: 'book' };
  const plugin = (pluginId: string, declarations: unknown) => ({
    trusted: { pluginId, readPageText: async () => JSON.stringify({ extensions: { jini: { page: declarations } } }) },
  });
  const findTrustedPluginPackages = vi.fn(async () => [
    plugin('library', { ...page, order: 10 }),
    { refusal: 'inactive' },
    plugin('absolute', { ...page, html: '/ui/index.html' }),
    plugin('script', { ...page, html: 'ui/index.js' }),
    plugin('legacy', { html: page.html }),
    plugin('external', { ...page, route: '//example.com' }),
    plugin('overview', { ...page, label: 'Overview', route: '/overview' }),
  ]);

  const handler = createAgentPluginPageHandler({ ports: { findTrustedPluginPackages, readFragment: vi.fn(), readAsset: vi.fn() } });
  const entries = await handler.readNav({ workspaceId: 'workspace' });

  expect(findTrustedPluginPackages).toHaveBeenCalledExactlyOnceWith({
    workspaceId: 'workspace', filename: 'plugin.json', contribution: 'plugin pages', requireActive: true,
  });
  expect(entries).toEqual([
    { pluginId: 'overview', route: '/overview', label: 'Overview', group: 'content', icon: 'book', view: { kind: 'html', entryPath: page.html } },
    { pluginId: 'library', route: page.route, label: page.label, group: 'content', icon: 'book', order: 10, view: { kind: 'html', entryPath: page.html } },
  ]);
});

it('lets the host address each admitted plugin and format unavailable responses', async () => {
  const archiveDigest = 'a'.repeat(64);
  const pluginId = 'example/notes';
  const readPageText = async () => JSON.stringify({ extensions: { jini: { page: { html: 'ui/index.html' } } } });
  const readAsset = vi.fn();
  const unavailableResponse = vi.fn(async () => new Response('Page missing', { status: 404 }));
  const assetUrlPrefix = vi.fn(({ pluginId }: { pluginId: string }) => '/local/' + encodeURIComponent(pluginId) + '/');
  const handler = createAgentPluginPageHandler({ ports: {
    findTrustedPluginPackages: async () => [{ trusted: { pluginId, archiveDigest, readPageText } }],
    readFragment: async () => ({ html: '<p>Notes</p>', assets: ['image.png'] }),
    readAsset,
  } }, { versionedAssets: true, assetUrlPrefix, unavailableResponse });

  const request = { workspaceId: 'workspace', pluginId };
  const response = await handler(request);
  expect(await response.json()).toEqual({ ok: true, value: { html: '<p>Notes</p>', assets: ['/local/example%2Fnotes/image.png'] } });
  expect(assetUrlPrefix).toHaveBeenCalledExactlyOnceWith({ ...request, archiveDigest,
    defaultPrefix: `/api/agent-plugins/pages/example%2Fnotes/versions/${archiveDigest}/assets/` });
  const denied = { ...request, assetPath: 'unlisted.png', assetDigest: archiveDigest };
  expect(await (await handler(denied)).text()).toBe('Page missing');
  expect(unavailableResponse).toHaveBeenCalledExactlyOnceWith(denied);
  const stale = { ...request, assetPath: 'image.png', assetDigest: 'b'.repeat(64) };
  expect((await handler(stale)).status).toBe(404);
  expect(unavailableResponse).toHaveBeenLastCalledWith(stale);
  expect(readAsset).not.toHaveBeenCalled();
});
