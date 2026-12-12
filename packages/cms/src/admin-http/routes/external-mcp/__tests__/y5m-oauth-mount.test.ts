import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { expect, it, vi } from 'vitest';
import { registerExternalMcpOAuthConnectRoutes, registerExternalMcpOAuthPollRoute } from '../oauth.js';

it('mounts browser, saved routes, connect and poll with the original limiter matrix and lazy facts', async () => {
  const order: string[] = [];
  const mounted: { path: string; limited: boolean; run: (origin: string) => Promise<void> }[] = [];
  let optionalReads = 0;
  const service = {
    beginConnect: vi.fn(async (input: { redirectUri: string }) => { order.push(input.redirectUri); return { kind: 'redirect_required', authorizationUrl: 'https://provider.test' }; }),
    pollDeviceAuthorization: vi.fn(async () => ({})),
    get listSharedConnections() { optionalReads++; return async function (this: unknown) { expect(this).toBe(service); return {}; }; },
  };
  const rate = { check: async () => { order.push('rate'); return { allowed: true as const }; }, retryAfter: vi.fn(), json: vi.fn(), message: 'rate' };
  const mountJson: Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0]['mountJson'] = input => {
    mounted.push({ path: input.spec.path, limited: !!input.before, run: async origin => {
      const next = async () => {
        const deps = input.requestDeps({ callbackUrl: () => { order.push('callback'); return origin; }, requireSharedSession: () => { order.push('shared-session'); } });
        const parsed = input.spec.parse({ params: { serverId: 'server' }, body: { destination: 'shared' }, query: {} });
        if (!parsed.ok) throw new Error('parse');
        await input.spec.handle({ input: parsed.value, deps, context: { id: 'owner' }, authorize: async () => { order.push('authorize'); } });
      };
      if (input.before) await input.before({ rate }, next); else await next();
    } });
  };
  const mountRaw: Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0]['mountRaw'] = input => {
    mounted.push({ path: input.spec.path, limited: true, run: async origin => {
      await input.before({ rate, noStore: () => { order.push('no-store'); }, requireSession: () => { order.push('session'); return true; } }, async () => {
        const deps = input.requestDeps({ callbackUrl: () => { order.push('callback'); return origin; } });
        const response = await input.spec.handle({ raw: { params: { serverId: 'server' }, body: {}, query: {} }, deps, context: { id: 'owner' }, authorize: async () => { order.push('authorize'); } });
        expect(response.status).toBe(302);
        expect(response.headers.get("location")).toBe("https://provider.test");
        expect(response.headers.get("set-cookie")).toBe("cookie");
      });
    } });
  };
  const required = { mountJson, mountRaw, service, browserPath: '/browser', sharedPermission: 'shared', operation: 'oauth', errors: {}, makeBinding: () => 'binding', bindingCookie: () => 'cookie', invalidDestination: () => new Error(), invalidCredential: () => new Error(), localUnavailable: () => new Error(), sharedUnavailable: () => new Error(), copy: { browserSession: 'browser', connectSession: 'connect', sharedListSession: 'list', sharedLocalSession: 'local', sharedSelectSession: 'select', deviceSignInRefusal: { error: 'device', code: 'MCP_DEVICE_SIGN_IN_REQUIRED' } } } as unknown as Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0];
  registerExternalMcpOAuthConnectRoutes(required);
  registerExternalMcpOAuthPollRoute(required);
  expect(mounted.map(route => [route.path.split('/').slice(-2).join('/'), route.limited])).toEqual([
    ['/browser', true], ['oauth/shared', false], ['oauth/shared', true], ['oauth/shared', true], ['oauth/connect', true], ['device/poll', true],
  ]);
  expect(optionalReads).toBe(0); expect(order).toEqual([]);
  await mounted[0]!.run('https://first.test/callback');
  expect(order).toEqual(['no-store', 'rate', 'session', 'authorize', 'callback', 'https://first.test/callback']);
  order.length = 0;
  await mounted[4]!.run('https://second.test/callback');
  expect(order).toEqual(['rate', 'authorize', 'shared-session', 'callback', 'https://second.test/callback']);
  await mounted[1]!.run('unused'); expect(optionalReads).toBe(1);
});

