import { Suspense } from 'react';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../../../__tests__/fetch-query-support.js';
import { createAdmin } from '../../../core/module/index.js';
import { reactModuleUi } from '../../../core/react/module-ui.js';
import { createOverlayController } from '../../../react/overlays.js';
import { realEmbedPolicy } from '../../__tests__/fakes/embed-policy.js';
import { createMemoryMediaApi } from '../../adapters/memory.js';
import type { MediaApiPort } from '../../ports.js';
import { MediaCard } from '../components/MediaCard.js';
import { media } from '../index.js';

afterEach(cleanup);
const input = { filename: 'photo.png', contentType: 'image/png', dataBase64: 'aA==' };

/** A library that is only files: no trash, and delete takes any asset. */
async function fileOnly() {
  const { trash, restore: _restore, ...rest } = createMemoryMediaApi({});
  const asset = await rest.upload(input);
  const api: MediaApiPort = {
    ...rest,
    originalUrl: ({ id }) => `/original/${id}`,
    delete: async ({ id }, options) => { await trash({ id }); return rest.delete({ id }, options); },
  };
  return { api, asset };
}
function page(api: MediaApiPort) {
  const feature = media({ ui: reactModuleUi, overlays: createOverlayController({}) });
  const admin = createAdmin({ modules: [feature], ports: { embedPolicy: realEmbedPolicy, mediaApi: api } }, { permissions: ['media.read', 'media.update', 'media.trash', 'media.delete.force'] });
  const { Page, tabs } = feature.react.pages.library;
  return render(<feature.react.Provider admin={admin}><Suspense fallback="Loading"><Page tabs={tabs} description={admin.describe().pages[0]!} /></Suspense></feature.react.Provider>);
}
async function openMenu() {
  await screen.findByRole('heading', { name: 'photo.png' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Actions for "photo.png"' }));
}

it('offers Replace file and permanent delete, with no trash wording, and opens at the replace control', async () => {
  const { api } = await fileOnly();
  page(api);
  await openMenu();
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Edit metadata', 'Replace file', 'Delete permanently']);
  expect(document.body.textContent).not.toMatch(/trash/i);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Replace file' }));
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Choose file' })).toHaveFocus());
}, 20000);

it('deletes permanently from the edit panel only after the confirm dialog', async () => {
  const { api } = await fileOnly();
  page(api);
  await screen.findByRole('heading', { name: 'photo.png' }, { timeout: 10000 });
  fireEvent.click(screen.getByRole('button', { name: 'Edit "photo.png"' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete permanently' }));
  const confirm = await screen.findByRole('alertdialog');
  expect(await api.list({})).toHaveLength(1);
  fireEvent.click(within(confirm).getByRole('button', { name: 'Delete permanently' }));
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'photo.png' })).toBeNull());
  expect(await api.list({})).toHaveLength(0);
}, 20000);

it('shows no date element for an asset without a creation date', async () => {
  const { api, asset } = await fileOnly();
  render(<MediaCard api={api} item={{ ...asset, createdAt: '' }} />);
  expect(document.querySelector('time')).toBeNull();
  expect(screen.queryByText('Invalid Date')).toBeNull();
});
