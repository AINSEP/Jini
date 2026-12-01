import { Suspense } from 'react';
import type { ReactElement } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEventFactory from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import { createAdmin } from '@jini-ai/admin/core/module';
import type { AdminInstance } from '@jini-ai/core/contracts/admin-module';
import { KitProvider } from '@jini-ai/ui-kit/react';
import { members, auth } from '../index.js';
import { useAuthScope } from '../hooks/AuthBinding.hooks.js';
import { useMembersScope } from '../hooks/MembersBinding.hooks.js';
import { useAuthTab } from '../hooks/LoginPage.hooks.js';
import { createMemoryMembersApi } from '../../adapters/memory.js';
import type { MembersApiPort } from '../../ports.js';
import { memberApi, authApi } from '../../__tests__/people.fixtures.js';

const userEvent = userEventFactory.setup({ delay: null });

async function settle(content: ReactElement) {
  let rendered!: ReturnType<typeof render>;
  await act(async () => { rendered = render(content); await vi.dynamicImportSettled(); });
  await act(async () => { await vi.dynamicImportSettled(); });
  return rendered;
}

/** A host-supplied admin whose description omits every page: scoped ports still resolve. */
function withoutPageDescriptions(admin: AdminInstance): AdminInstance {
  return { ...admin, describe: () => ({ ...admin.describe(), pages: [] }) };
}

function Grants({ read }: { read: () => { permissions: readonly string[] } }) {
  return <output>{`grants:${read().permissions.join(',') || 'none'}`}</output>;
}

describe('admin bindings fail closed', () => {
  it('grant nothing when the admin does not describe the bound page', async () => {
    const membersFeature = members({}), authFeature = auth({});
    const admin = createAdmin({ modules: [membersFeature, authFeature], ports: {
      membersApi: memberApi(), authApi: authApi(),
    } }, { permissions: ['*'] });
    expect(admin.describe().pages.map((p) => p.grants)).toEqual([['*'], ['*']]);
    const blind = withoutPageDescriptions(admin);
    render(<>
      <membersFeature.react.Provider admin={blind}><Grants read={() => useMembersScope({})}/></membersFeature.react.Provider>
      <authFeature.react.Provider admin={blind}><Grants read={() => useAuthScope({})}/></authFeature.react.Provider>
    </>);
    expect(screen.getAllByRole('status').map((el) => el.textContent)).toEqual(['grants:none', 'grants:none']);
  });

  it('refuses to render scope and view consumers outside their providers', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cases: Array<[() => unknown, string]> = [
      [() => useMembersScope({}), 'Members admin scope is unavailable.'],
      [() => useAuthScope({}), 'Auth admin scope is unavailable.'],
      [() => useAuthTab({}), 'Login controller unavailable.'],
    ];
    for (const [hook, message] of cases) {
      function Consumer() { hook(); return null; }
      expect(() => render(<Consumer/>)).toThrow(message);
    }
    errors.mockRestore();
  });
});

async function mountAuth({ title, initialUsername, hidden = false, withTab = true }: { title?: string; initialUsername?: string; hidden?: boolean; withTab?: boolean } = {}) {
  const feature = auth({}), api = authApi(), onLogin = vi.fn();
  const admin = createAdmin({ modules: [feature], ports: { authApi: api } });
  const { Page, tabs } = feature.react.pages.auth;
  const description = { ...admin.describe().pages[0]!, ...(hidden ? { visible: false } : {}) };
  const rendered = await settle(<KitProvider needs={[feature.kitNeeds]} guard="off"><feature.react.Provider admin={admin}><Suspense fallback="Loading…">
    <Page tabs={withTab ? tabs : {}} description={description} onLogin={onLogin}
      {...(title === undefined ? {} : { title })} {...(initialUsername === undefined ? {} : { initialUsername })}/>
  </Suspense></feature.react.Provider></KitProvider>);
  return { ...rendered, onLogin };
}

describe('login page', () => {
  it('reports itself unavailable when the host hides the page', async () => {
    await mountAuth({ hidden: true });
    expect(screen.getByText('Login is unavailable.')).toBeInTheDocument();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('uses the host title and prefilled username, and lets the operator edit the username before signing in', async () => {
    const { onLogin } = await mountAuth({ title: 'Acme console', initialUsername: 'adm' });
    expect(screen.getByRole('heading', { name: 'Acme console' })).toBeInTheDocument();
    const username = await screen.findByRole('textbox', { name: 'Username' });
    expect(username).toHaveValue('adm');
    await userEvent.type(username, 'in');
    await userEvent.type(screen.getByLabelText('Password', { exact: true }), 'secret');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith(expect.objectContaining({ user: expect.objectContaining({ username: 'admin' }) })));
  });

  it('renders the shell without a form when the host supplies no auth tab', async () => {
    await mountAuth({ withTab: false });
    expect(screen.getByRole('heading', { name: 'Sign in to your workspace' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Username' })).toBeNull();
  });
});

async function mountMembers({ api, hidden = false }: { api: MembersApiPort; hidden?: boolean }) {
  const feature = members({});
  const admin = createAdmin({ modules: [feature], ports: { membersApi: api } }, { permissions: ['member.manage'] });
  const { Page, tabs } = feature.react.pages.members;
  const description = { ...admin.describe().pages[0]!, ...(hidden ? { visible: false } : {}) };
  return settle(<KitProvider needs={[feature.kitNeeds]} guard="off"><feature.react.Provider admin={admin}><Suspense fallback="Loading…">
    <Page tabs={tabs} description={description}/></Suspense></feature.react.Provider></KitProvider>);
}

describe('members page', () => {
  it('reports itself unavailable when the host hides the page', async () => {
    await mountMembers({ api: memberApi(), hidden: true });
    expect(screen.getByText('Members administration is unavailable.')).toBeInTheDocument();
  });

  it('shows a load failure with a retry that recovers the roster', async () => {
    const real = memberApi();
    const api: MembersApiPort = { ...real, listMembers: vi.fn(real.listMembers).mockRejectedValueOnce(new Error('roster offline')) };
    await mountMembers({ api });
    const alert = await screen.findByText('roster offline');
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('member@example.test')).toBeInTheDocument();
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(api.listMembers).toHaveBeenCalledTimes(2);
  });

  it('shows the empty-state notice when nobody has registered', async () => {
    await mountMembers({ api: createMemoryMembersApi({ workspaceId: 'w' }, { permissions: ['member.manage'], members: [] }) });
    expect(await screen.findByText('No members yet. Registered members will show up here.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
