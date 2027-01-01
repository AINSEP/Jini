import { expect, it, vi } from 'vitest';
import { createRouteTestErrors, fakeDaemonRouteHost } from './fakes/route-host.js';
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

it('keeps rejected submissions out of response bodies, incidents, logs and operation events', async () => {
  const value = 'fake-private-123456789xyz';
  const output: unknown[] = [];
  const host = fakeDaemonRouteHost({}, { recordIncident: incident => output.push(incident) });
  const { errors } = createRouteTestErrors();
  const trace = vi.spyOn(errors.observability, 'trackOperation');
  const incidents = vi.spyOn(errors.reporter, 'record');
  const logs = (['log','warn','error','info','debug'] as const).map(name =>
    vi.spyOn(console, name).mockImplementation((...args) => { output.push(args); }));
  try {
    const reject = async () => { throw new Error(value); };
    const authorize = vi.fn(async () => ({ add: reject, replace: reject, list: reject,
      switchUse: reject, check: reject, remove: reject }));
    const routes = apiKeyRoutes({ host: { ...host, context: { ...host.context, errors } }, authorize });
    const serve = serveRoutes({ routes });
    for (const name of ['add','replace']) {
      const response = await serve(jsonRequest({ method: 'POST', path: '/api/keys/' + name },
        { body: { providerId: 'p', id: 'one', value } }));
      expect(response.ok).toBe(false);
      output.push(await response.text(), [...response.headers]);
    }
    output.push(trace.mock.calls, incidents.mock.calls, host.reports);
    const serialized = JSON.stringify(output, (_name, item) => item instanceof Error ? item.stack : item);
    expect(serialized).not.toMatch(/fake-private|12345678|9xyz/);
  } finally {
    for (const log of logs) log.mockRestore();
    trace.mockRestore();
    incidents.mockRestore();
  }
});

it('copies by local record id only for a sharing-enabled session', async () => {
  const share = vi.fn();
  const port = { list: vi.fn(), add: vi.fn(), replace: vi.fn(), switchUse: vi.fn(), check: vi.fn(), remove: vi.fn() };
  const authorize = vi.fn().mockResolvedValueOnce({ ...port, share }).mockResolvedValue(port);
  const serve = serveRoutes({ routes: apiKeyRoutes({ host: fakeDaemonRouteHost(), authorize }) });
  const submit = () => serve(jsonRequest({ path: '/api/keys/share', method: 'POST' }, { body: { id: 'local' } }));
  expect((await submit()).ok).toBe(true);
  expect((await submit()).ok).toBe(false);
  expect(share).toHaveBeenCalledExactlyOnceWith({ id: 'local' });
});
