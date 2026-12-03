import { reactModuleUi } from '../../../core/react/module-ui.js';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '../../../__tests__/fetch-query-support.js';
import { createAdmin } from '../../../core/module/index.js';
import { sourceControlModule } from '../../source-control.module.js';
import { sourceControlApiToken } from '../../ports.js';
import { sourceControlMessagesEn } from '../../messages.en.js';
import { createHttpSourceControlApi } from '../../adapters/http.js';
import { createMemorySourceControlApi } from '../../adapters/memory.js';
import { sourceControlErrorMessage } from '../../rules.js';
import type { SourceControlApiPort, SourceControlTransportPort } from '../../ports.js';
import type { SourceControlCredential, SourceControlProvider } from '../../models.js';
import { sourceControl, useSourceControlPorts } from '../index.js';
import { useSourceControlPage } from '../hooks/SourceControlPage.hooks.js';
import type { CredentialManagementPort } from '../../../contracts/credential-management.js';

afterEach(cleanup);

const guided: SourceControlProvider = { id: 'git', label: 'Git', credential: { tokenField: 'token', fields: [{ name: 'token', label: 'Access token', secret: true }], help: 'Use a fine-grained token.', tokenPageUrl: 'https://git.test/tokens' } };
const bare: SourceControlProvider = { id: 'svn', label: 'SVN', credential: { tokenField: 'token', fields: [{ name: 'token', label: 'Access token', secret: true }] } };

describe('source-control adapters', () => {
  it('copies credential guidance only when the server sent it', async () => {
    const transport: SourceControlTransportPort = { request: async <T,>() => ({ providers: [guided, bare] }) as T };
    const providers = await createHttpSourceControlApi({ transport, workspacePath: '/ws' }).providers({});
    expect(providers).toEqual([guided, bare]);
    expect(providers[1]!.credential).not.toHaveProperty('help');
    expect(providers[1]!.credential).not.toHaveProperty('tokenPageUrl');
    expect(Object.isFrozen(providers[0]!.credential!.fields[0])).toBe(true);
  });

  it('rejects a blank label and a connection moved to another provider', async () => {
    const api = createMemorySourceControlApi({ providers: [guided, bare] });
    await expect(api.create({ label: '   ', connection: { providerId: 'git', token: 't' } })).rejects.toMatchObject({ code: 'VALIDATION' });
    const saved = await api.create({ label: 'Work', connection: { providerId: 'git', token: 't' } });
    await expect(api.update({ id: saved.id, patch: { connection: { providerId: 'svn', token: 't' } } })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await api.list({})).map(row => row.providerId)).toEqual(['git']);
  });

  it('maps backend codes and messages to operator copy', () => {
    expect(sourceControlErrorMessage({ error: { code: 'DUPLICATE_LABEL' } })).toBe('This connection was already saved — reload and try again.');
    expect(sourceControlErrorMessage({ error: new Error('VALIDATION') })).toBe('Check the required credential fields.');
    expect(sourceControlErrorMessage({ error: null })).toBe('Unable to save connection');
  });

  it('wires the module to its API token and messages', () => {
    expect(sourceControlApiToken).toEqual({ id: 'admin.source-control.api', version: 1, cardinality: 'one' });
    expect(sourceControlModule.requires.sourceControlApi).toBe(sourceControlApiToken);
    expect(sourceControlModule.messages).toBe(sourceControlMessagesEn);
  });
});

function mount({ api, permissions, navigation, tabOnly }: { api: SourceControlApiPort; permissions: readonly string[]; navigation?: CredentialManagementPort; tabOnly?: { permissions: readonly string[] } }) {
  const feature = sourceControl({ ui: reactModuleUi });
  const admin = createAdmin({ modules: [feature], ports: { sourceControlApi: api, ...(navigation ? { sourceControlNavigation: navigation } : {}) } }, { permissions });
  const { Page, tabs } = feature.react.pages.sourceControl;
  const Providers = tabs.providers;
  render(
    <feature.react.Provider admin={admin}>
      <Suspense fallback="Loading">
        {tabOnly ? <Providers params={{}} permissions={tabOnly.permissions} /> : <Page tabs={tabs} description={admin.describe().pages[0]!} />}
      </Suspense>
    </feature.react.Provider>,
  );
  return { admin, feature };
}

