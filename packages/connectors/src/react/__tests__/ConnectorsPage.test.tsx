// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorError } from '../../core/errors.js';
import type { ConnectorListing, InstalledConnector } from '../../ports/index.js';
import { connectorAuthCard, ConnectorsPage, settledConnectorCard } from '../ConnectorsPage.js';
import { ConnectorUiProvider } from '../context.js';
import { copy, fakeCatalog, fakeInstaller, listing } from './fixtures.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function page(overrides: { catalog?: ReturnType<typeof fakeCatalog>; installer?: ReturnType<typeof fakeInstaller> } = {}) {
  const catalog = overrides.catalog ?? fakeCatalog();
  const installer = overrides.installer ?? fakeInstaller();
  render(<ConnectorsPage catalog={catalog} installer={installer} copy={copy} />);
  return { catalog, installer };
}

async function cardFor(item: ConnectorListing): Promise<HTMLElement> {
  await screen.findByRole('heading', { name: item.title });
  const card = document.querySelector(`[data-connector-id="${item.id}"]`);
  if (!(card instanceof HTMLElement)) throw new Error('card not rendered');
  return card;
}

describe('ConnectorsPage', () => {
  it('renders the title, settings link and cards', async () => {
    page();
    expect(screen.getByRole('heading', { name: copy.pageTitle })).toBeDefined();
    expect(screen.getByRole('link', { name: copy.settingsLabel }).getAttribute('href')).toBe(copy.settingsLink);
    await screen.findByRole('heading', { name: 'Docs' });
  });

  it('takes ports and copy from the provider', async () => {
    const catalog = fakeCatalog();
    const installer = fakeInstaller();
    render(
      <ConnectorUiProvider ports={{ catalog, installer, copy }}>
        <ConnectorsPage />
      </ConnectorUiProvider>,
    );
    expect(screen.getByRole('heading', { name: copy.pageTitle })).toBeDefined();
    await screen.findByRole('heading', { name: 'Docs' });
  });

  it('shows the loading state until the catalog answers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const catalog = fakeCatalog({
      list: vi.fn(async () => {
        await gate;
        return { listings: [listing()], nextCursor: null, dropped: 0, stale: false };
      }),
    });
    page({ catalog });
    expect(screen.getByText(copy.loadingState)).toBeDefined();
    await act(async () => {
      release();
    });
    await screen.findByRole('heading', { name: 'Docs' });
  });

  it('re-queries on search and on the community toggle', async () => {
    const { catalog } = page();
    await screen.findByRole('heading', { name: 'Docs' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'oauth' } });
    await waitFor(() => expect(catalog.list).toHaveBeenLastCalledWith({ query: 'oauth', includeCommunity: false }));
    fireEvent.click(screen.getByRole('checkbox', { name: copy.showCommunityLabel }));
    await waitFor(() => expect(catalog.list).toHaveBeenLastCalledWith({ query: 'oauth', includeCommunity: true }));
  });

  it('connects a pasted URL and clears the field', async () => {
    const { installer } = page();
    await screen.findByRole('heading', { name: 'Docs' });
    const input = screen.getByLabelText(copy.pasteUrlLabel) as HTMLInputElement;
    fireEvent.change(input, { target: { value: ' https://mcp.example/sse ' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(installer.connect).toHaveBeenCalledWith({ url: 'https://mcp.example/sse' }));
    await waitFor(() => expect(input.value).toBe(''));
  });

  it('shows the invalid-URL copy for a typed URL refusal', async () => {
    const installer = fakeInstaller({
      connect: vi.fn(async () => {
        throw new ConnectorError({ code: 'CONNECTOR_INVALID_URL', message: 'must use https' });
      }),
    });
    page({ installer });
    await screen.findByRole('heading', { name: 'Docs' });
    const input = screen.getByLabelText(copy.pasteUrlLabel);
    fireEvent.change(input, { target: { value: 'http://mcp.example' } });
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByText(copy.invalidUrl)).toBeDefined();
  });

  it('shows the generic error copy for any other connect failure', async () => {
    const installer = fakeInstaller({
      connect: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    page({ installer });
    await screen.findByRole('heading', { name: 'Docs' });
    const input = screen.getByLabelText(copy.pasteUrlLabel);
    fireEvent.change(input, { target: { value: 'https://mcp.example' } });
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByText(copy.errorState)).toBeDefined();
  });

  it('renders a connected card from the installed list and disconnects by stored id', async () => {
    const installer = fakeInstaller({
      list: vi.fn(async () => [
        { id: 'docs-server', title: 'Docs', transport: 'remote' as const, url: 'https://mcp.example/sse', auth: 'none' as const, status: 'connected' as const },
      ]),
    });
    page({ installer });
    await screen.findByText(copy.connectedStatus);
    fireEvent.click(screen.getByRole('button', { name: copy.disconnectAction }));
    await waitFor(() => expect(installer.disconnect).toHaveBeenCalledWith('docs-server'));
  });

  it('keeps a same-title connection at a different URL off the card', async () => {
    const installer = fakeInstaller({
      list: async () => [
        { id: 'other', title: 'Docs', transport: 'remote', url: 'https://other.example/sse', auth: 'none', status: 'connected' },
      ],
    });
    page({ installer });
    const card = await cardFor(listing());
    expect(within(card).queryByRole('button', { name: copy.disconnectAction })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: copy.connectAction }));
    expect(installer.connect).toHaveBeenCalledWith({ listing: listing() });
  });

  it('matches a local connection by its stable id even with a different label', async () => {
    const local = listing({ transport: 'local' });
    const catalog = fakeCatalog({ list: async () => ({ listings: [local], nextCursor: null, dropped: 0, stale: false }) });
    const installer = fakeInstaller({
      list: async () => [
        { id: 'com-acme-docs-f3dd392a59cbc6a4', title: 'Renamed', transport: 'local', url: null, auth: 'none', status: 'connected' },
      ],
    });
    page({ catalog, installer });
    fireEvent.click(await screen.findByRole('button', { name: copy.disconnectAction }));
    expect(installer.disconnect).toHaveBeenCalledWith('com-acme-docs-f3dd392a59cbc6a4');
  });

  it('retains the sign-in URL when the refreshed list contains the pending server', async () => {
    const installer = fakeInstaller({
      list: vi.fn<ReturnType<typeof fakeInstaller>['list']>().mockResolvedValueOnce([]).mockResolvedValue([
        { id: 'docs-server', title: 'Docs', transport: 'remote', url: 'https://mcp.example/sse', auth: 'oauth', status: 'needs_auth' },
      ]),
      connect: async () => ({ status: 'needs_auth', serverId: 'docs-server', authUrl: 'https://auth.example/start' }),
    });
    page({ installer });
    const card = await cardFor(listing());
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: copy.connectAction }));
    });
    expect(installer.list).toHaveBeenCalledTimes(2);
    expect(within(card).getByRole('link', { name: copy.needsAuthStatus }).getAttribute('href')).toBe('https://auth.example/start');
  });

  it('shows the connecting state while an install is in flight', async () => {
    let release!: (value: { status: 'connected'; serverId: string }) => void;
    const pending = new Promise<{ status: 'connected'; serverId: string }>((resolve) => {
      release = resolve;
    });
    const installer = fakeInstaller({ connect: vi.fn(() => pending) });
    page({ installer });
    const card = await cardFor(listing());
    fireEvent.click(within(card).getByRole('button', { name: copy.connectAction }));
    await waitFor(() => expect(within(card).getByRole('button', { name: copy.connectingAction })).toBeDefined());
    await act(async () => {
      release({ status: 'connected', serverId: 'docs-server' });
    });
    await waitFor(() => expect(within(card).getByText(copy.connectedStatus)).toBeDefined());
  });

  it('shows the sign-in link after a needs-auth connect', async () => {
    const installer = fakeInstaller({
      connect: vi.fn(async () => ({ status: 'needs_auth' as const, serverId: 'docs-server', authUrl: 'https://auth.example/start' })),
    });
    page({ installer });
    const card = await cardFor(listing());
    fireEvent.click(within(card).getByRole('button', { name: copy.connectAction }));
    await waitFor(() => expect(within(card).getByRole('link', { name: copy.needsAuthStatus }).getAttribute('href')).toBe('https://auth.example/start'));
  });

  it('shows the empty state for an empty page', async () => {
    page({ catalog: fakeCatalog({ list: vi.fn(async () => ({ listings: [], nextCursor: null, dropped: 0, stale: false })) }) });
    expect(await screen.findByText(copy.emptyState)).toBeDefined();
  });

  it('shows the error state when the catalog fails', async () => {
    page({ catalog: fakeCatalog({ list: vi.fn(async () => { throw new Error('down'); }) }) });
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByText(copy.errorState)).toBeDefined();
  });

  it('names the missing copy', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<ConnectorsPage catalog={fakeCatalog()} installer={fakeInstaller()} />)).toThrow(/pass copy/);
  });
});

