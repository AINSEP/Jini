import { Suspense } from 'react';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../../../__tests__/fetch-query-support.js';
import { reactModuleUi } from '../../../core/react/module-ui.js';
import { createAdmin } from '../../../core/module/index.js';
import { agentPlugins } from '../index.js';
import { createMemoryAgentPluginsApi } from '../../adapters/memory.js';
import type { AgentPluginsLifecyclePort } from '../../ports.js';
import type { AgentPluginSummary } from '../../models.js';

afterEach(cleanup);
const added: AgentPluginSummary = { pluginId: 'extra-skills', version: '1', description: null, keywords: [], skills: [], mcpServerIds: [], enabled: true, origin: 'operator-installed' };
const shipped: AgentPluginSummary = { ...added, pluginId: 'shipped', enabled: false, origin: 'bundled' };
const preview = { pluginId: added.pluginId, versions: ['1'], archiveDigests: ['a'.repeat(64)] };
const grants = ['admin.plugins.read', 'admin.plugins.enable'];
function mount(options: { permissions?: string[]; requestedTab?: string; lifecycle?: Partial<AgentPluginsLifecyclePort>; rows?: AgentPluginSummary[] } = {}) {
  const calls: unknown[] = [];
  const removed = new Set<string>();
  const lifecycle: AgentPluginsLifecyclePort = {
    previewUninstall: async input => { calls.push(['preview', input]); return preview; },
    uninstall: async input => { calls.push(['uninstall', input]); removed.add(input.pluginId); return { pluginId: added.pluginId, removedDigests: preview.archiveDigests }; },
    ...options.lifecycle,
  };
  const memory = createMemoryAgentPluginsApi({ plugins: options.rows ?? [added, shipped] });
  const api = { ...memory, list: async () => (await memory.list({})).filter(row => !removed.has(row.pluginId)), lifecycle };
  const feature = agentPlugins({ ui: reactModuleUi });
  const admin = createAdmin({ modules: [feature], ports: { agentPluginsApi: api } }, { permissions: options.permissions ?? grants });
  const { Page, tabs } = feature.react.pages.agentPlugins;
  render(<feature.react.Provider admin={admin}><Suspense fallback="Loading"><Page tabs={tabs} description={admin.describe().pages[0]!} requestedTab={options.requestedTab ?? 'installed'} /></Suspense></feature.react.Provider>);
  return { calls };
}

it('uses one management list even for a legacy Downloaded link, with on/off rows and bundled origin', async () => {
  mount({ requestedTab: 'downloaded' });
  expect(await screen.findByRole('switch', { name: 'Disable Extra Skills' })).toBeChecked();
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Installed', 'Marketplace']);
  expect(screen.getByRole('tab', { name: 'Installed' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('switch', { name: 'Enable Shipped' })).not.toBeChecked();
  expect(screen.getByText('Bundled — ships with the host')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Uninstall Shipped/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Uninstall Extra Skills' })).toBeEnabled();
});

it('previews, cancels without writing, then confirms named removal while retaining memory by default', async () => {
  const { calls } = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Uninstall Extra Skills' }));
  let dialog = await screen.findByRole('alertdialog', { name: 'Uninstall Extra Skills?' });
  expect(calls).toEqual([['preview', { pluginId: added.pluginId }]]);
  expect(within(dialog).getByText(preview.archiveDigests[0]!)).toBeVisible();
  expect(within(dialog).getByRole('switch', { name: 'Also delete this plugin’s persistent memory and data' })).not.toBeChecked();
  expect(within(dialog).getByRole('button', { name: /Cancel/ })).toHaveFocus();
  fireEvent.click(within(dialog).getByRole('button', { name: /Cancel/ }));
  expect(screen.queryByRole('alertdialog')).toBeNull(); expect(calls).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Uninstall Extra Skills' }));
  dialog = await screen.findByRole('alertdialog', { name: 'Uninstall Extra Skills?' });
  fireEvent.click(within(dialog).getByRole('button', { name: /^Uninstall/ }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Uninstall Extra Skills' })).toBeNull());
  expect(calls.at(-1)).toEqual(['uninstall', { pluginId: added.pluginId, confirmedPreview: preview, deleteMemory: false }]);
  expect(screen.getByRole('switch', { name: 'Enable Shipped' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Reload packages' }));
  await waitFor(() => expect(screen.queryByRole('switch', { name: 'Disable Extra Skills' })).toBeNull());
});

it('permits explicit memory deletion and preserves a specific host refusal in the management list', async () => {
  const inputs: unknown[] = [];
  mount({ lifecycle: { uninstall: async input => { inputs.push(input); throw Object.assign(new Error('secret'), { code: 'AGENT_PLUGIN_REQUIRED' }); } } });
  fireEvent.click(await screen.findByRole('button', { name: 'Uninstall Extra Skills' }));
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('switch', { name: 'Also delete this plugin’s persistent memory and data' }));
  fireEvent.click(within(dialog).getByRole('button', { name: /^Uninstall/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Cannot uninstall Extra Skills: another enabled plugin needs it.');
  expect(inputs).toEqual([{ pluginId: added.pluginId, confirmedPreview: preview, deleteMemory: true }]);
  expect(screen.getByRole('switch', { name: 'Disable Extra Skills' })).toBeChecked();
  expect(screen.queryByText('secret')).toBeNull();
});

it('keeps read-only removal inert and preserves linked-provider ownership', async () => {
  const { calls } = mount({ permissions: ['admin.plugins.read'], rows: [added, { ...shipped, providerPlugin: 'provider' }] });
  const uninstall = await screen.findByRole('button', { name: 'Uninstall Extra Skills' });
  expect(uninstall).toBeDisabled(); fireEvent.click(uninstall); expect(calls).toEqual([]);
  expect(screen.getByRole('switch', { name: 'Enable Shipped' })).toBeDisabled();
  expect(screen.getByText('Managed by provider plugin: provider')).toBeVisible();
});

it('retains inspection and removal for an incompatible off package while allowing an incompatible on package to turn off', async () => {
  mount({ rows: [{ ...added, enabled: false, hostOk: false }, { ...shipped, enabled: true, hostOk: false }] });
  expect(await screen.findByRole('switch', { name: 'Enable Extra Skills' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Uninstall Extra Skills' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Inspect Extra Skills package files' })).toBeEnabled();
  expect(screen.getByRole('switch', { name: 'Disable Shipped' })).toBeEnabled();
  expect(screen.getAllByText('Not for this host version')).toHaveLength(2);
  fireEvent.click(screen.getByRole('switch', { name: 'Disable Shipped' }));
  expect(await screen.findByRole('alertdialog', { name: 'Disable Shipped for this workspace?' })).toBeVisible();
});
