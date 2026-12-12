import { externalMcpErrorStatus } from "../route-helpers.js";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { expect, it, vi } from "vitest";
import { externalMcpOAuthConnectRoute, externalMcpOAuthPollRoute, externalMcpSharedListRoute, externalMcpSharedLocalRoute, externalMcpSharedSelectRoute, externalMcpBrowserSignInRoute } from "../oauth-specs.js";

it("shared connect and saved selection cannot reach an operation before the required session", async () => {
  const beginConnect = vi.fn(); const useSharedConnection = vi.fn();
  const requireSharedSession = vi.fn(() => { throw new Error("session"); });
  const authorize = vi.fn(async () => {});
  await expect(externalMcpOAuthConnectRoute.handle({ input: { serverId: "s", body: { destination: "shared" } }, deps: { beginConnect, callbackUrl: () => "url", requireSharedSession, invalidDestination: () => new Error("destination") }, context: { id: "owner" }, authorize })).rejects.toThrow("session");
  await expect(externalMcpSharedSelectRoute.handle({ input: { serverId: "s", body: { credentialId: "id" } }, deps: { requireSharedSession, useSharedConnection, invalidCredential: () => new Error("credential"), unavailable: () => new Error("unavailable") }, context: { id: "owner" }, authorize })).rejects.toThrow("session");
  expect(authorize).toHaveBeenCalledWith({ permission: "admin.integrations.manage", entityType: "integration" });
  expect(beginConnect).not.toHaveBeenCalled(); expect(useSharedConnection).not.toHaveBeenCalled();
});

it("keeps disabled listing, family ID coercions and a single device poll", async () => {
  const authorize = vi.fn(async () => {});
  expect(externalMcpOAuthConnectRoute.parse({ params: {}, query: {}, body: undefined })).toEqual({ ok: true, value: { serverId: "", body: undefined } });
  expect(externalMcpSharedListRoute.parse({ params: {}, query: {}, body: undefined })).toEqual({ ok: true, value: { serverId: "undefined" } });
  expect(await externalMcpSharedListRoute.handle({ input: { serverId: "s" }, context: { id: "owner" }, authorize, deps: { requireSharedSession: () => {}, listSharedConnections: undefined } })).toEqual({ ok: true, value: { available: false, connections: [], current: null } });
  const pollDeviceAuthorization = vi.fn(async () => ({ status: "pending" as const, retryAfterSeconds: 7 }));
  expect(await externalMcpOAuthPollRoute.handle({ input: { serverId: "s" }, authorize, deps: { pollDeviceAuthorization } })).toEqual({ ok: true, value: { status: "pending", retryAfterSeconds: 7 } });
  expect(pollDeviceAuthorization).toHaveBeenCalledTimes(1);
});

it("refuses browser device sign-in without a cookie and projects only safe provider fields", async () => {
  const bindingCookie = vi.fn(() => "binding=secret");
  const route = externalMcpBrowserSignInRoute;
  const response = await route.handle({ raw: { params: { serverId: "s" }, query: {}, body: undefined }, context: { id: "owner" }, authorize: async () => {}, deps: { beginConnect: vi.fn(async () => ({ kind: "device_code" } as never)), makeBinding: () => "binding", callbackUrl: () => "url", bindingCookie, deviceSignInRefusal: { error: "Use device sign-in", code: "MCP_DEVICE_SIGN_IN_REQUIRED" } } });
  expect(response.status).toBe(400); expect(response.headers.has("set-cookie")).toBe(false); expect(bindingCookie).not.toHaveBeenCalled();
  const deps = providerErrorClasses({});
  const error = new deps.oauth("safe");
  error.retryAfterSeconds = 3;
  // An unreachable provider is a 5xx fault: exactly one incident, whose id the copy names.
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
  expect(externalMcpErrorStatus({ error, deps }, { reporter })).toMatchObject({ status: 502, body: { error: "Could not reach the sign-in provider. Check the connection or try again later. (error ERR-1111-1111-1111-0001)", details: { retryAfterSeconds: 3, retryable: true, operatorAction: "retry" } } });
  expect(reports).toHaveLength(1);
});