it("binds the saved-selection service receiver lazily and handles classified versus private failures", async () => {
  type Registrar = Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0];
  class Connection extends Error { code = "access-denied"; }
  class Validation extends Error { field = "credentialId"; }
  class Reauth extends Error { code = "REAUTH"; settingsLink = "/settings"; }
  class SecretStoreUnconfigured extends Error {}
  class OAuth extends Error { code = "invalid-token"; retryable = false; operatorAction = "Reconnect"; }
  const selections: unknown[] = [];
  const requireSharedSession = vi.fn();
  const json = vi.fn();
  const incident = vi.fn();
  const privateFailure = new Error("private storage detail");
  const known = new SecretStoreUnconfigured("Set up a site key first");
  let failure: Error | undefined;
  const service = {
    async beginConnect() { throw new Error("must not begin a new grant"); },
    async completeAuthorizationCallback() {},
    async pollDeviceAuthorization() { return { status: "connected" as const }; },
    async disconnect() {},
    async reportAuthFailure(_serverId: string, error: Error) { throw error; },
    tokenResolver: { async resolveAccessToken() { throw new Error("unused"); } },
    async useLocalConnection(input: { serverId: string; actorId: string }) {
      if (this !== service) throw new Error("lost local receiver");
      selections.push(["local", input]);
    },
    async useSharedConnection(input: { serverId: string; actorId: string; credentialId: string }) {
      if (this !== service) throw new Error("lost shared receiver");
      if (failure) throw failure;
      selections.push(["shared", input]);
    },
  } satisfies Registrar["service"];
  const handlers = new Map<string, () => Promise<unknown>>();
  const mountJson: Registrar["mountJson"] = (binding) => {
    if (!binding.spec.path.endsWith("/shared")) return;
    handlers.set(binding.spec.method, async () => {
      const deps = binding.requestDeps({ callbackUrl: () => "https://admin.example.test/callback", requireSharedSession });
      const parsed = await binding.spec.parse({ params: { serverId: "calendar" }, query: {}, body: { credentialId: "saved-7" } });
      if (!parsed.ok) throw new Error("shared route parse failed");
      const run = () => binding.spec.handle({ input: parsed.value, deps, context: { id: "owner-3" }, authorize: async () => {} });
      if (failure === undefined) return run();
      try { await run(); } catch (error) { binding.failure({ error, json, incident }); }
    });
  };
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
  registerExternalMcpOAuthConnectRoutes({
    mountJson, mountRaw: () => {}, browserPath: "/browser", sharedPermission: "owner-only", operation: "external-mcp-oauth", reporter,
    service, makeBinding: () => "binding", bindingCookie: () => "cookie",
    errors: { apiConnection: Connection, validation: Validation, reauth: Reauth, secretStoreUnconfigured: SecretStoreUnconfigured, oauth: OAuth },
    invalidDestination: () => new Error("destination"), invalidCredential: () => new Error("credential"),
    localUnavailable: () => new Error("local unavailable"), sharedUnavailable: () => new Error("shared unavailable"),
    copy: { browserSession: "browser", connectSession: "connect", sharedListSession: "list",
      sharedLocalSession: "select local", sharedSelectSession: "select saved", deviceSignInRefusal: { error: "device", code: "MCP_DEVICE_SIGN_IN_REQUIRED" } },
  });
  const useLocal = handlers.get("delete");
  const useSaved = handlers.get("post");
  if (!useLocal || !useSaved) throw new Error("missing local and shared selection bindings");
  expect(await useLocal()).toEqual({ ok: true, value: { selected: "local" } });
  expect(await useSaved()).toEqual({ ok: true, value: { connected: true } });
  expect(selections).toEqual([
    ["local", { serverId: "calendar", actorId: "owner-3" }],
    ["shared", { serverId: "calendar", actorId: "owner-3", credentialId: "saved-7" }],
  ]);
  expect(requireSharedSession.mock.calls).toEqual([
    [{ message: "select local", permission: "owner-only" }], [{ message: "select saved", permission: "owner-only" }],
  ]);
  failure = known;
  await useSaved();
  failure = privateFailure;
  await useSaved();
  expect(json.mock.calls).toEqual([[{ error: "Set up or restore the site key before reconnecting. (error ERR-1111-1111-1111-0001)", code: "SECRET_STORE_UNCONFIGURED" }, 503]]);
  // Only the classified secret-store fault records through the reporter; the private failure goes to the host's incident port.
  expect(reports).toHaveLength(1);
  expect(incident.mock.calls).toEqual([[privateFailure, { operation: "external-mcp-oauth", code: "INTERNAL_ERROR" }]]);
});

