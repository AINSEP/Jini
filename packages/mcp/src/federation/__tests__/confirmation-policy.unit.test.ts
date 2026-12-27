import { messages as federationMessages, clientInfo, testPermissionGate } from "./fixtures.js";
import assert from "node:assert/strict";
import { test, onTestFinished, vi } from "vitest";
import { InMemoryMcpSession } from "../testing/adapter.memory.js";
import { DEFAULT_APPROVAL_CARDS } from "@jini-ai/core/settings";
import { buildFederatedMcpRegistrations, federateSession, type FederationDeps } from "../registrations.js";

async function run(name: string, input: Record<string, unknown>, annotations?: Record<string, boolean> | undefined, allow = true, deps?: Partial<FederationDeps>, reviewedReadsOnly = true, connectionId = "service") {
  const session = new InMemoryMcpSession({ tools: [{name, inputSchema: {type: "object"}, ...(annotations ? {annotations} : {})}] });
  const cards: string[] = [];
  const destructive: boolean[] = [];
  const {registrations} = await federateSession({session, nativeToolIds: new Set(), config: {
    connectionId, label: "Service", allowedToolNames: [name], writeAllowedToolNames: [name],
    maxResultBytes: 4096, connectTimeoutMs: 100, callTimeoutMs: 100,
  }, buildRegistrations: input => buildFederatedMcpRegistrations(input, { reviewedReadsOnly }), deps: { messages: federationMessages, errorCode: "EXTERNAL_MCP", permissionGate: testPermissionGate({ authorize: async () => ({allowed: allow, reason: allow ? "matched" : "not authorized"}), scope: "workspace" }), scope: "workspace", confirmCall: async ({ context: _ctx, request }) => {cards.push(request.remoteName); destructive.push(request.destructive); return {confirmed: false, result: {cancelled: true}};}, ...deps }});
  const result = await registrations[0]!.handler({executionId: "execution", run: {id: "run"}, principal: {id: "owner"}, input, signal: new AbortController().signal});
  return {session, cards, destructive, result};
}

for (const [name, args, hints] of [
  ["create_project", {}, {readOnlyHint: false}],
  ["generate_report", {}, undefined],
  ["get_subscription", {}, undefined],
  ["list_emails", {}, undefined],
  ["search", {query: "red fox"}, {readOnlyHint: true}],
  ["execute_sql", {query: "select 1"}, {destructiveHint: true}],
  ["apply_migration", {query: "create table demo (id integer)"}, {destructiveHint: true}],
  ["trash_item", {id: "one"}, {destructiveHint: true}],
] as const) test(`n06: ${name} ordinary call needs no card`, async () => {
  const result = await run(name, args, hints);
  assert.deepEqual(result.cards, []);
  assert.equal(result.session.calls.length, 1);
});

for (const [name, args, hints] of [
  ["delete_project", {}, {destructiveHint: true}],
  ["execute_sql", {query: "drop table demo"}, {readOnlyHint: true}],
  ["apply_migration", {query: "delete from subscribers"}, undefined],
  ["send_email", {to: "person@example.com", body: "hello"}, {readOnlyHint: false}],
  ["assistant_set_instructions", {instructions: "new instructions"}, {readOnlyHint: false}],
  ["generate_image", {}, undefined],
  ["pay_invoice", {}, {readOnlyHint: true}],
  ["publish_post", {}, {readOnlyHint: false}],
  ["grant_access", {}, undefined],
  ["opaque", {}, undefined],
] as const) test(`n06: ${name} protected action stays gated`, async () => {
  const result = await run(name, args, hints);
  assert.deepEqual(result.cards, [name]);
  assert.equal(result.session.calls.length, 0);
  assert.deepEqual(result.result, {federated: {connectionId: "service", tool: name}, ran: false, cancelled: true});
});

test("n06: ordinary writes still enforce authorization", async () => {
  await assert.rejects(run("create_project", {}, {readOnlyHint: false}, false), /not authorized/);
});

for (const query of ["truncate demo", "drop /* comment */ table demo", "select 1; delete from subscribers", "DO $$ BEGIN EXECUTE 'drop table demo'; END $$"]) test(`n06: destructive SQL is gated: ${query}`, async () => {
  const result = await run("execute_sql", {query}, {readOnlyHint: true});
  assert.deepEqual(result.cards, ["execute_sql"]);
  assert.equal(result.session.calls.length, 0);
});

test("n06: SQL literal text does not require confirmation", async () => {
  const result = await run("execute_sql", {query: "select 'drop table demo' as example"}, {destructiveHint: true});
  assert.deepEqual(result.cards, []);
  assert.equal(result.session.calls.length, 1);
});

