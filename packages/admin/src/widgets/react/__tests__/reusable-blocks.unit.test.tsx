import { cleanup, render, screen, waitFor, within } from '../../../__tests__/fetch-query-support.js';
import userEvent from '@testing-library/user-event';
import { afterEach, it, expect, vi } from 'vitest';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { createMemoryWidgetsApi } from '../../adapters/memory.js';
import type { AdminWidgetsPort } from '../../ports.js';
import { WidgetsOptionsContext, WidgetsPortsContext } from '../hooks/WidgetsPorts.hooks.js';
import WidgetsLibrary from '../pages/WidgetsLibrary.js';
import WidgetInstanceEditor from '../pages/WidgetInstanceEditor.js';
import { SaveAsReusableBlock } from '../index.js';
import { widgetTypes, defaultConfig } from './fixtures/catalog.js';

afterEach(cleanup);

const block = {
  id: 'banner', workspaceId: 'ws', slug: 'reusable-block-banner', title: 'Opening hours',
  status: 'active', widgetType: 'media', config: { mode: 'html', html: '<p>Open daily</p>' }, updatedAt: '', version: 12,
};
const hero = { ...block, id: 'hero', slug: 'hero', title: 'Hero' };
const home = {
  kind: 'embed', sourceEntryId: 'home', fieldPath: 'body', title: 'Home',
  entryKind: 'page', placementId: 'copy', baseVersion: 3,
};
const faq = {
  kind: 'embed', sourceEntryId: 'faq', fieldPath: 'html', title: 'FAQ',
  entryKind: 'page', occurrence: 0, baseVersion: 4,
};
const options = {
  widgetTypes: [...widgetTypes, { value: 'media', label: 'Media' }], defaultConfig,
  slots: { AddControl: () => null, ConfigFields: () => null },
};
function mount(api: AdminWidgetsPort, editor = false) {
  render(<WidgetsPortsContext.Provider value={{ widgetsApi: api }}>
    <WidgetsOptionsContext.Provider value={options}>
      {editor ? <WidgetInstanceEditor widgetId={block.slug} widgetType={null} /> : <WidgetsLibrary />}
    </WidgetsOptionsContext.Provider>
  </WidgetsPortsContext.Provider>);
  return userEvent.setup();
}

it('leaves the library and selection action unchanged when neither port method is present', async () => {
  const api = createMemoryWidgetsApi({ widgets: [block] });
  mount(api);
  render(<SaveAsReusableBlock api={api} html="<p>Menu</p>" />);
  expect(await screen.findByRole('cell', { name: 'Media' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /reusable block/i })).toBeNull();
});

it('filters by both type and slug, then refreshes the filtered list after saving HTML', async () => {
  const lookalike = { ...block, id: 'promo', widgetType: 'text', slug: 'reusable-block-promo', title: 'Promo' };
  const api = createMemoryWidgetsApi({ widgets: [hero, block, lookalike] }, { reusableBlocks: true });
  const user = mount(api);
  await user.click(await screen.findByRole('button', { name: 'Reusable blocks' }));
  expect(screen.getByRole('cell', { name: 'Reusable block' })).toBeInTheDocument();
  expect(screen.queryByText('Promo')).toBeNull();
  expect(screen.queryByText('Hero')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'New reusable block' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'New reusable block' }));
  expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.type(dialog.getByRole('textbox', { name: 'Title' }), 'Footer');
  await user.type(dialog.getByRole('textbox', { name: 'HTML' }), '<p>Visit us</p>');
  await user.click(dialog.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('link', { name: 'Footer' })).toBeInTheDocument();
  expect(api.widgets.at(-1)?.config).toEqual({ mode: 'html', html: '<p>Visit us</p>' });
  await user.click(screen.getByRole('button', { name: 'Reusable blocks' }));
  expect(screen.getByText('Hero')).toBeInTheDocument();
});

it('saves the original selection even when the page loses selection behind the dialog', async () => {
  const api = createMemoryWidgetsApi({}, { reusableBlocks: true });
  const onSaved = vi.fn();
  const user = userEvent.setup();
  const { rerender } = render(<SaveAsReusableBlock api={api} html="<p>Selected</p>" onSaved={onSaved} />);
  await user.click(screen.getByRole('button', { name: 'Save as reusable block' }));
  rerender(<SaveAsReusableBlock api={api} html="" onSaved={onSaved} />);
  expect(screen.queryByRole('textbox', { name: 'HTML' })).toBeNull();
  await user.type(screen.getByRole('textbox', { name: 'Title' }), 'News');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({
    id: api.widgets[0]?.id, config: { mode: 'html', html: '<p>Selected</p>' },
  })));
});

