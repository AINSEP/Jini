import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { createAdmin } from '@jini-ai/admin/core/module';
import { members } from '../index.js';
import { createMemoryMembersApi } from '../../adapters/memory.js';
import type { MembersRefreshPort } from '../../ports.js';
import { useMembersView, useMembersPage } from '../hooks/MembersPage.hooks.js';
import { member, member2 } from '../../__tests__/people.fixtures.js';

describe('page scopes', () => {
  it('useMembersView refuses to run outside its page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useMembersView())).toThrow('Members controller unavailable.');
    vi.mocked(console.error).mockRestore();
  });
});

describe('useMembersPage', () => {
  it('passes the host refresh port to the controller and retries the load', async () => {
    const feature = members({});
    const api = createMemoryMembersApi({ workspaceId: 'w' }, { permissions: ['member.manage'], members: [member, member2] });
    const admin = createAdmin({ modules: [feature], ports: { membersApi: api } }, { permissions: ['member.manage'] });
    let onRefresh: (() => void) | undefined;
    const refresh: MembersRefreshPort = { subscribe: ({ onRefresh: listener }) => { onRefresh = listener; return () => { onRefresh = undefined; }; } };
    const listMembers = vi.spyOn(api, 'listMembers');
    const wrapper = ({ children }: { children: ReactNode }) => <feature.react.Provider admin={admin}>{children}</feature.react.Provider>;
    const { result } = renderHook(() => useMembersPage({ tabs: {}, description: admin.describe().pages[0]!, refresh }), { wrapper });
    expect(result.current.content).toBeNull();
    await waitFor(() => expect(result.current.state?.members?.map(m => m.id)).toEqual(['m', 'n']));
    expect(result.current.canManage).toBe(true);
    const before = listMembers.mock.calls.length;
    await act(async () => { onRefresh!(); });
    expect(listMembers.mock.calls.length).toBe(before + 1);
    await act(async () => { result.current.retry(); });
    expect(listMembers.mock.calls.length).toBe(before + 2);
  });
});
