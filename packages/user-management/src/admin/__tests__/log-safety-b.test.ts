import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { createAuthController } from '../controllers/auth.controller.js';
import { PeopleApiError } from '../ports.js';

afterEach(() => { vi.restoreAllMocks(); });
describe('sheet B login rejection', () => {
  it.each([new PeopleApiError({ code: 'INTERNAL_ERROR', status: 503, message: 'SENTINEL_PRIVATE_LOGIN' }), new Error('SENTINEL_PRIVATE_LOGIN'), 'SENTINEL_PRIVATE_LOGIN'])('keeps private login failures out of the form', async failure => {
    const onLogin = vi.fn();
    const record = vi.fn(() => ({ errorId: 'ERR-0123-4567-89AB-CDEF' }));
    const controller = createAuthController({ api: { login: () => Promise.reject(failure) }, onLogin }, { reporter: { record } });
    expect(await controller.submit({})).toBe(false);
    expect(controller.getSnapshot({})).toMatchObject({ error: 'Could not sign in. Check your connection and try again. (error ERR-0123-4567-89AB-CDEF)', busy: false });
    expect(record).toHaveBeenCalledExactlyOnceWith({ error: failure, step: 'Sign in to the admin', operation: 'admin.sign-in' });
    expect(onLogin).not.toHaveBeenCalled();
    expect(JSON.stringify(controller.getSnapshot({}))).not.toContain('SENTINEL_PRIVATE_LOGIN');
    controller.dispose({});
  });
  it('uses fixed credential copy for a transport 401', async () => {
    const failure = new AdminApiError({ message: 'Private transport detail', status: 401 });
    const controller = createAuthController({ api: { login: () => Promise.reject(failure) }, onLogin: vi.fn() });
    expect(await controller.submit({})).toBe(false);
    expect(controller.getSnapshot({}).error).toBe('The username or password is incorrect. Check your credentials and try again.');
    controller.dispose({});
  });
  it.each([
    [new PeopleApiError({ message: 'Approved login copy', code: 'UNAUTHENTICATED' }), 'Approved login copy'],
    [new PeopleApiError({ message: 'Retry later', status: 429, code: 'RATE_LIMIT_EXCEEDED' }), 'Retry later'],
    [new PeopleApiError({ message: 'Mail delivery is disabled. (MEMBER_SIGN_IN_UNAVAILABLE, error ERR-0123-4567-89AB-CDEF)', code: 'MEMBER_SIGN_IN_UNAVAILABLE' }), 'Mail delivery is disabled. (MEMBER_SIGN_IN_UNAVAILABLE, error ERR-0123-4567-89AB-CDEF)'],
  ] as const)('preserves approved login copy from PeopleApiError', async (failure, message) => {
    const record = vi.fn(() => ({ errorId: 'ERR-0123-4567-89AB-CDEF' }));
    const controller = createAuthController({ api: { login: () => Promise.reject(failure) }, onLogin: vi.fn() }, { reporter: { record } });
    expect(await controller.submit({})).toBe(false);
    expect(controller.getSnapshot({}).error).toBe(message);
    expect(record).not.toHaveBeenCalled();
    controller.dispose({});
  });
});
