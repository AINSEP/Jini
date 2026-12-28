import type { JsonRouteSpec } from "@jini-ai/core/contracts/server";
import type {
  ExternalMcpAdmissionsEnvelope, ExternalMcpDeleteEnvelope, ExternalMcpListEnvelope, ExternalMcpOAuthDisconnectEnvelope, ExternalMcpPutEnvelope,
  ExternalMcpToolApprovalDto, ExternalMcpToolApprovalRevokeEnvelope, ExternalMcpToolApprovalsEnvelope,
} from "@jini-ai/core/contracts/site/cms-external-mcp";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { describe, expect, it } from "vitest";

import { externalMcpAdmissionsRoute } from "../admissions.js";
import { externalMcpDeleteRoute } from "../delete.js";
import { externalMcpListRoute } from "../list.js";
import { externalMcpOAuthDisconnectRoute } from "../oauth-disconnect.js";
import { externalMcpPutRoute } from "../put.js";
import { externalMcpParam } from "../shared.js";
import { externalMcpToolApprovalRevokeRoute, externalMcpToolApprovalsListRoute } from "../tool-approvals.js";
import { FakeLoweringError, FakeSecretStoreError, FakeValidationError, instanceOf, isSecretStoreUnconfiguredError, isValidationError, PRINCIPAL, recordingAuthorize, refusalOf } from "./helpers.js";

type ExternalMcpToolApprovalsLister = Parameters<typeof externalMcpToolApprovalsListRoute.handle>[0]["deps"]["listApprovals"];

/**
 * @file rv1123e K1 migration: the external-MCP wire DTOs are declared once in neutral Core
 * (`@jini-ai/core/contracts/site/cms-external-mcp`); every route spec answers exactly those shapes,
 * and the family's helpers take object arguments with byte-identical output.
 */
/** Mutual assignability, checked by the compiler: `true` only when each side accepts the other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** The body type a route spec answers with. */
type OutputOf<S> = S extends JsonRouteSpec<infer _I, infer O, infer _D, infer _C> ? O : never;

describe("external-mcp wire DTOs", () => {
  it("answers every route with its Core envelope", () => {
    // A spec that drifts from the Core declaration (or the reverse) fails `tsrs` here.
    const parity: [
      Same<OutputOf<typeof externalMcpListRoute>, ExternalMcpListEnvelope>, Same<OutputOf<typeof externalMcpPutRoute>, ExternalMcpPutEnvelope>,
      Same<OutputOf<typeof externalMcpDeleteRoute>, ExternalMcpDeleteEnvelope>, Same<OutputOf<typeof externalMcpAdmissionsRoute>, ExternalMcpAdmissionsEnvelope>,
      Same<OutputOf<typeof externalMcpToolApprovalsListRoute>, ExternalMcpToolApprovalsEnvelope>,
      Same<OutputOf<typeof externalMcpToolApprovalRevokeRoute>, ExternalMcpToolApprovalRevokeEnvelope>,
      Same<OutputOf<typeof externalMcpOAuthDisconnectRoute>, ExternalMcpOAuthDisconnectEnvelope>,
      // The list port answers rows typed by the Core DTO (the route still projects them to its four fields).
      Same<Awaited<ReturnType<ExternalMcpToolApprovalsLister>>[number], ExternalMcpToolApprovalDto>,
    ] = [true, true, true, true, true, true, true, true];
    expect(parity).toEqual([true, true, true, true, true, true, true, true]);
  });

  it("reads params and maps errors through the live PUT handler with the hand-written bodies", async () => {
    expect(externalMcpParam({ params: {}, name: "serverId" })).toBe("");
    expect(externalMcpParam({ params: { serverId: "s1" }, name: "serverId" })).toBe("s1");
    const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
    const call = ({ error }: { error: Error }) => externalMcpPutRoute.handle({
      input: { serverId: "s1", body: {} }, context: PRINCIPAL, authorize: recordingAuthorize().authorize,
      deps: {
        workspaceId: "ws-1", saveServer: async () => { throw error; }, notifyRosterChanged: async () => {},
        describeOwnership: ({ server }) => ({ ...server, builtIn: false }),
        isToolAccessLoweringError: instanceOf({ ErrorClass: FakeLoweringError }), isValidationError, isSecretStoreUnconfiguredError,
      },
    }, { reporter });
    // A field refusal is typed and caller-safe: its own message, no incident reference, nothing recorded.
    const invalid = await refusalOf(() => call({ error: new FakeValidationError("bad", "command") }));
    expect(invalid).toEqual({
      status: 400, body: { error: "bad", code: "INVALID_MCP_SERVER", details: { field: "command" } },
    });
    expect(JSON.stringify(invalid)).not.toContain("ERR-");
    expect(reports).toHaveLength(0);
    expect(await refusalOf(() => call({ error: new FakeSecretStoreError("no key") }))).toEqual({
      status: 503, body: { error: "Set up or restore the site key before reconnecting. (error ERR-1111-1111-1111-0001)", code: "SECRET_STORE_UNCONFIGURED" },
    });
    // A missing secret store is a 5xx fault: exactly one incident, whose id the copy names.
    expect(reports).toHaveLength(1);
    const unmapped = new Error("boom");
    await expect(call({ error: unmapped })).rejects.toThrow(unmapped);
  });
});
