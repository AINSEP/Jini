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
