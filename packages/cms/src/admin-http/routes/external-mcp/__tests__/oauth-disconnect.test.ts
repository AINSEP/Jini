import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { describe, expect, it } from "vitest";
import { externalMcpOAuthDisconnectRoute, type ExternalMcpOAuthDisconnectRouteDeps } from "../oauth-disconnect.js";
import {
  FakeApiConnectionError, FakeOAuthError, FakeReauthError, FakeSecretStoreError, FakeValidationError, instanceOf, isSecretStoreUnconfiguredError, isValidationError,
  PERMISSION_CALL, PRINCIPAL, raw, recordingAuthorize, refusalOf, signal,
} from "./helpers.js";

function deps(outcome?: Error) {
  const asked: unknown[] = [];
  const d: ExternalMcpOAuthDisconnectRouteDeps = {
    disconnect: async (input) => { asked.push(input); if (outcome) throw outcome; },
    isApiConnectionError: instanceOf({ ErrorClass: FakeApiConnectionError }),
    isValidationError,
    isReauthRequiredError: instanceOf({ ErrorClass: FakeReauthError }),
    isSecretStoreUnconfiguredError,
    isOAuthError: instanceOf({ ErrorClass: FakeOAuthError }),
  };
  return { d, asked };
}
const call = (d: ExternalMcpOAuthDisconnectRouteDeps, authorize = recordingAuthorize().authorize, reporter?: ReturnType<typeof createRecordingReporter>["reporter"]) =>
  externalMcpOAuthDisconnectRoute.handle({ input: { serverId: "s1" }, deps: d, context: PRINCIPAL, authorize }, { signal, reporter });

describe("externalMcpOAuthDisconnectRoute", () => {
  it("keeps the method and path and reads :serverId, falling back to an empty id", () => {
    expect(externalMcpOAuthDisconnectRoute.method).toBe("delete");
    expect(externalMcpOAuthDisconnectRoute.path).toBe("/api/admin/v1/workspaces/:workspaceId/mcp-servers/:serverId/oauth");
    expect(externalMcpOAuthDisconnectRoute.maxBodyBytes).toBeUndefined();
    expect(externalMcpOAuthDisconnectRoute.parse(raw({ serverId: "s1" }))).toEqual({ ok: true, value: { serverId: "s1" } });
    expect(externalMcpOAuthDisconnectRoute.parse(raw({}))).toEqual({ ok: true, value: { serverId: "" } });
  });

  it("authorizes, disconnects the server and reports restartRequired", async () => {
    const { d, asked } = deps();
    const { authorize, calls } = recordingAuthorize();
    expect(await call(d, authorize)).toEqual({ ok: true, value: { disconnected: true, restartRequired: true } });
    expect(calls).toEqual([PERMISSION_CALL]);
    expect(asked).toEqual([{ serverId: "s1" }]);
  });

  const cases: Array<[string, Error, number, unknown]> = [
    ["an access-denied connection error", new FakeApiConnectionError("denied by vendor", "access-denied"), 403, { error: "denied by vendor", code: "access-denied" }],
    ["another connection error", new FakeApiConnectionError("bad state", "invalid-state"), 400, { error: "bad state", code: "invalid-state" }],
    ["a validation error", new FakeValidationError("bad id", "credentialId"), 400, { error: "bad id", code: "INVALID_MCP_SERVER", details: { field: "credentialId" } }],
    ["a reauth-required error", new FakeReauthError("sign in again"), 409, { error: "sign in again", code: "EXTERNAL_MCP_REAUTH_REQUIRED", details: { retryable: false, settingsLink: "/settings/mcp" } }],
    ["a missing secret store", new FakeSecretStoreError("no key"), 503, { error: "Set up or restore the site key before reconnecting. (error ERR-0000-0000-0000-0000)", code: "SECRET_STORE_UNCONFIGURED" }],
    ["an unreachable provider", new FakeOAuthError("down", "OAUTH_PROVIDER_UNREACHABLE", true, "wait", 30), 502, { error: "Could not reach the sign-in provider. Check the connection or try again later. (error ERR-0000-0000-0000-0000)", code: "OAUTH_PROVIDER_UNREACHABLE", details: { retryable: true, operatorAction: "wait", retryAfterSeconds: 30 } }],
    ["a provider refusal", new FakeOAuthError("no", "OAUTH_INVALID_CLIENT", false, "check id"), 400, { error: "no", code: "OAUTH_INVALID_CLIENT", details: { retryable: false, operatorAction: "check id" } }],
  ];
  for (const [name, error, status, body] of cases) {
    // Typed 4xx refusals answer their own message and record nothing; the 5xx answers carry fixed
    // copy and exactly one recorded incident reference.
    it(`maps ${name} to ${status}`, async () => {
      const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
      const refusal = await refusalOf(() => call(deps(error).d, undefined, reporter));
      expect(refusal).toEqual({ status, body });
      const recordsIncident = JSON.stringify(body).includes("(error ERR-");
      expect(reports).toHaveLength(recordsIncident ? 1 : 0);
      expect(JSON.stringify(refusal).includes("ERR-")).toBe(recordsIncident);
    });
  }

  it("does not disconnect when authorization refuses, and rethrows anything unmapped", async () => {
    const { d, asked } = deps();
    await expect(call(d, recordingAuthorize(["admin.integrations.manage"]).authorize)).rejects.toThrow("denied");
    expect(asked).toEqual([]);
    await expect(call(deps(new Error("db down")).d)).rejects.toThrow("db down");
  });
});
