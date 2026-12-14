import { describe, expect, it } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { createMembersController } from '../controllers/members.controller.js';
import { createAuthController } from '../controllers/auth.controller.js';
import { PeopleApiError, type MembersApiPort } from '../ports.js';
import { memberApi, member, member2, deferred, authApi } from './people.fixtures.js';

const manage = { permissions: ['member.manage'] };

describe('members controller failure and race paths', () => {
  it('reports a roster load failure', async () => {
    const api: MembersApiPort = { ...memberApi(), listMembers: async () => { throw new Error('roster offline'); } };
    const c = createMembersController({ api }, manage);
    await c.load({});
    expect(c.getSnapshot({}).error).toBe('roster offline');
    expect(c.getSnapshot({}).members).toBeNull();
  });

  it('ignores detail toggles before the roster loads and for unknown members', async () => {
    const c = createMembersController({ api: memberApi() }, manage);
    await c.toggleDetail({ id: 'm' });
    expect(c.getSnapshot({}).expandedId).toBeNull();
    await c.load({});
    await c.toggleDetail({ id: 'ghost' });
    expect(c.getSnapshot({}).expandedId).toBeNull();
  });

  it('reports a detail failure only for the row that is still expanded', async () => {
    const real = memberApi();
    const api: MembersApiPort = { ...real, getMember: async () => { throw new Error('detail offline'); } };
    const c = createMembersController({ api }, manage);
    await c.load({});
    await c.toggleDetail({ id: 'm' });
    expect(c.getSnapshot({})).toMatchObject({ expandedId: 'm', detailError: 'detail offline', detailLoadingId: null });
  });

  it('drops a late detail failure after the row was collapsed', async () => {
    const real = memberApi();
    const gate = deferred<never>();
    const api: MembersApiPort = { ...real, getMember: () => gate.promise };
    const c = createMembersController({ api }, manage);
    await c.load({});
    const opening = c.toggleDetail({ id: 'm' });
    await c.toggleDetail({ id: 'm' });
    gate.reject(new Error('late failure'));
    await opening;
    expect(c.getSnapshot({})).toMatchObject({ expandedId: null, detailError: null });
  });

  it('reloads the expanded row detail on refresh, and collapses it when the member disappeared', async () => {
    const real = memberApi();
    let roster = [member, member2];
    const api: MembersApiPort = { ...real, listMembers: async () => ({ members: roster, nextCursor: null }) };
    const c = createMembersController({ api }, manage);
    await c.load({});
    await c.toggleDetail({ id: 'n' });
    await c.load({});
    expect(c.getSnapshot({})).toMatchObject({ expandedId: 'n', detailById: { n: expect.objectContaining({ id: 'n' }) } });
    roster = [member];
    await c.load({});
    expect(c.getSnapshot({}).expandedId).toBeNull();
  });

  it('records a failed sign-in link resend on the row', async () => {
    const api: MembersApiPort = { ...memberApi(), requestMemberMagicLink: async () => { throw new Error('mailer offline'); } };
    const c = createMembersController({ api }, manage);
    await c.load({});
    await expect(c.resendSignInLink({ id: 'm' })).resolves.toBe(false);
    expect(c.stateFor({ id: 'm' })).toEqual({ disabling: false, resending: false, error: 'mailer offline', notice: null });
  });

  it('refuses to confirm with nothing pending and records a failed disable on the row', async () => {
    const api: MembersApiPort = { ...memberApi(), disableMember: async () => { throw new Error('disable refused'); } };
    const c = createMembersController({ api }, manage);
    await c.load({});
    await expect(c.confirmDestructive({})).resolves.toBe(false);
    c.requestDestructive({ id: 'm' });
    await expect(c.confirmDestructive({})).resolves.toBe(false);
    expect(c.stateFor({ id: 'm' })).toMatchObject({ disabling: false, error: 'disable refused' });
    expect(c.getSnapshot({})).toMatchObject({ pending: null, confirming: false });
    expect(c.getSnapshot({}).members?.find((m) => m.id === 'm')?.status).toBe('active');
  });
});

describe('auth controller', () => {
  it('shows a typed refusal by its own message and falls back to "login failed" when that message is empty', async () => {
    const onLogin = () => {};
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001', 'ERR-1111-1111-1111-0002'], iso: '2026-01-01T00:00:00.000Z' });
    const named = createAuthController({ api: { login: () => Promise.reject(new PeopleApiError({ code: 'UNAUTHENTICATED', message: 'invalid username or password' })) }, onLogin }, { reporter });
    named.setDraft({ patch: { username: 'admin', password: 'pw' } });
    await expect(named.submit({})).resolves.toBe(false);
    expect(named.getSnapshot({})).toMatchObject({ error: 'The username or password is incorrect. Check your credentials and try again. (error ERR-1111-1111-1111-0001)', busy: false });
    const blank = createAuthController({ api: { login: () => Promise.reject(new PeopleApiError({ code: 'UNAUTHENTICATED', message: '' })) }, onLogin }, { reporter });
    blank.setDraft({ patch: { username: 'admin', password: 'pw' } });
    await expect(blank.submit({})).resolves.toBe(false);
    expect(blank.getSnapshot({})).toMatchObject({ error: 'The username or password is incorrect. Check your credentials and try again. (error ERR-1111-1111-1111-0002)', busy: false });
    expect(reports).toHaveLength(2);
  });

  it('falls back to a generic message when the port rejects with a non-Error value', async () => {
    const onLogin = () => {};
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001', 'ERR-1111-1111-1111-0002'], iso: '2026-01-01T00:00:00.000Z' });
    const c = createAuthController({ api: { login: () => Promise.reject('nope') }, onLogin }, { reporter });
    c.setDraft({ patch: { username: 'admin', password: 'pw' } });
    await expect(c.submit({})).resolves.toBe(false);
    expect(c.getSnapshot({})).toMatchObject({ error: 'Could not sign in. Check your connection and try again. (error ERR-1111-1111-1111-0001)', busy: false });
    const real = createAuthController({ api: authApi(), onLogin }, { reporter });
    real.setDraft({ patch: { username: 'admin', password: 'wrong' } });
    await real.submit({});
    expect(real.getSnapshot({}).error).toBe('The username or password is incorrect. Check your credentials and try again. (error ERR-1111-1111-1111-0002)');
    expect(reports).toHaveLength(2);
  });
});