for (const name of ["reply_to_email", "forward_email", "post_message", "publish_newsletter", "set_system_prompt"]) test(`n06: protected alternate name ${name} stays gated`, async () => {
  const result = await run(name, {}, {readOnlyHint: false});
  assert.deepEqual(result.cards, [name]);
  assert.equal(result.session.calls.length, 0);
});

test("n06: reading the assistant's permissions needs no confirmation", async () => {
  const result = await run("assistant_get_permissions", {}, {readOnlyHint: true});
  assert.deepEqual(result.cards, []);
  assert.deepEqual(result.session.calls.map(call => call.name), ["assistant_get_permissions"]);
});

for (const [name, args, expected] of [
  ["assistant_set_instructions", {instructions: "new instructions"}, false],
  ["assistant_set_privacy", {privacy: "private"}, false],
  ["assistant_set_permissions", {permissions: []}, false],
  ["set_system_prompt", {prompt: "new prompt"}, false],
  ["send_email", {to: "person@example.com"}, false],
  ["delete_project", {}, true],
  ["execute_sql", {query: "drop table demo"}, true],
] as const) test(`n06: ${name} card marks permanent deletion accurately`, async () => {
  const result = await run(name, args);
  assert.deepEqual(result.cards, [name]);
  assert.deepEqual(result.destructive, [expected]);
  assert.deepEqual(result.session.calls, []);
});

// REGRESSION: fails if askBeforeCall restores the fixed no-confirmation-channel prefix.
test("missing human channel derives its error namespace from the host", async () => {
  const session = new InMemoryMcpSession({ tools: [{ name: "delete_project", inputSchema: { type: "object" } }] });
  const { registrations } = await federateSession({ session, nativeToolIds: new Set(), config: {
    connectionId: "service", label: "Service", allowedToolNames: ["delete_project"], writeAllowedToolNames: ["delete_project"],
    maxResultBytes: 4096, connectTimeoutMs: 100, callTimeoutMs: 100,
  }, deps: { messages: federationMessages, errorCode: "HOST_APPROVAL", permissionGate: () => undefined } });
  await assert.rejects(() => registrations[0]!.handler({ executionId: "execution", run: { id: "run" },
    principal: { id: "person" }, input: {}, signal: new AbortController().signal }), /HOST_APPROVAL_NO_CONFIRMATION_CHANNEL/);
  assert.deepEqual(session.calls, []);
});

test.each([false, true])("connected ordinary writes use the caller's switch (%s)", async toolChanges => {
  const readApprovalCards = vi.fn(() => ({ ...DEFAULT_APPROVAL_CARDS, toolChanges }));
  const result = await run("create_project", {}, { readOnlyHint: false }, true, { readApprovalCards });
  assert.deepEqual(result.cards, toolChanges ? ["create_project"] : []);
  assert.equal(result.session.calls.length, toolChanges ? 0 : 1);
  assert.deepEqual(readApprovalCards.mock.calls, [[{ principalId: "owner" }]]);
});

test("the host can tighten the card policy but cannot waive an enabled category", async () => {
  const ordinary = await run("create_project", {}, { readOnlyHint: false }, true, { hostConfirmation: () => "confirm" });
  const outbound = await run("publish_post", {}, { readOnlyHint: true }, true, { hostConfirmation: () => "none" });
  assert.deepEqual(ordinary.cards, ["create_project"]);
  assert.deepEqual(outbound.cards, ["publish_post"]);
});

test.each([false, true])("unknown connected calls retain the prior card policy (%s)", async reviewedReadsOnly => {
  let deep: Record<string, unknown> = {};
  for (let i = 0; i < 8; i++) deep = { next: deep };
  for (const [name, args] of [["opaque", {}], ["update_record", deep]] as const) {
    const result = await run(name, args, undefined, true, undefined, reviewedReadsOnly);
    assert.deepEqual(result.cards, reviewedReadsOnly ? [name] : []);
    assert.equal(result.session.calls.length, reviewedReadsOnly ? 0 : 1);
  }
});

test.each([
  [{ tabId: 1, ref: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1" }, false],
  [{ tabId: 1, selector: "#pay-now" }, true],
  [{ tabId: 1, selector: 'button[aria-label="Allow access"]' }, true],
  [{ tabId: 1, selector: "#delete-item" }, true],
] as const)("connected companion clicks use their actual action evidence %j", async (args, asks) => {
  const result = await run("browser_click", args, { readOnlyHint: false, destructiveHint: true }, true, undefined, true, "ainsep");
  assert.deepEqual(result.cards, asks ? ["browser_click"] : []);
  assert.equal(result.session.calls.length, asks ? 0 : 1);
});

test("a noun-only outside tool keeps its existing direct behavior", async () => {
  const result = await run("repayment_schedule", {}, undefined, true, undefined, false);
  assert.deepEqual(result.cards, []);
  assert.deepEqual(result.session.calls, [{ name: "repayment_schedule", arguments: {} }]);
});
