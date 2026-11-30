import { expect, it, vi } from 'vitest';
import { registerExternalMcpOAuthConnectRoutes, registerExternalMcpOAuthPollRoute } from '../oauth.js';

type Registrar = Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0];
class KnownFailure extends Error {
  code = 'access-denied'; field = 'credentialId'; settingsLink = '/settings'; retryable = false; operatorAction = 'Reconnect';
}

function mountFixture({ error }: { error: Error }) {
  const runs: Array<() => Promise<void>> = [];
  const failures: Array<() => void> = [];
  const json = vi.fn();
  const incident = vi.fn();
  const service: Registrar['service'] = {
    beginConnect: vi.fn(async () => { throw error; }),
    pollDeviceAuthorization: vi.fn(async () => { throw error; }),
    listSharedConnections: vi.fn(async () => { throw error; }),
    useLocalConnection: vi.fn(async () => { throw error; }),
    useSharedConnection: vi.fn(async () => { throw error; }),
    completeAuthorizationCallback: async () => {}, disconnect: async () => {},
    reportAuthFailure: async (_serverId, cause) => { throw cause; },
    tokenResolver: { resolveAccessToken: async () => { throw new Error('unexpected token resolution'); } },
  };
  const rate = { check: vi.fn(async () => ({ allowed: true as const })), retryAfter: vi.fn(), json, message: 'rate limited' };
  const requireSession = vi.fn(() => true);
  const requireSharedSession = vi.fn();
  const noStore = vi.fn();
  const mountJson: Registrar['mountJson'] = binding => {
    failures.push(() => binding.failure({ error, json, incident }));
    runs.push(async () => {
      const next = async () => {
        const body = binding.spec.path.endsWith('/shared') ? { credentialId: 'saved-7' } : { destination: 'shared' };
        const parsed = binding.spec.parse({ params: { serverId: 'calendar' }, query: {}, body });
        if (!parsed.ok) throw new Error('OAuth parser refused');
        const deps = binding.requestDeps({ callbackUrl: () => 'https://admin.example/callback', requireSharedSession });
        await binding.spec.handle({ input: parsed.value, deps, context: { id: 'owner' }, authorize: async () => {} });
      };
      if (binding.before) await binding.before({ rate }, next); else await next();
    });
  };
  const mountRaw: Registrar['mountRaw'] = binding => {
    failures.push(() => binding.failure({ error, json, incident }));
    runs.push(() => binding.before({ rate, noStore, requireSession }, async () => {
      const deps = binding.requestDeps({ callbackUrl: () => 'https://admin.example/callback' });
      await binding.spec.handle({ raw: { params: {}, query: {}, body: undefined }, deps, context: { id: 'owner' }, authorize: async () => {} });
    }));
  };
  const required: Registrar = { mountJson, mountRaw, service, browserPath: '/browser', sharedPermission: 'owner-only', operation: 'oauth',
    errors: { apiConnection: KnownFailure, validation: KnownFailure, reauth: KnownFailure, secretStoreUnconfigured: KnownFailure, oauth: KnownFailure },
    makeBinding: () => 'binding', bindingCookie: () => 'cookie', invalidDestination: () => new Error('destination'), invalidCredential: () => new Error('credential'), localUnavailable: () => new Error('local'), sharedUnavailable: () => new Error('shared'),
    copy: { browserSession: 'browser', connectSession: 'connect', sharedListSession: 'list', sharedLocalSession: 'local', sharedSelectSession: 'select', deviceSignInRefusal: { error: 'device', code: 'MCP_DEVICE_SIGN_IN_REQUIRED' } },
  };
  registerExternalMcpOAuthConnectRoutes(required);
  registerExternalMcpOAuthPollRoute(required);
  return { runs, failures, json, incident, service, rate, requireSession, requireSharedSession, noStore };
}

it('executes every OAuth limiter and service binding with the authenticated actor and reports private failures', async () => {
  const error = new Error('private storage details');
  const f = mountFixture({ error });
  for (const run of f.runs) await expect(run()).rejects.toBe(error);
  for (const failure of f.failures) failure();
  expect(f.rate.check).toHaveBeenCalledTimes(5);
  expect(f.service.beginConnect).toHaveBeenNthCalledWith(1, { serverId: '', actorId: 'owner', redirectUri: 'https://admin.example/callback', browserBinding: 'binding' });
  expect(f.service.beginConnect).toHaveBeenNthCalledWith(2, { serverId: 'calendar', actorId: 'owner', destination: 'shared', redirectUri: 'https://admin.example/callback', delivery: 'hosted' });
  expect(f.service.listSharedConnections).toHaveBeenCalledWith({ serverId: 'calendar', actorId: 'owner' });
  expect(f.service.useLocalConnection).toHaveBeenCalledWith({ serverId: 'calendar', actorId: 'owner' });
  expect(f.service.useSharedConnection).toHaveBeenCalledWith({ serverId: 'calendar', actorId: 'owner', credentialId: 'saved-7' });
  expect(f.service.pollDeviceAuthorization).toHaveBeenCalledWith({ serverId: 'calendar' });
  expect(f.requireSharedSession.mock.calls).toEqual([
    [{ message: 'list', permission: 'owner-only' }], [{ message: 'local', permission: 'owner-only' }],
    [{ message: 'select', permission: 'owner-only' }], [{ message: 'connect', permission: 'owner-only' }],
  ]);
  expect(f.incident.mock.calls).toEqual(Array.from({ length: 6 }, () => [error, { operation: 'oauth', code: 'INTERNAL_ERROR' }]));
  expect(f.json.mock.calls).toEqual([]);
});

it('does not start browser OAuth when the session gate refuses and preserves non-cacheable headers', async () => {
  const f = mountFixture({ error: new Error('must not reach the service') });
  f.requireSession.mockReturnValue(false);
  await f.runs[0]!();
  expect(f.noStore.mock.calls).toEqual([[{ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }]]);
  expect(f.requireSession.mock.calls).toEqual([[{ message: 'browser', permission: 'owner-only' }]]);
  expect(f.service.beginConnect).not.toHaveBeenCalled();
});