it.each([
  { label: "missing body", body: undefined },
  { label: "foreign field", body: { credentialId: "cred-7", actorId: "untrusted" } },
  { label: "numeric id", body: { credentialId: 7 } },
  { label: "empty id", body: { credentialId: "" } },
  { label: "513-character id", body: { credentialId: "a".repeat(513) } },
])("refuses a saved selection with $label without changing the connection", async ({ body }) => {
  const invalid = new Error("Choose one saved connection");
  const useSharedConnection = vi.fn(async () => {});
  const requireSharedSession = vi.fn();
  await expect(externalMcpSharedSelectRoute.handle({
    input: { serverId: "calendar", body }, context: { id: "owner-7" }, authorize: async () => {},
    deps: { requireSharedSession, useSharedConnection, invalidCredential: () => invalid, unavailable: () => new Error("not configured") },
  })).rejects.toBe(invalid);
  expect(requireSharedSession.mock.calls).toEqual([[{}]]);
  expect(useSharedConnection).not.toHaveBeenCalled();
});

it("selects a 512-character saved credential for the session principal and no other fields", async () => {
  const credentialId = "a".repeat(512);
  const useSharedConnection = vi.fn(async () => {});
  const requireSharedSession = vi.fn();
  expect(await externalMcpSharedSelectRoute.handle({
    input: { serverId: "calendar", body: { credentialId } }, context: { id: "owner-7" }, authorize: async () => {},
    deps: { requireSharedSession, useSharedConnection, invalidCredential: () => new Error("invalid"), unavailable: () => new Error("not configured") },
  })).toStrictEqual({ ok: true, value: { connected: true } });
  expect(requireSharedSession.mock.calls).toEqual([[{}]]);
  expect(useSharedConnection.mock.calls).toEqual([[{ serverId: "calendar", credentialId, actorId: "owner-7" }]]);
});

it("refuses to switch to a local connection when the host has no local switching service", async () => {
  const context = { id: "owner-7" };
  const requireSharedSession = vi.fn();
  const unavailable = new Error("Local connection switching is unavailable");
  const authorize = vi.fn(async () => {});
  const parse = await externalMcpSharedLocalRoute.parse({ params: { serverId: "calendar" }, body: { credentialId: "ignored" }, query: {} });
  if (!parse.ok) throw new Error("the local switch must parse its path server id");
  expect(parse.value).toStrictEqual({ serverId: "calendar" });
  await expect(externalMcpSharedLocalRoute.handle({ input: parse.value, context, authorize,
    deps: { requireSharedSession, useLocalConnection: undefined, unavailable: () => unavailable },
  })).rejects.toBe(unavailable);
  expect(authorize.mock.calls).toEqual([[{ permission: "admin.integrations.manage", entityType: "integration" }]]);
  expect(requireSharedSession.mock.calls).toEqual([[{}]]);
});

it("a provider configuration refusal is a 400 with no synthetic retry delay", () => {
  const deps = providerErrorClasses({});
  const error = new deps.oauth("Provider declined the client");
  error.code = "INVALID_CLIENT"; error.retryable = false; error.operatorAction = "Check the client ID.";
  // A provider refusal is typed: its own operator copy, no incident reference, nothing recorded.
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
  const refusal = externalMcpErrorStatus({ error, deps }, { reporter });
  expect(refusal).toStrictEqual({ status: 400, body: {
    code: "INVALID_CLIENT", error: "Provider declined the client",
    details: { retryable: false, operatorAction: "Check the client ID." },
  } });
  expect(JSON.stringify(refusal)).not.toContain("ERR-");
  expect(reports).toHaveLength(0);
});

it("a valid shared selection refuses an unwired host instead of claiming it connected", async () => {
  const unavailable = new Error("Saved connection switching is unavailable");
  const requireSharedSession = vi.fn();
  await expect(externalMcpSharedSelectRoute.handle({
    input: { serverId: "calendar", body: { credentialId: "saved-7" } }, context: { id: "owner-7" }, authorize: async () => {},
    deps: { requireSharedSession, useSharedConnection: undefined, invalidCredential: () => new Error("wrong refusal"),
      unavailable: () => unavailable },
  })).rejects.toBe(unavailable);
  expect(requireSharedSession.mock.calls).toEqual([[{}]]);
});

function providerErrorClasses(_required: Record<string, never>) {
  class ApiConnection extends Error { code = "access-denied"; }
  class Validation extends Error { field = "url"; }
  class Reauth extends Error { code = "REAUTH"; settingsLink = "/settings"; }
  class SecretStore extends Error {}
  class OAuth extends Error {
    code = "OAUTH_PROVIDER_UNREACHABLE"; retryable = true; operatorAction = "retry";
    retryAfterSeconds?: number;
  }
  return { apiConnection: ApiConnection, validation: Validation, reauth: Reauth, secretStoreUnconfigured: SecretStore, oauth: OAuth };
}