describe('source-control React', () => {
  it('shows token guidance and links to the provider token page', async () => {
    mount({ api: createMemorySourceControlApi({ providers: [guided] }), permissions: ['source-control.read', 'source-control.credentials.write'] });
    expect(await screen.findByText('Which token do I need?')).toBeInTheDocument();
    expect(screen.getByText(/Use a fine-grained token\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create a token' })).toHaveAttribute('href', 'https://git.test/tokens');
  });

  it('surfaces a failed token save', async () => {
    const api = createMemorySourceControlApi({ providers: [guided] });
    let resolveConnections!: (rows: readonly SourceControlCredential[]) => void;
    const connections = new Promise<readonly SourceControlCredential[]>(resolve => { resolveConnections = resolve; });
    vi.spyOn(api, 'list').mockReturnValueOnce(connections);
    const create = vi.spyOn(api, 'create').mockRejectedValueOnce({ code: 'DUPLICATE_LABEL', message: 'Private backend detail' });
    mount({ api, permissions: ['source-control.read', 'source-control.credentials.write'] });

    const token = await screen.findByLabelText('Git Access token');
    await act(async () => { fireEvent.change(token, { target: { value: 'value-typed-in-test' } }); });
    const save = screen.getByRole('button', { name: 'Save Git token' });
    expect(token).toHaveValue('value-typed-in-test');
    expect(save).toBeDisabled();

    await act(async () => { resolveConnections([]); });
    expect(save).toBeEnabled();
    await act(async () => { fireEvent.click(save); });
    expect(create).toHaveBeenCalledExactlyOnceWith(
      { label: 'default', connection: { providerId: 'git', token: 'value-typed-in-test' } },
      { signal: expect.any(AbortSignal) },
    );
    expect(screen.getByRole('alert').textContent).toBe('This connection was already saved — reload and try again.');
  });

  it('flags a saved token whose provider is no longer listed', async () => {
    const api = createMemorySourceControlApi({ providers: [], credentials: [{ id: 'c1', providerId: 'gone', label: 'Old', configured: true, isDefault: true, createdAt: 'then', updatedAt: 'then' }] });
    mount({ api, permissions: ['source-control.read'] });
    expect(await screen.findByText('Its plugin is off or missing. Manage this token on the Access tokens page.')).toBeInTheDocument();
  });

  it('opens the host credential manager when navigation is supplied', async () => {
    const navigation = { open: vi.fn() };
    mount({ api: createMemorySourceControlApi({ providers: [guided] }), permissions: ['source-control.read'], navigation });
    fireEvent.click(await screen.findByRole('button', { name: 'Create access token' }));
    expect(navigation.open).toHaveBeenCalledWith({ kind: 'source-control' });
  });

  it('denies the providers tab to a viewer without the read grant', async () => {
    mount({ api: createMemorySourceControlApi({ providers: [guided] }), permissions: ['source-control.read'], tabOnly: { permissions: [] } });
    expect(await screen.findByText('Permission denied')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reload connections' })).toBeNull();
  });

  it('defaults to the providers tab and reports tab changes to the host', () => {
    const feature = sourceControl({ ui: reactModuleUi });
    const admin = createAdmin({ modules: [feature], ports: { sourceControlApi: createMemorySourceControlApi({}) } }, { permissions: ['source-control.read'] });
    const { tabs } = feature.react.pages.sourceControl;
    const onTabChange = vi.fn();
    const { result } = renderHook(() => useSourceControlPage({ tabs, description: admin.describe().pages[0]!, onTabChange }));
    expect(result.current.ActiveTab).toBe(tabs.providers);
    result.current.onValueChange({ value: 'providers' });
    expect(onTabChange).toHaveBeenCalledWith({ tab: 'providers' });
  });

  it('refuses to resolve ports outside a source-control scope', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderHook(() => useSourceControlPorts())).toThrow('React scope unavailable: source-control');
    error.mockRestore();
  });
});