type OAuthRegistrar = Parameters<typeof registerExternalMcpOAuthConnectRoutes>[0];
const OAUTH_BASE = "/api/admin/v1/workspaces/:workspaceId/mcp-servers/:serverId/oauth";
class MountConnectionError extends Error { code = "access-denied"; }
class MountValidationError extends Error { field = "credentialId"; }
class MountReauthError extends Error { code = "REAUTH"; settingsLink = "/settings"; }
class MountSecretStoreError extends Error {}
class MountOAuthError extends Error { code = "INVALID_CLIENT"; retryable = false; operatorAction = "Reconnect"; }

function mountedService(_required: Record<string, never>) {
  return {
    beginConnect: vi.fn<OAuthRegistrar["service"]["beginConnect"]>(async () => ({ kind: "redirect_required", authorizationUrl: "https://provider.test", expiresAt: "2031-01-01T00:00:00Z" })),
    pollDeviceAuthorization: vi.fn<OAuthRegistrar["service"]["pollDeviceAuthorization"]>(async () => ({ status: "pending", retryAfterSeconds: 11 })),
    completeAuthorizationCallback: async () => {}, disconnect: async () => {},
    reportAuthFailure: async (_serverId: string, error: Error): Promise<never> => { throw error; },
    tokenResolver: { resolveAccessToken: async () => { throw new Error("unexpected token lookup"); } },
    useLocalConnection: vi.fn(async () => {}), useSharedConnection: vi.fn(async () => {}),
  } satisfies OAuthRegistrar["service"];
}

function mountedOAuthFixture(_required: Record<string, never>, { reporter }: { reporter?: OAuthRegistrar["reporter"] } = {}) {
  type JsonMount = Parameters<OAuthRegistrar["mountJson"]>[0];
  const before = new Map<string, JsonMount["before"]>();
  const failures = new Map<string, JsonMount["failure"]>();
  const handles = new Map<string, () => Promise<unknown>>();
  const raw: Parameters<OAuthRegistrar["mountRaw"]>[0][] = [];
  const service = mountedService({});
  const requireSharedSession = vi.fn();
  const mountJson: OAuthRegistrar["mountJson"] = binding => {
    const key = `${binding.spec.method} ${binding.spec.path}`;
    before.set(key, binding.before);
    failures.set(key, binding.failure);
    handles.set(key, async () => {
      const deps = binding.requestDeps({ callbackUrl: () => "https://host.test/callback", requireSharedSession });
      const parsed = await binding.spec.parse({ params: { serverId: "calendar" }, query: {}, body: { credentialId: "saved-7" } });
      if (!parsed.ok) throw new Error("OAuth input must parse");
      return binding.spec.handle({ input: parsed.value, deps, context: { id: "owner-7" }, authorize: async () => {} });
    });
  };
  const required: OAuthRegistrar = {
    mountJson, mountRaw: binding => { raw.push(binding); failures.set("get /browser", binding.failure); },
    service, browserPath: "/browser", sharedPermission: "shared-owner", operation: "oauth-mount", ...(reporter ? { reporter } : {}),
    errors: { apiConnection: MountConnectionError, validation: MountValidationError, reauth: MountReauthError,
      secretStoreUnconfigured: MountSecretStoreError, oauth: MountOAuthError },
    makeBinding: () => "binding", bindingCookie: () => "cookie", invalidDestination: () => new Error("destination"),
    invalidCredential: () => new Error("credential"), localUnavailable: () => new Error("local"), sharedUnavailable: () => new Error("shared"),
    copy: { browserSession: "Browser session required", connectSession: "Connect session required", sharedListSession: "List session required",
      sharedLocalSession: "Local session required", sharedSelectSession: "Saved session required", deviceSignInRefusal: { error: "Use device sign-in", code: "MCP_DEVICE_SIGN_IN_REQUIRED" } },
  };
  registerExternalMcpOAuthConnectRoutes(required);
  registerExternalMcpOAuthPollRoute(required);
  return { before, failures, handles, raw, service, requireSharedSession };
}

