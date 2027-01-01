import { expect, it, vi } from 'vitest';
import { fakeDaemonRouteHost } from './fakes/route-host.js';
import { jsonRequest, serveRoutes } from './fakes/serve-routes.js';
import { apiKeyRoutes } from '../api-keys.js';

it('authenticates each operation and returns no key fields, hints or upstream messages', async () => {
  const value = 'fake-private-123456789xyz';
  const row = { id: 'one', providerId: 'p', savedAt: null, label: 'Example', uses: [], availableUses: [],
    value, last4: '9xyz' };
  const port = { list: async () => [row], add: vi.fn(), replace: vi.fn(), switchUse: vi.fn(),
    check: vi.fn().mockRejectedValue(new Error(value)), remove: vi.fn().mockResolvedValue(false) };
  const authorize = vi.fn(async () => port);
  const serve = serveRoutes({ routes: apiKeyRoutes({ host: fakeDaemonRouteHost(), authorize }) });
  const results = [];
  for (const [action, body] of Object.entries({
    list: undefined, add: { providerId: 'p', value }, replace: { id: 'one', value },
    switchUse: { id: 'one', use: 'chat', enabled: false }, check: { id: 'one' }, remove: { id: 'one' },
  })) {
    const response = await serve(jsonRequest({ path: '/api/keys/' + action, method: body ? 'POST' : 'GET' }, { body }));
    expect(response.ok).toBe(action !== 'check');
    results.push(await response.text());
  }
  expect(authorize).toHaveBeenCalledTimes(6);
  expect(port.add).toHaveBeenCalledWith({ providerId: 'p', value });
  expect(port.replace).toHaveBeenCalledWith({ id: 'one', value });
  expect(port.switchUse).toHaveBeenCalledWith({ id: 'one', use: 'chat', enabled: false });
  expect(results[0]).toContain('Example');
  expect(results[5]).toContain('false');
  expect(JSON.stringify(results)).not.toMatch(/fake-private|9xyz/);
});
