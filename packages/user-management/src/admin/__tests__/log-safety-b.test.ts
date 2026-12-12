import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { createAuthController } from '../controllers/auth.controller.js';
import { PeopleApiError } from '../ports.js';

afterEach(() => { vi.restoreAllMocks(); });
describe('sheet B login rejection', () => {
  it.each([new Error('SENTINEL_PRIVATE_LOGIN'), 'SENTINEL_PRIVATE_LOGIN'])('keeps private login failures out of the form', async failure => {
    const onLogin = vi.fn();
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
    const controller = createAuthController({ api: { login: () => Promise.reject(failure) }, onLogin }, { reporter });
    expect(await controller.submit({})).toBe(false);
    expect(controller.getSnapshot({})).toMatchObject({ error: 'Could not sign in. Check your connection and try again. (error ERR-1111-1111-1111-0001)', busy: false });
    expect(reports).toHaveLength(1);
    expect(onLogin).not.toHaveBeenCalled();
    expect(JSON.stringify(controller.getSnapshot({}))).not.toContain('SENTINEL_PRIVATE_LOGIN');
    controller.dispose({});
  });
  it.each([new AdminApiError({ message: 'Approved login copy', status: 401 }), new PeopleApiError({ message: 'Approved login copy', code: 'UNAUTHENTICATED' })])('uses fixed credential copy for typed authentication refusals', async failure => {
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
    const controller = createAuthController({ api: { login: () => Promise.reject(failure) }, onLogin: vi.fn() }, { reporter });
    expect(await controller.submit({})).toBe(false);
    expect(controller.getSnapshot({}).error).toBe('The username or password is incorrect. Check your credentials and try again. (error ERR-1111-1111-1111-0001)');
    expect(reports).toHaveLength(1);
    controller.dispose({});
  });
});