describe('connector card resolution', () => {
  const row: InstalledConnector = { id: 'saved', title: 'Docs', url: null, transport: 'remote', auth: 'oauth', status: 'needs_auth' };
  const result = { status: 'needs_auth', serverId: 'saved', authUrl: 'https://auth.example/login' } as const;

  it('attaches a sign-in URL only if the result belongs to the stored row or no row exists', () => {
    expect(connectorAuthCard(row, result)).toStrictEqual({ state: 'needs_auth', installedId: 'saved', authUrl: result.authUrl });
    expect(connectorAuthCard(row, { ...result, serverId: 'different' })).toStrictEqual({ state: 'needs_auth', installedId: 'saved' });
    expect(connectorAuthCard(undefined, result)).toStrictEqual({ state: 'needs_auth', authUrl: result.authUrl });
  });

  it('prioritizes the stored connection and preserves the success before the list refreshes', () => {
    expect(settledConnectorCard({ ...row, status: 'connected' }, result)).toStrictEqual({ state: 'connected', installedId: 'saved' });
    expect(settledConnectorCard(undefined, undefined)).toStrictEqual({ state: 'idle' });
    expect(settledConnectorCard(undefined, { status: 'connected', serverId: 'saved' })).toStrictEqual({ state: 'connected' });
    expect(settledConnectorCard(row, undefined)).toStrictEqual({ state: 'needs_auth', installedId: 'saved' });
  });
});
