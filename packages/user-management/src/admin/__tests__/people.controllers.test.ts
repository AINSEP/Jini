import { describe, expect, it, vi } from 'vitest';
import { createMembersController } from '../controllers/members.controller.js';
import { createAuthController } from '../controllers/auth.controller.js';
import { member, member2, memberApi, authApi, deferred } from './people.fixtures.js';
describe('members controller', () => {
  it('read-only can view details; confirmed disable updates list and cache, resend stays immediate', async () => {
    const api = memberApi(), readonly = createMembersController({ api }); await readonly.load({}); await readonly.toggleDetail({ id: 'm' });
    expect(readonly.getSnapshot({}).detailById.m!.version).toBe(1); readonly.requestDestructive({ id: 'm' }); expect(readonly.getSnapshot({}).pending).toBeNull(); expect(await readonly.resendSignInLink({ id: 'm' })).toBe(false); readonly.dispose({});
    const c = createMembersController({ api }, { permissions: ['member.manage'] }); await c.load({}); await c.toggleDetail({ id: 'm' });
    expect(await c.resendSignInLink({ id: 'm' })).toBe(true); expect(c.stateFor({ id: 'm' }).notice).toBe('Sign-in link sent.');
    c.requestDestructive({ id: 'm' }); expect(await c.confirmDestructive({})).toBe(true); expect(c.getSnapshot({}).detailById.m!.status).toBe('disabled'); expect(c.getSnapshot({}).members![0]!.status).toBe('disabled'); c.dispose({});
  });
  it('stale detail success/failure cannot corrupt another row or a reopened row', async () => {
    const api = memberApi(), a = deferred<{ member: typeof member }>(), b = deferred<{ member: typeof member }>();
    vi.spyOn(api, 'getMember').mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const c = createMembersController({ api }); await c.load({}); const first = c.toggleDetail({ id: 'm' }), second = c.toggleDetail({ id: 'n' });
    a.reject(new Error('stale detail')); await first; expect(c.getSnapshot({}).detailError).toBeNull(); expect(c.getSnapshot({}).detailLoadingId).toBe('n');
    b.resolve({ member: member2 }); await second; expect(c.getSnapshot({}).detailById.n!.id).toBe('n');
    const stale = deferred<{ member: typeof member }>(), newer = deferred<{ member: typeof member }>(); vi.mocked(api.getMember).mockReturnValueOnce(stale.promise).mockReturnValueOnce(newer.promise);
    const old = c.toggleDetail({ id: 'm' }); await c.toggleDetail({ id: 'm' }); const current = c.toggleDetail({ id: 'm' });
    newer.resolve({ member: { ...member, version: 9 } }); await current; stale.resolve({ member }); await old;
    expect(c.getSnapshot({}).detailById.m!.version).toBe(9); c.dispose({});
  });
  it('refresh is latest-wins and unsubscribes on disposal', async () => {
    const api = memberApi(), unsub = vi.fn(); let refresh!: () => void;
    const c = createMembersController({ api }, { refresh: { subscribe: r => { refresh = r.onRefresh; return unsub; } } });
    const a = deferred<{ members: typeof member[]; nextCursor: string | null }>(), b = deferred<{ members: typeof member[]; nextCursor: string | null }>(); vi.spyOn(api, 'listMembers').mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const first = c.load({}); refresh(); b.resolve({ members: [member2], nextCursor: null }); await b.promise; await Promise.resolve(); a.resolve({ members: [member], nextCursor: null }); await first;
    expect(c.getSnapshot({}).members![0]!.id).toBe('n'); c.dispose({}); expect(unsub).toHaveBeenCalledTimes(1); refresh(); expect(api.listMembers).toHaveBeenCalledTimes(2);
  });
});
it('login reports exact errors, blocks duplicates, calls host only while live and clears secrets', async () => {
  const api = authApi(), onLogin = vi.fn(), c = createAuthController({ api, onLogin });
  expect(c.getSnapshot({}).username).toBe('admin'); c.setDraft({ patch: { password: 'wrong' } }); expect(await c.submit({})).toBe(false);
  expect(c.getSnapshot({}).error).toBe('invalid username or password'); c.setDraft({ patch: { password: 'secret' } }); expect(await c.submit({})).toBe(true);
  expect(onLogin).toHaveBeenCalledTimes(1); expect(onLogin).toHaveBeenCalledWith({ user: { id: 'owner', username: 'admin' } }); expect(c.getSnapshot({}).password).toBe('');
  const pending = deferred<{ user: { id: string; username: string } }>(); vi.spyOn(api, 'login').mockReturnValue(pending.promise); c.setDraft({ patch: { password: 'secret' } }); const write = c.submit({}); expect(await c.submit({})).toBe(false);
  c.dispose({}); pending.resolve({ user: { id: 'owner', username: 'admin' } }); await write; expect(onLogin).toHaveBeenCalledTimes(1); expect(c.getSnapshot({}).password).toBe('');
});
