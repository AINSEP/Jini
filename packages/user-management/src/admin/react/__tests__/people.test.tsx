import { Suspense } from 'react';
import type { ReactElement } from 'react';
import { act, render, screen, within, waitFor } from '@testing-library/react';
import userEventFactory from '@testing-library/user-event';
const userEvent = userEventFactory.setup({ delay: null });
import { describe, it, expect, vi } from 'vitest';
import { createAdmin } from '@jini-ai/admin/core/module';
import { KitProvider, createKit } from '@jini-ai/ui-kit/react';
import type { ResolvedKit } from '@jini-ai/ui-kit/react';
import { members, auth } from '../index.js';
import type { MembersApiPort, AuthApiPort } from '../../ports.js';
import { memberApi, authApi } from '../../__tests__/people.fixtures.js';
async function settle(content: ReactElement) {
  let rendered!: ReturnType<typeof render>;
  await act(async () => { rendered = render(content); await vi.dynamicImportSettled(); });
  await act(async () => { await vi.dynamicImportSettled(); });
  return rendered;
}
async function mountMembers({ permissions = ['member.manage'], api, kit }: { permissions?: string[]; api?: MembersApiPort; kit?: ResolvedKit } = {}) {
  const feature = members({}), port = api ?? memberApi();
  const admin = createAdmin({ modules: [feature], ports: { membersApi: port } }, { permissions });
  const { Page, tabs } = feature.react.pages.members;
  return { ...await settle(<KitProvider needs={[feature.kitNeeds]} guard="off" {...(kit ? { kit } : {})}><feature.react.Provider admin={admin}><Suspense fallback="Loading…"><Page tabs={tabs} description={admin.describe().pages[0]!}/></Suspense></feature.react.Provider></KitProvider>), api: port, admin };
}
async function mountAuth({ api = authApi(), onLogin = vi.fn() }: { api?: AuthApiPort; onLogin?: ReturnType<typeof vi.fn> } = {}) {
  const feature = auth({}), admin = createAdmin({ modules: [feature], ports: { authApi: api } });
  const { Page, tabs } = feature.react.pages.auth;
  return { ...await settle(<KitProvider needs={[feature.kitNeeds]} guard="off"><feature.react.Provider admin={admin}><Suspense fallback="Loading…"><Page tabs={tabs} description={admin.describe().pages[0]!} onLogin={onLogin}/></Suspense></feature.react.Provider></KitProvider>), api, onLogin, admin };
}
describe('composable members and login', () => {
  it('members render read-only without grants and details remain readable', async () => {
    await mountMembers({ permissions: [] }); await userEvent.click(await screen.findByRole('button', { name: 'member@example.test' })); await screen.findByText('not verified'); expect(screen.getByText(/Read-only/)).toBeInTheDocument(); expect(screen.queryByRole('button', { name: /Actions for member/ })).toBeNull();
  });
  it('resends immediately, cancels removal, then uses a host override for confirmed disable', async () => {
    const kit = createKit({ components: { ConfirmDialog: HouseConfirm } }, { guard: 'off' }), { api } = await mountMembers({ kit });
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for member "member@example.test"' })); await userEvent.click(screen.getByRole('menuitem', { name: 'Resend sign-in link' })); await screen.findByText('Sign-in link sent.'); expect(screen.queryByRole('alertdialog')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for member "member@example.test"' })); await userEvent.click(screen.getByRole('menuitem', { name: 'Disable' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Cancel/ })); expect((await api.getMember({ id: 'm' })).member.status).toBe('active');
    await userEvent.click(screen.getByRole('button', { name: 'Actions for member "member@example.test"' })); await userEvent.click(screen.getByRole('menuitem', { name: 'Disable' })); await screen.findByText('House confirmation'); await confirm(); await screen.findByText('Member disabled.'); expect((await api.getMember({ id: 'm' })).member.status).toBe('disabled');
  });
  it('login works before any grants, reports failure and invokes the host on successful credentials', async () => {
    const { onLogin } = await mountAuth(); const password = await screen.findByLabelText('Password'); expect(screen.getByRole('textbox', { name: 'Username' })).toHaveValue('admin'); expect(password).toHaveAttribute('autocomplete', 'current-password');
    await userEvent.type(password, 'wrong'); await userEvent.click(screen.getByRole('button', { name: 'Sign in' })); await screen.findByText('invalid username or password'); expect(onLogin).not.toHaveBeenCalled();
    await userEvent.clear(password); await userEvent.type(password, 'secret'); await userEvent.click(screen.getByRole('button', { name: 'Sign in' })); await waitFor(() => expect(onLogin).toHaveBeenCalledWith({ user: { id: 'owner', username: 'admin' } })); expect(password).toHaveValue('');
  });
});