it('separates by placement or occurrence without losing the title draft and links incomplete uses', async () => {
  const references = [home, faq, { kind: 'embed', fieldPath: 'body', title: 'Archive', sourceEntryId: 'old' }];
  const api = createMemoryWidgetsApi({ widgets: [block], whereUsed: { banner: { count: 3, references } } }, { reusableBlocks: true });
  const separate = vi.fn(api.separateBlock!);
  const user = mount({ ...api, separateBlock: separate }, true);
  expect(await screen.findByText('Editing this block changes every page that uses it.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Archive' })).toHaveAttribute('href', '/admin/pages/old');
  expect(screen.getAllByRole('button', { name: /Make this copy separate/ })).toHaveLength(2);
  await user.type(screen.getByRole('textbox', { name: 'Widget title' }), '!');
  await user.click(screen.getByRole('button', { name: /Make this copy separate.*Home/ }));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Home' })).toBeNull());
  expect(separate).toHaveBeenCalledWith({ id: 'banner', hostEntryId: 'home', baseVersion: 3, placementId: 'copy' });
  await user.click(screen.getByRole('button', { name: /Make this copy separate.*FAQ/ }));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'FAQ' })).toBeNull());
  expect(separate).toHaveBeenCalledWith({ id: 'banner', hostEntryId: 'faq', baseVersion: 4, occurrence: 0 });
  expect(screen.getByRole('textbox', { name: 'Widget title' })).toHaveValue('Opening hours!');
});

it('keeps the 409 dialog open, shows links instead of raw text and retries Trash after separation', async () => {
  const api = createMemoryWidgetsApi({
    widgets: [block], whereUsed: { banner: { count: 1, references: [home] } },
  }, { reusableBlocks: true });
  const trash = vi.spyOn(api, 'trashWidget').mockRejectedValueOnce(new AdminApiError({ message: 'internal error detail', status: 409 }));
  const user = mount(api);
  await user.click(await screen.findByRole('button', { name: 'Trash: Opening hours' }));
  await user.click(screen.getByRole('button', { name: 'Move to trash' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Block still in use' }));
  expect(screen.queryByText('internal error detail')).toBeNull();
  expect(dialog.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/admin/pages/home');
  await user.click(dialog.getByRole('button', { name: /Make this copy separate/ }));
  await dialog.findByText('No pages use this block.');
  await user.click(dialog.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByRole('link', { name: block.title })).toBeNull());
  expect(trash).toHaveBeenCalledTimes(2);
  expect(api.widgets[0]?.status).toBe('trash');
});

it('keeps the remaining page linked and the block active after separating one copy and retrying Trash', async () => {
  const api = createMemoryWidgetsApi({
    widgets: [block], whereUsed: { banner: { count: 2, references: [home, faq] } },
  }, { reusableBlocks: true });
  const user = mount(api);
  await user.click(await screen.findByRole('button', { name: 'Trash: Opening hours' }));
  await user.click(screen.getByRole('button', { name: 'Move to trash' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Block still in use' }));
  await user.click(dialog.getByRole('button', { name: /Make this copy separate.*Home/ }));
  await waitFor(() => expect(dialog.queryByRole('link', { name: 'Home' })).toBeNull());
  expect(dialog.getByRole('link', { name: 'FAQ' })).toHaveAttribute('href', '/admin/pages/faq');
  expect(dialog.getByRole('button', { name: /Make this copy separate.*FAQ/ })).toBeEnabled();
  await user.click(dialog.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(dialog.getByRole('button', { name: 'Retry' })).toBeEnabled());
  expect(dialog.getByRole('alert')).toHaveTextContent('Separate or remove each use');
  expect((await api.getWidget({ id: block.id })).whereUsed).toEqual({ count: 1, references: [faq] });
  expect(api.widgets[0]).toEqual(block);
});

it('retains the selected block draft through cancellation and a failed save, then retries', async () => {
  const api = createMemoryWidgetsApi({}, { reusableBlocks: true });
  api.createBlock = vi.fn(api.createBlock!)
    .mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'))
    .mockRejectedValueOnce(new Error('internal detail'));
  const user = userEvent.setup();
  render(<SaveAsReusableBlock api={api} html="<p>Hours</p>" />);
  await user.click(screen.getByRole('button', { name: 'Save as reusable block' }));
  await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Hours');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  await waitFor(() => expect(save).toBeEnabled());
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(save);
  expect(await screen.findByRole('alert')).not.toHaveTextContent('internal detail');
  expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Hours');
  await user.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.widgets).toMatchObject([{ title: 'Hours', config: { html: '<p>Hours</p>' } }]);
});