it.each([undefined, {}])("an omitted connect destination %j starts a browser-local hosted grant", async body => {
  const beginConnect = vi.fn<Parameters<typeof externalMcpOAuthConnectRoute.handle>[0]["deps"]["beginConnect"]>(async () => ({
    kind: "redirect_required", authorizationUrl: "https://provider.test/authorize", expiresAt: "2031-01-01T00:00:00Z",
  }));
  const requireSharedSession = vi.fn();
  expect(await externalMcpOAuthConnectRoute.handle({ input: { serverId: "calendar", body }, context: { id: "owner-7" },
    authorize: async () => {}, deps: { beginConnect, requireSharedSession, callbackUrl: ({ serverId }) => `https://host.test/${serverId}/callback`,
      invalidDestination: () => new Error("Invalid destination") } })).toStrictEqual({ ok: true, value: {
    auth: { kind: "redirect_required", authorizationUrl: "https://provider.test/authorize", expiresAt: "2031-01-01T00:00:00Z" },
  } });
  expect(beginConnect.mock.calls).toEqual([[{ serverId: "calendar", actorId: "owner-7", redirectUri: "https://host.test/calendar/callback", delivery: "hosted" }]]);
  expect(requireSharedSession).not.toHaveBeenCalled();
});

it.each([null, "local", false, 1])("an invalid destination %j cannot start a grant", async destination => {
  const beginConnect = vi.fn();
  const requireSharedSession = vi.fn();
  const invalid = new Error("Invalid destination");
  await expect(externalMcpOAuthConnectRoute.handle({ input: { serverId: "calendar", body: { destination } }, context: { id: "owner-7" },
    authorize: async () => {}, deps: { beginConnect, requireSharedSession, callbackUrl: () => "https://host.test/callback", invalidDestination: () => invalid } }))
    .rejects.toBe(invalid);
  expect(beginConnect).not.toHaveBeenCalled();
  expect(requireSharedSession).not.toHaveBeenCalled();
});

it.each([{ params: {}, serverId: "" }, { params: { serverId: "calendar" }, serverId: "calendar" }])(
  "parses the device-poll server and forwards it exactly once: $serverId", async ({ params, serverId }) => {
    const parsed = await externalMcpOAuthPollRoute.parse({ params, query: {}, body: undefined });
    expect(parsed).toStrictEqual({ ok: true, value: { serverId } });
    if (!parsed.ok) throw new Error("device poll must parse");
    const pollDeviceAuthorization = vi.fn(async () => ({ status: "pending" as const, retryAfterSeconds: 9 }));
    expect(await externalMcpOAuthPollRoute.handle({ input: parsed.value, authorize: async () => {}, deps: { pollDeviceAuthorization } }))
      .toStrictEqual({ ok: true, value: { status: "pending", retryAfterSeconds: 9 } });
    expect(pollDeviceAuthorization.mock.calls).toEqual([[{ serverId }]]);
  },
);

it("the browser hop preserves the empty missing-server value and binds only its own cookie", async () => {
  const beginConnect = vi.fn<Parameters<typeof externalMcpBrowserSignInRoute.handle>[0]["deps"]["beginConnect"]>(async () => ({
    kind: "redirect_required", authorizationUrl: "https://provider.test/authorize", expiresAt: "2031-01-01T00:00:00Z",
  }));
  const bindingCookie = vi.fn(() => "oauth-binding=browser-9; HttpOnly");
  const response = await externalMcpBrowserSignInRoute.handle({ raw: { params: {}, query: {}, body: undefined }, context: { id: "owner-7" },
    authorize: async () => {}, deps: { beginConnect, bindingCookie, makeBinding: () => "browser-9", callbackUrl: () => "https://host.test/callback",
      deviceSignInRefusal: { error: "Use device sign-in", code: "MCP_DEVICE_SIGN_IN_REQUIRED" } } });
  expect(beginConnect.mock.calls).toEqual([[{ serverId: "", actorId: "owner-7", redirectUri: "https://host.test/callback", browserBinding: "browser-9" }]]);
  expect(response.status).toBe(302);
  expect(Object.fromEntries(response.headers)).toEqual({ "cache-control": "no-store", "referrer-policy": "no-referrer",
    "set-cookie": "oauth-binding=browser-9; HttpOnly", location: "https://provider.test/authorize" });
  expect(bindingCookie.mock.calls).toEqual([[{ browserBinding: "browser-9" }]]);
  expect(await response.text()).toBe("");
});