it("a denied browser session keeps no-store headers and never starts the sign-in hop", async () => {
  const f = mountedOAuthFixture({});
  const binding = f.raw[0]!;
  const noStore = vi.fn();
  const requireSession = vi.fn(() => false);
  const next = vi.fn(async () => {});
  const check = vi.fn(async () => ({ allowed: true as const }));
  const json = vi.fn();
  const retryAfter = vi.fn();
  await binding.before({ noStore, requireSession, rate: { check, json, retryAfter, message: "Too many attempts" } }, next);
  expect(noStore.mock.calls).toEqual([[{ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }]]);
  expect(check.mock.calls).toEqual([[]]);
  expect(requireSession.mock.calls).toEqual([[{ message: "Browser session required", permission: "shared-owner" }]]);
  expect(next).not.toHaveBeenCalled();
  expect(f.service.beginConnect).not.toHaveBeenCalled();
  expect(json).not.toHaveBeenCalled();
  expect(retryAfter).not.toHaveBeenCalled();
});

it.each([
  { key: `delete ${OAUTH_BASE}/shared`, port: "useLocalConnection", expected: { selected: "local" }, args: { serverId: "calendar", actorId: "owner-7" }, session: "Local session required" },
  { key: `post ${OAUTH_BASE}/shared`, port: "useSharedConnection", expected: { connected: true }, args: { serverId: "calendar", actorId: "owner-7", credentialId: "saved-7" }, session: "Saved session required" },
  { key: `post ${OAUTH_BASE}/device/poll`, port: "pollDeviceAuthorization", expected: { status: "pending", retryAfterSeconds: 11 }, args: { serverId: "calendar" }, session: undefined },
] as const)("the mounted $port runs behind its limiter and forwards its scoped request", async ({ key, port, expected, args, session }) => {
  const f = mountedOAuthFixture({});
  const before = f.before.get(key);
  const handle = f.handles.get(key);
  if (!before || !handle) throw new Error(`missing mounted route ${key}`);
  const check = vi.fn(async () => ({ allowed: true as const }));
  const json = vi.fn();
  let result: unknown;
  await before({ rate: { check, json, retryAfter: () => {}, message: "Too many attempts" } }, async () => { result = await handle(); });
  expect(result).toStrictEqual({ ok: true, value: expected });
  expect(check.mock.calls).toEqual([[]]);
  expect(f.service[port].mock.calls).toEqual([[args]]);
  expect(f.requireSharedSession.mock.calls).toEqual(session === undefined ? [] : [[{ message: session, permission: "shared-owner" }]]);
  expect(json).not.toHaveBeenCalled();
});

it.each(["get /browser", `get ${OAUTH_BASE}/shared`, `delete ${OAUTH_BASE}/shared`, `post ${OAUTH_BASE}/shared`,
  `post ${OAUTH_BASE}/connect`, `post ${OAUTH_BASE}/device/poll`])(
  "the mounted failure callback for %s returns classified errors and reports private incidents", key => {
    const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
    const failure = mountedOAuthFixture({}, { reporter }).failures.get(key);
    if (!failure) throw new Error(`missing failure callback ${key}`);
    const json = vi.fn();
    const incident = vi.fn();
    const denied = new MountConnectionError("Owner access required");
    const privateError = new Error("private database path");
    failure({ error: denied, json, incident });
    // The access denial is a typed refusal: its own message, no incident reference, nothing recorded.
    expect(json.mock.calls).toEqual([[{ error: "Owner access required", code: "access-denied" }, 403]]);
    expect(JSON.stringify(json.mock.calls)).not.toContain("ERR-");
    expect(reports).toHaveLength(0);
    expect(incident.mock.calls).toEqual([]);
    failure({ error: privateError, json, incident });
    expect(json.mock.calls).toEqual([[{ error: "Owner access required", code: "access-denied" }, 403]]);
    expect(incident.mock.calls).toEqual([[privateError, { operation: "oauth-mount", code: "INTERNAL_ERROR" }]]);
  },
);
