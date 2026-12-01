import { expect, test } from "vitest";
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
