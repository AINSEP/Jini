import { expect, test } from "vitest";
import { ToolInputError } from "@jini-ai/core";
import { hostedGate, hostedOrigin, hostedRow } from "../../__tests__/hosted-gate.fixture.js";
import { externalMcpAdmissionRevision } from "../access.js";
import { rosterRefusalFor } from "../revocation.js";
import type { FederatedCallTarget } from "../../ports.js";

const call: FederatedCallTarget = {
  remoteName: "write_thing", declaredAnnotations: { readOnlyHint: false }, origin: hostedOrigin,
};

// Preserve the shared decisions from the retired alternate gate against the live row contract.
test.each([
  [hostedRow, call, null],
  [null, call, "removed"],
  [{ ...hostedRow, enabled: false }, call, "turned-off"],
  [{ ...hostedRow, command: "changed", enabled: false }, call, "changed"],
  [{ ...hostedRow, authMode: "oauth", oauthStatus: "disconnected" }, call, "changed"],
  [{ ...hostedRow, allowedToolNames: "[]" }, call, "tool-not-allowed"],
  [{ ...hostedRow, writeAllowedToolNames: "[]" }, call, "write-not-allowed"],
  [null, { ...call, origin: undefined }, "unverifiable"],
  [hostedRow, { ...call, origin: { kind: "preset" } }, "unverifiable"],
] as const)("current row %j with call %j yields %s", (record, target, reason) => {
  expect(rosterRefusalFor({ record, call: target })).toBe(reason);
});

test("disconnection wins over missing grants for an admitted OAuth source", () => {
  const record = { ...hostedRow, authMode: "oauth" as const, oauthStatus: "disconnected" as const, allowedToolNames: "[]" };
  expect(rosterRefusalFor({ record, call: { ...call, origin: { kind: "roster", admissionRevision: externalMcpAdmissionRevision(record) } } })).toBe("disconnected");
});

test("the live gate rereads the row for disable, reenable and removal", async () => {
  let current: typeof hostedRow | null = hostedRow;
  const reads: unknown[] = [];
  const gate = hostedGate({ read: async input => { reads.push(input); return current; } });
  await expect(gate("service", call)).resolves.toBe("current-grants-checked");
  current = { ...hostedRow, enabled: false };
  await expect(gate("service", call)).rejects.toMatchObject({ refusal: { label: "Service", reason: "turned-off" } });
  current = hostedRow;
  await expect(gate("service", call)).resolves.toBe("current-grants-checked");
  current = null;
  await expect(gate("service", call)).rejects.toMatchObject({ refusal: { label: null, reason: "removed" } });
  expect(reads).toEqual(Array.from({ length: 4 }, () => ({ workspaceId: "workspace", serverId: "service" })));
});

test("unreadable rows fail closed and reveal driver detail only to diagnostics", async () => {
  const error = new Error("private/db/path");
  const diagnostics: unknown[] = [];
  const gate = hostedGate({ read: async () => { throw error; }, logUnreadableRow: event => { diagnostics.push(event); } });
  await expect(gate("service", call)).rejects.toMatchObject({ message: "refused:unverifiable", refusal: { label: null, reason: "unverifiable" } });
  expect(diagnostics).toEqual([{ connectionId: "service", error }]);
});

test("an active provisioning plugin offers access recovery until its source is enabled again", async () => {
  let record = { ...hostedRow, provisionedByPluginId: "plugin-documents", enabled: false };
  const reads: unknown[] = [];
  const gate = hostedGate({ read: async input => { reads.push(input); return record; } });
  const target = { ...call, origin: { kind: "roster" as const, admissionRevision: externalMcpAdmissionRevision(record) } };
  await expect(gate("service", target)).rejects.toBeInstanceOf(ToolInputError);
  await expect(gate("service", target)).rejects.toThrow(new ToolInputError({ message: "review plugin access" }));
  record = { ...record, enabled: true };
  await expect(gate("service", target)).resolves.toBe("current-grants-checked");
  expect(reads).toEqual(Array.from({ length: 3 }, () => ({ workspaceId: "workspace", serverId: "service" })));
});

test("offers write access review for a manual connection and refuses the current call", async () => {
  const record = { ...hostedRow, provisionedByPluginId: null, writeAllowedToolNames: "[]" };
  const offers: unknown[] = [];
  const gate = hostedGate({ read: async () => record, offerWriteAccess: review => { offers.push(review); } });
  const context = { run: { id: "run" }, principal: { id: "operator" } };
  await expect(gate("service", call, context)).rejects.toMatchObject({ refusal: { reason: "write-not-allowed" } });
  expect(offers).toEqual([{ ...context, serverId: "service", remoteName: call.remoteName }]);
});

test("preset provenance still refuses an OAuth source awaiting reauthorization", async () => {
  const gate = hostedGate({ read: async () => ({ ...hostedRow, authMode: "oauth", oauthStatus: "needs_reauth" }) });
  await expect(gate("service", { ...call, origin: { kind: "preset" } }))
    .rejects.toThrow(new Error("reauth required"));
});

test("a plugin off for the run's scope refuses its connection, as does a call with no run to resolve", async () => {
  const gate = hostedGate({ read: async () => ({ ...hostedRow, provisionedByPluginId: "plugin-documents" }),
    isPluginEnabled: async (_pluginId, options) => options?.pluginScope !== "app-b", scopeFor: ({ run }) => run.id });
  const inRun = (id: string) => ({ run: { id }, principal: { id: "owner" } });

  await expect(gate("service", call, inRun("app-a"))).resolves.toBe("current-grants-checked");
  await expect(gate("service", call, inRun("app-b"))).rejects.toThrow("enable plugin");
  await expect(gate("service", call)).rejects.toThrow("enable plugin");
});

test("the live authorization gate keeps legacy empty grants closed and accepts an explicit wildcard", async () => {
  const row = { ...hostedRow, allowedToolNames: "[]", writeAllowedToolNames: "[]" };
  const gate = hostedGate({ read: async () => row });
  await expect(gate("service", call)).rejects.toMatchObject({ refusal: { reason: "tool-not-allowed" } });
  row.allowedToolNames = '["*"]';
  row.writeAllowedToolNames = '["*"]';
  await expect(gate("service", call)).resolves.toBe("current-grants-checked");
});
