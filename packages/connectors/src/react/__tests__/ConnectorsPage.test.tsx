// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorError } from '../../core/errors.js';
import { AddConnectorDialog } from '../AddConnectorDialog.js';
import { ConnectorCard } from '../ConnectorCard.js';
import type { ConnectorServerFile } from '../../catalog/connector-file.js';
import type { ConnectorFolderPort, ConnectorFolderRow, ConnectorListing, InstalledConnector } from '../../ports/index.js';
import { Dialog, Switch } from '@jini-ai/ui-kit/react';
import { connectorAuthCard, ConnectorsPage as Page, settledConnectorCard, type ConnectorsPageProps } from '../ConnectorsPage.js';
import { ConnectorUiProvider } from '../context.js';
import { resolveInstalled } from '../card-resolution.js';
import { defaultConnectorsTabs } from '../default-tabs.js';
import { copy, fakeCatalog, fakeInstaller, listing } from './fixtures.js';

// jsdom does not implement the dialog methods.
// The kit's own Dialog opens without them, so no stand-in is needed.
const kit = { Dialog, Switch };

/** The page as a host mounts it, with the ui-kit parts it must supply. */
function ConnectorsPage(props: ConnectorsPageProps) {
  return <Page kit={kit} {...props} />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function page(overrides: { catalog?: ReturnType<typeof fakeCatalog>; installer?: ReturnType<typeof fakeInstaller> } = {}) {
  const catalog = overrides.catalog ?? fakeCatalog();
  const installer = overrides.installer ?? fakeInstaller();
  render(<ConnectorsPage catalog={catalog} installer={installer} copy={copy} />);
  openAdd();
  return { catalog, installer };
}

function openAdd(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
}

function addDialog(): HTMLElement {
  return screen.getByRole('dialog');
}

async function cardFor(item: ConnectorListing): Promise<HTMLElement> {
  await within(addDialog()).findByRole('heading', { name: item.title });
  const card = addDialog().querySelector(`[data-connector-id="${item.id}"]`);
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
    openAdd();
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

  it('keeps a replacement URL and hides the result for the previous input', async () => {
    const pending = deferred<{ status: 'connected'; serverId: string }>();
    page({ installer: fakeInstaller({ connect: () => pending.promise }) });
    const input = screen.getByLabelText(copy.pasteUrlLabel) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://first.example/mcp' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.change(input, { target: { value: 'https://second.example/mcp' } });
    await act(async () => pending.resolve({ status: 'connected', serverId: 'first' }));

    expect(input.value).toBe('https://second.example/mcp');
    expect(within(addDialog()).queryByText(copy.connectedStatus)).toBeNull();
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

  it('shows a coded, action-specific error for any other connect failure', async () => {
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
    expect(await screen.findByText('Could not connect this connector.')).toBeDefined();
    expect(screen.getByText('CONNECTOR_CONNECT_FAILED')).toBeDefined();
  });

  it('renders a connected card from the installed list and disconnects by stored id', async () => {
    const installer = fakeInstaller({
      list: vi.fn(async () => [
        { id: 'docs-server', listingId: listing().id, title: 'Docs', transport: 'remote' as const, url: 'https://mcp.example/sse', auth: 'none' as const, status: 'connected' as const },
      ]),
    });
    render(<ConnectorsPage catalog={fakeCatalog()} installer={installer} copy={copy} />);
    await screen.findByText(copy.connectedStatus);
    fireEvent.click(screen.getByRole('button', { name: copy.disconnectAction }));
    await waitFor(() => expect(installer.disconnect).toHaveBeenCalledWith('docs-server'));
  });

  it('looks up a saved connector that is not on the loaded page, once, so its sign-in is a button', async () => {
    const saved = listing({ id: 'com.acme/mail', title: 'Mail', remoteUrl: 'https://mail.example/sse', auth: 'oauth' });
    const catalog = fakeCatalog({ find: vi.fn(async () => saved) });
    const installer = fakeInstaller({
      list: async () => [
        { id: 'mail-server', listingId: saved.id, title: 'Mail', transport: 'remote', url: 'https://mail.example/sse', auth: 'oauth', status: 'needs_auth' },
      ],
    });
    render(<ConnectorsPage catalog={catalog} installer={installer} copy={copy} />);
    // The row alone already offers a button, so wait for the lookup to land before using it.
    await waitFor(() => expect(catalog.find).toHaveBeenCalled());
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: copy.needsAuthStatus }));
    expect(installer.connect).toHaveBeenCalledWith({ listing: saved });
    expect(catalog.find).toHaveBeenCalledTimes(1);
    expect(catalog.find).toHaveBeenCalledWith({ id: saved.id });
  });

  it('signs in an old saved row from its own address without asking the catalog for it', async () => {
    const catalog = fakeCatalog({ find: vi.fn(async () => undefined) });
    const row: InstalledConnector = {
      id: 'mail-1a2b', title: 'Mail', transport: 'remote', url: 'https://mail.example/sse', auth: 'oauth', status: 'needs_auth',
    };
    const installer = fakeInstaller({ list: async () => [row] });
    render(<ConnectorsPage catalog={catalog} installer={installer} copy={copy} />);
    fireEvent.click(await screen.findByRole('button', { name: copy.needsAuthStatus }));
    expect(installer.connect).toHaveBeenCalledWith({ listing: expect.objectContaining({ remoteUrl: row.url, auth: 'oauth' }) });
    expect(catalog.find).not.toHaveBeenCalled();
  });

  it('offers no sign-in from the row when two saved rows share its address', () => {
    const row: InstalledConnector = {
      id: 'mail-1a2b', title: 'Mail', transport: 'remote', url: 'https://mail.example/sse', auth: 'oauth', status: 'needs_auth',
    };
    const installer = { installed: [row, { ...row, id: 'mail-admin' }] } as unknown as Parameters<typeof resolveInstalled>[2];
    expect(resolveInstalled(row, [], installer).resumable).toBe(false);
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
    render(<ConnectorsPage catalog={catalog} installer={installer} copy={copy} />);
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

  it('gives the pasted-address sign-in link the button style', async () => {
    const installer = fakeInstaller({
      connect: vi.fn(async () => ({ status: 'needs_auth' as const, serverId: 'docs-server', authUrl: 'https://auth.example/start' })),
    });
    page({ installer });
    const input = within(addDialog()).getByLabelText(copy.pasteUrlLabel);
    fireEvent.change(input, { target: { value: 'https://mcp.example/sse' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    const link = await within(addDialog()).findByRole('link', { name: copy.needsAuthStatus });
    expect(link.className).toBe('jini-connectors-card__action');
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

  it('takes the kit from the provider and names a missing one', () => {
    const ports = { catalog: fakeCatalog(), installer: fakeInstaller(), copy };
    render(<ConnectorUiProvider ports={{ ...ports, kit }}><Page /></ConnectorUiProvider>);
    openAdd();
    expect(addDialog()).toBeDefined();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Page {...ports} />)).toThrow(/pass kit/);
  });

  it('names the missing copy', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<ConnectorsPage catalog={fakeCatalog()} installer={fakeInstaller()} />)).toThrow(/pass copy/);
  });
});

describe('host control of the page', () => {
  const row: InstalledConnector = { id: 'saved', title: 'Docs', url: null, transport: 'remote', auth: 'oauth', status: 'needs_auth' };

  it('drops the header, follows the tab id and highlights the target connector', async () => {
    const tabs = [...defaultConnectorsTabs, { id: 'secrets', label: 'Secrets', render: () => <p>host secrets</p> }];
    const installer = fakeInstaller({ list: vi.fn(async () => [row]) });
    const view = (tabId: string) => (
      <ConnectorsPage installer={installer} copy={copy} curated={[]} tabs={tabs} tabId={tabId} chrome="panel"
        targetServerId="saved" scopeId="app-a" slots={{ beforeList: <p>host card</p> }} />
    );
    const rendered = render(view('unknown'));
    await waitFor(() => expect(document.querySelector('[aria-current="true"]')).not.toBeNull());
    expect(screen.getByText('host card')).toBeDefined();
    expect(screen.queryByRole('heading', { name: copy.pageTitle })).toBeNull();
    expect(installer.list).toHaveBeenCalledWith({ scopeId: 'app-a' });
    rendered.rerender(view('secrets'));
    expect(screen.getByText('host secrets')).toBeDefined();
  });

  it('re-reads on focus and says which connector signed in', async () => {
    const list = vi.fn().mockResolvedValueOnce([row]).mockResolvedValue([{ ...row, status: 'connected' }]);
    render(<ConnectorsPage catalog={fakeCatalog()} installer={fakeInstaller({ list })} copy={copy} />);
    await screen.findAllByText(copy.needsAuthStatus);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(await screen.findByText('Signed in: Docs')).toBeDefined();
  });

  it("words a failure with the host's text and keeps the code", async () => {
    const installer = fakeInstaller({ list: vi.fn(async () => { throw new Error('private'); }) });
    render(<ConnectorsPage catalog={fakeCatalog()} installer={installer} copy={copy} errorText={(code) => `translated ${code}`} />);
    expect(await screen.findByText('translated CONNECTOR_LIST_FAILED')).toBeDefined();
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

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe('workspace and action lifecycle', () => {
  const docs = listing();
  const other = listing({ id: 'com.acme/other', title: 'Other', remoteUrl: 'https://other.example/sse' });
  const catalog = fakeCatalog({ list: async () => ({ listings: [docs, other], nextCursor: null, dropped: 0, stale: false }) });
  const row: InstalledConnector = {
    id: docs.id, title: 'Docs', transport: 'remote', url: 'https://mcp.example/sse', auth: 'none', status: 'connected',
  };

  it.each([docs, other])('assigns disconnect only to the installed identity $id', async (item) => {
    const installer = fakeInstaller({ list: async () => [{ ...row, id: item.id, url: item.remoteUrl! }] });
    page({ catalog, installer });
    const owner = await cardFor(item);
    const neighbor = await cardFor(item === docs ? other : docs);
    fireEvent.click(await within(owner).findByRole('button', { name: copy.disconnectAction }));
    expect(installer.disconnect).toHaveBeenCalledExactlyOnceWith(item.id);
    expect(within(neighbor).queryByRole('button', { name: copy.disconnectAction })).toBeNull();
  });

  it('retires optimistic connected state after a refresh and disconnect', async () => {
    let rows: InstalledConnector[] = [];
    const installer = fakeInstaller({
      list: async () => rows,
      connect: async () => {
        rows = [row];
        return { status: 'connected', serverId: row.id };
      },
      disconnect: async () => { rows = []; },
    });
    page({ installer });
    const card = await cardFor(docs);
    fireEvent.click(within(card).getByRole('button', { name: copy.connectAction }));
    fireEvent.click(await within(card).findByRole('button', { name: copy.disconnectAction }));
    await within(card).findByRole('button', { name: copy.connectAction });
    expect(within(card).queryByText(copy.connectedStatus)).toBeNull();
  });

  it('keeps the other card pending when two actions finish in reverse order', async () => {
    const first = deferred<{ status: 'connected'; serverId: string }>();
    const second = deferred<{ status: 'connected'; serverId: string }>();
    const installer = fakeInstaller({ connect: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise) });
    page({ catalog, installer });
    const a = await cardFor(docs);
    const b = await cardFor(other);
    fireEvent.click(within(a).getByRole('button', { name: copy.connectAction }));
    fireEvent.click(within(b).getByRole('button', { name: copy.connectAction }));
    await act(async () => second.resolve({ status: 'connected', serverId: other.id }));
    expect(within(a).getByRole('button', { name: copy.connectingAction })).toHaveProperty('disabled', true);
    await act(async () => first.resolve({ status: 'connected', serverId: docs.id }));
    expect(within(a).queryByRole('button', { name: copy.connectingAction })).toBeNull();
    expect(within(b).queryByRole('button', { name: copy.connectingAction })).toBeNull();
  });

  it('clears workspace rows and sign-in links and ignores late results while the replacement loads', async () => {
    const third = listing({ id: 'com.acme/third', title: 'Third', remoteUrl: 'https://third.example/sse' });
    const fourth = listing({ id: 'com.acme/fourth', title: 'Fourth', remoteUrl: 'https://fourth.example/sse' });
    const workspaceCatalog = fakeCatalog({
      list: async () => ({ listings: [docs, other, third, fourth], nextCursor: null, dropped: 0, stale: false }),
    });
    const oldConnect = deferred<{ status: 'needs_auth'; serverId: string; authUrl: string }>();
    const oldDisconnect = deferred<void>();
    const replacement = deferred<InstalledConnector[]>();
    const old = fakeInstaller({
      list: async () => [row, { ...row, id: fourth.id, title: fourth.title, url: fourth.remoteUrl! }],
      connect: vi.fn()
        .mockResolvedValueOnce({ status: 'needs_auth', serverId: other.id, authUrl: 'https://auth.example/settled' })
        .mockReturnValueOnce(oldConnect.promise),
      disconnect: () => oldDisconnect.promise,
    });
    const next = fakeInstaller({ list: vi.fn(() => replacement.promise) });
    const rendered = render(<ConnectorsPage catalog={workspaceCatalog} installer={old} copy={copy} />);
    openAdd();
    const a = await cardFor(docs);
    const b = await cardFor(other);
    const c = await cardFor(third);
    fireEvent.click(within(b).getByRole('button', { name: copy.connectAction }));
    expect((await within(b).findByRole('link', { name: copy.needsAuthStatus })).getAttribute('href')).toBe('https://auth.example/settled');
    fireEvent.click(within(c).getByRole('button', { name: copy.connectAction }));
    fireEvent.click(within(a).getByRole('button', { name: copy.disconnectAction }));
    expect(within(addDialog()).getAllByText(copy.connectedStatus)).toHaveLength(1);

    rendered.rerender(<ConnectorsPage catalog={workspaceCatalog} installer={next} copy={copy} />);
    expect(screen.queryByText(copy.connectedStatus)).toBeNull();
    expect(screen.queryByRole('link', { name: copy.needsAuthStatus })).toBeNull();
    expect(screen.queryByRole('button', { name: copy.connectingAction })).toBeNull();
    await act(async () => {
      oldConnect.resolve({ status: 'needs_auth', serverId: third.id, authUrl: 'https://auth.example/late' });
      oldDisconnect.reject(new Error('old workspace'));
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('link', { name: copy.needsAuthStatus })).toBeNull();
    expect(next.list).toHaveBeenCalledOnce();
    await act(async () => replacement.resolve([]));
  });

  it.each(['list', 'connect', 'disconnect'] as const)('shows a coded %s error and clears it on retry', async (operation) => {
    const unhandled = vi.fn();
    window.addEventListener('unhandledrejection', unhandled);
    try {
      const list = vi.fn().mockResolvedValue([row]);
      const error = new Error('private failure');
      const action = vi.fn().mockRejectedValueOnce(error).mockResolvedValue({ status: 'connected', serverId: row.id });
      const installer = fakeInstaller(operation === 'list'
        ? { list: list.mockRejectedValueOnce(error) }
        : { list: operation === 'connect' ? async () => [] : list, [operation]: action });
      page({ installer });
      const card = await cardFor(docs);
      if (operation !== 'list') {
        fireEvent.click(await within(card).findByRole('button', { name: operation === 'connect' ? copy.connectAction : copy.disconnectAction }));
      }
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(`CONNECTOR_${operation.toUpperCase()}_FAILED`);
      expect(alert.textContent).not.toContain('private failure');
      fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      if (operation === 'list') expect(list).toHaveBeenCalledTimes(2);
      else expect(action.mock.calls).toEqual([action.mock.calls[0], action.mock.calls[0]]);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('unhandledrejection', unhandled);
    }
  });
});

describe('connector sign-in resume', () => {
  const hostCopy = {
    ...copy,
    pageTitle: 'Workspace integrations',
    settingsLabel: 'Manage linked apps',
    settingsLink: '/workspace/linked-apps',
    needsAuthStatus: 'Authorize workspace app',
    connectAction: 'Link workspace app',
    connectedStatus: 'Workspace app linked',
  };

  it('uses host copy and resumes sign-in from a stored pending row on mount', async () => {
    const item = listing({ auth: 'oauth' });
    const row: InstalledConnector = {
      id: item.id, title: item.title, transport: 'remote', url: item.remoteUrl!, auth: 'oauth', status: 'needs_auth',
    };
    const catalog = fakeCatalog({ list: async () => ({ listings: [item], nextCursor: null, dropped: 0, stale: false }) });
    const installer = fakeInstaller({
      list: async () => [row],
      connect: vi.fn(async () => ({ status: 'needs_auth' as const, serverId: row.id, authUrl: 'https://auth.example/resumed' })),
    });
    render(<ConnectorsPage catalog={catalog} installer={installer} copy={hostCopy} />);
    openAdd();
    expect(screen.getByRole('heading', { name: hostCopy.pageTitle }).textContent).toBe(hostCopy.pageTitle);
    expect(screen.getByRole('link', { name: hostCopy.settingsLabel }).getAttribute('href')).toBe(hostCopy.settingsLink);
    const card = await cardFor(item);
    fireEvent.click(await within(card).findByRole('button', { name: hostCopy.needsAuthStatus }));
    expect(installer.connect).toHaveBeenCalledExactlyOnceWith({ listing: item });
    const link = await within(card).findByRole('link', { name: hostCopy.needsAuthStatus });
    expect(link.getAttribute('href')).toBe('https://auth.example/resumed');
  });

  it('offers to enable a disabled pasted connection before sign-in', async () => {
    const endpoint = 'https://direct.example/mcp';
    const saved: InstalledConnector = { id: 'direct', title: 'Direct', transport: 'remote', url: endpoint, auth: 'none', status: 'disabled' };
    let row = saved;
    const setEnabled = vi.fn(async () => { row = { ...saved, status: 'connected' }; });
    const installer = fakeInstaller({ list: async () => [row], setEnabled,
      connect: async () => ({ status: 'disabled', serverId: saved.id }) });
    page({ installer });
    const input = screen.getByLabelText(copy.pasteUrlLabel) as HTMLInputElement;
    fireEvent.change(input, { target: { value: endpoint } });
    fireEvent.submit(input.closest('form')!);

    expect(await within(addDialog()).findByText('Turned off')).toBeTruthy();
    expect(within(addDialog()).queryByText(copy.needsAuthStatus)).toBeNull();
    fireEvent.click(within(addDialog()).getByRole('switch', { name: 'Enabled' }));
    await waitFor(() => expect(setEnabled).toHaveBeenCalledWith(saved.id, true));
    expect(await within(addDialog()).findByText(copy.connectedStatus)).toBeTruthy();
  });

  it('resumes and completes a pasted URL flow without a catalog card', async () => {
    const endpoint = 'https://direct.example/mcp';
    const catalog = fakeCatalog({ list: async () => ({ listings: [], nextCursor: null, dropped: 0, stale: false }) });
    const installer = fakeInstaller({
      connect: vi.fn()
        .mockResolvedValueOnce({ status: 'needs_auth', serverId: 'direct' })
        .mockResolvedValueOnce({ status: 'needs_auth', serverId: 'direct', authUrl: 'https://auth.example/direct' })
        .mockResolvedValueOnce({ status: 'connected', serverId: 'direct' }),
    });
    render(<ConnectorsPage catalog={catalog} installer={installer} copy={hostCopy} />);
    openAdd();
    const input = screen.getByLabelText(hostCopy.pasteUrlLabel) as HTMLInputElement;
    fireEvent.change(input, { target: { value: endpoint } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.click(await screen.findByRole('button', { name: hostCopy.needsAuthStatus }));
    expect(input.value).toBe('');
    const signIn = await screen.findByRole('link', { name: hostCopy.needsAuthStatus });
    expect(signIn.getAttribute('href')).toBe('https://auth.example/direct');
    expect(signIn.classList.contains('jini-connectors-card__action')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Check sign-in status' }));
    await screen.findByText(hostCopy.connectedStatus);
    expect(screen.queryByRole('link', { name: hostCopy.needsAuthStatus })).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();
    expect(vi.mocked(installer.connect).mock.calls).toEqual(Array.from({ length: 3 }, () => [{ url: endpoint }]));
  });
});

it('searches the registry from the add dialog, ranks curated first, and reads live folder rows', async () => {
  const notion = listing({ id: 'io.smithery/notion', name: 'io.smithery/notion', title: 'Notion wrapper', verifiedPublisher: false });
  const registry = { list: vi.fn(async () => ({ listings: [notion], nextCursor: null, stale: false, dropped: 0 })) };
  let rows: readonly ConnectorFolderRow[] = [];
  let notify = () => {};
  const folder: ConnectorFolderPort = {
    list: () => rows,
    subscribe(listener) {
      notify = listener;
      return () => { notify = () => {}; };
    },
  };
  const curated = [listing({ id: 'com.notion/mcp', name: 'com.notion/mcp', title: 'Notion', source: 'curated', remoteUrl: 'https://notion.example/mcp' })];
  render(<ConnectorsPage catalog={fakeCatalog()} installer={fakeInstaller()} copy={copy} marketplace={{ registry, folder }} curated={curated} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
  expect(screen.getAllByRole('searchbox')).toHaveLength(1);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'notion' } });
  await screen.findByRole('heading', { name: 'Notion wrapper' });
  const cards = screen.getAllByRole('article');
  expect(cards.map((card) => within(card).getByRole('heading').textContent)).toEqual(['Notion', 'Notion wrapper']);
  expect(within(cards[0]!).getByText(copy.verifiedBadge)).toBeTruthy();
  expect(within(cards[0]!).getByText('Curated')).toBeTruthy();
  expect(registry.list).toHaveBeenCalledWith({ search: 'notion' });
  act(() => {
    rows = [{ file: 'mine.json', listing: { ...notion, id: 'local.jini/notion', name: 'local.jini/notion', title: 'My Notion', source: 'folder' } }];
    notify();
  });
  const local = await screen.findByRole('heading', { name: 'My Notion' });
  expect(within(local.closest('article')!).getByText('Your folder')).toBeTruthy();
});

it('dismisses the standalone dialog with a localized close icon', () => {
  render(<AddConnectorDialog kit={kit} save={vi.fn()} copy={{ ...copy, closeAction: 'Fermer' }} />);
  openAdd();
  const close = within(addDialog()).getByRole('button', { name: 'Fermer' });
  expect(close.textContent).toBe('×');
  fireEvent.click(close);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('previews a pasted URL and saves the server file through the host', async () => {
  const write = deferred<void>();
  const save = vi.fn((_servers: readonly ConnectorServerFile[]) => write.promise);
  render(<ConnectorsPage catalog={fakeCatalog()} installer={fakeInstaller()} copy={copy} saveConnectorFiles={save} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
  fireEvent.change(screen.getByLabelText('MCP URL or JSON configuration'), { target: { value: 'https://example.com/mcp' } });
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  expect(screen.getByText('example.com · https://example.com/mcp')).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save to your folder' }));
  expect(within(addDialog()).getByRole('button', { name: 'Close' }).textContent).toBe('×');
  // The write is still running, so its result must stay visible.
  expect(screen.getByRole('button', { name: 'Close' })).toHaveProperty('disabled', true);
  await act(async () => write.resolve());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(save).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({
    name: 'example.com/mcp',
    remotes: [{ type: 'streamable-http', url: 'https://example.com/mcp' }],
  })]);
});

it('renders host tabs, a replaced card and card actions, and switches an added connector off', async () => {
  let rows: InstalledConnector[] = [
    { id: 'docs-server', listingId: listing().id, title: 'Docs', transport: 'remote', url: 'https://mcp.example/sse', auth: 'none', status: 'connected' },
  ];
  const setEnabled = vi.fn(async (_id: string, enabled: boolean) => {
    rows = rows.map((row) => ({ ...row, status: enabled ? 'connected' as const : 'disabled' as const }));
  });
  render(
    <ConnectorsPage
      catalog={fakeCatalog()}
      installer={fakeInstaller({ list: async () => rows, setEnabled })}
      copy={copy}
      tabs={[...defaultConnectorsTabs, { id: 'mine', label: 'Mine', render: () => <p>Host content</p> }]}
      cardActions={(item) => <button type="button">Inspect {item.title}</button>}
      components={{ Card: (card) => <><span>Host card for {card.listing.title}</span><ConnectorCard {...card} /></> }}
      headerActions={<button type="button">Help</button>}
    />,
  );
  expect(screen.getByRole('button', { name: 'Help' })).toBeDefined();
  const toggle = await screen.findByRole('switch', { name: 'Enabled: Docs' });
  expect(screen.getByRole('button', { name: 'Inspect Docs' })).toBeDefined();
  expect(screen.getByText('Host card for Docs')).toBeDefined();
  fireEvent.click(toggle);
  expect(setEnabled).toHaveBeenCalledExactlyOnceWith('docs-server', false);
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Enabled: Docs' })).toHaveProperty('checked', false));
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Connectors' }), { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Mine', selected: true })).toBe(document.activeElement);
  expect(screen.getByText('Host content')).toBeDefined();
});

describe('host gaps', () => {
  const saved = { id: 'saved-elsewhere', title: 'Saved', transport: 'remote' as const, url: 'https://mcp.example/sse', auth: 'none' as const, status: 'connected' as const };

  it('drops the heading and settings link on request', async () => {
    render(<ConnectorsPage catalog={fakeCatalog()} installer={fakeInstaller()} copy={copy} showTitle={false} showSettingsLink={false} />);
    expect(screen.queryByRole('heading', { name: copy.pageTitle })).toBeNull();
    expect(screen.queryByRole('link', { name: copy.settingsLabel })).toBeNull();
  });

  it("shows the installer's typed text beside the card that failed", async () => {
    const connect = vi.fn().mockRejectedValue(new ConnectorError({ code: 'CONNECTOR_CHECK_FAILED', message: 'server answered 500' }));
    page({ installer: fakeInstaller({ connect }) });
    const card = await cardFor(listing());
    fireEvent.click(within(card).getByRole('button', { name: copy.connectAction }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('server answered 500');
    expect(alert.textContent).toContain('CONNECTOR_CHECK_FAILED');
    expect(card.nextElementSibling).toBe(alert);
  });

  it('matches a saved server to its card by endpoint after a reload', async () => {
    page({ installer: fakeInstaller({ list: vi.fn(async () => [saved]) }) });
    const card = await cardFor(listing());
    await waitFor(() => expect(within(card).getByRole('button', { name: copy.disconnectAction })).toBeDefined());
  });

  it('shows bad curated rows and a catalog failure without hiding good entries', async () => {
    const good = listing({ id: 'com.host/notes', title: 'Notes', source: 'curated', remoteUrl: 'https://notes.example/mcp' });
    render(
      <ConnectorsPage
        catalog={fakeCatalog({ list: vi.fn(async () => { throw new Error('down'); }) })}
        installer={fakeInstaller()}
        copy={copy}
        curated={[good]}
        curatedProblems={[new ConnectorError({ code: 'CONNECTOR_FILE_INVALID_SERVER', message: 'Connector entry 2 is invalid' })]}
      />,
    );
    openAdd();
    await screen.findByText(copy.errorState);
    expect(screen.getByText('Connector entry 2 is invalid')).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Notes' })).toBeDefined();
  });
});

describe('failures that must not look like an empty result', () => {
  it('does not claim nothing is added when the installed list cannot be read', async () => {
    const installer = fakeInstaller({ list: vi.fn(async () => { throw new Error('down'); }) });
    render(<ConnectorsPage catalog={fakeCatalog()} installer={installer} copy={copy} />);
    await screen.findByRole('alert');
    expect(screen.queryByText('No connectors added yet')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined();
  });

  it('retries a failed registry search', async () => {
    const found = listing({ id: 'registry-only', title: 'Registry only', source: 'registry' });
    const registry = {
      list: vi.fn()
        .mockRejectedValueOnce(new Error('down'))
        .mockResolvedValue({ listings: [found], nextCursor: null, stale: false, dropped: 0 }),
    };
    render(<ConnectorsPage catalog={fakeCatalog()} installer={fakeInstaller()} copy={copy} marketplace={{ registry }} />);
    openAdd();
    fireEvent.click(await within(addDialog()).findByRole('button', { name: 'Retry' }));
    await within(addDialog()).findByRole('heading', { name: 'Registry only' });
    expect(within(addDialog()).queryByRole('alert')).toBeNull();
  });
});

describe('adding by address', () => {
  it('sends an address once while its connect is running', async () => {
    const installer = fakeInstaller({ connect: vi.fn(() => new Promise<never>(() => undefined)) });
    page({ installer });
    const input = screen.getByLabelText(copy.pasteUrlLabel);
    fireEvent.change(input, { target: { value: 'https://mcp.example/sse' } });
    fireEvent.submit(input.closest('form')!);
    const button = input.closest('form')!.querySelector('button[type="submit"]') as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(true));
    fireEvent.submit(input.closest('form')!);
    expect(installer.connect).toHaveBeenCalledTimes(1);
  });
});
