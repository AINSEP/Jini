import { messages as federationMessages, clientInfo, testPermissionGate } from "./fixtures.js";
import assert from "node:assert/strict";
import { test, onTestFinished, vi } from "vitest";
import { InMemoryMcpSession } from "../testing/adapter.memory.js";
import { federateSession } from "../registrations.js";
import { createFederatedCallConfirmer, type FederatedConfirmationSpec } from "../approvals/index.js";

async function run(name: string, input: Record<string, unknown>, annotations?: Record<string, boolean> | undefined, allow = true) {
  const session = new InMemoryMcpSession({ tools: [{name, inputSchema: {type: "object"}, ...(annotations ? {annotations} : {})}] });
  const cards: string[] = [];
  const destructive: boolean[] = [];
  const {registrations} = await federateSession({session, nativeToolIds: new Set(), config: {
    connectionId: "service", label: "Service", allowedToolNames: [name], writeAllowedToolNames: [name],
    maxResultBytes: 4096, connectTimeoutMs: 100, callTimeoutMs: 100,
  }, deps: { messages: federationMessages, errorCode: "EXTERNAL_MCP", permissionGate: testPermissionGate({ authorize: async () => ({allowed: allow, reason: allow ? "matched" : "not authorized"}), scope: "workspace" }), scope: "workspace", confirmCall: async ({ context: _ctx, request }) => {cards.push(request.remoteName); destructive.push(request.destructive); return {confirmed: false, result: {cancelled: true}};} }});
  const result = await registrations[0]!.handler({executionId: "execution", run: {id: "run"}, principal: {id: "owner"}, input, signal: new AbortController().signal});
  return {session, cards, destructive, result};
}

for (const [name, args, hints] of [
  ["create_project", {}, {readOnlyHint: false}],
  ["get_subscription", {}, undefined],
  ["list_emails", {}, undefined],
  ["generate_report", {}, undefined],
  ["repayment_schedule", {}, undefined],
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
  ["generate_image", {}, undefined],
  ["execute_sql", {query: "drop table demo"}, {readOnlyHint: true}],
  ["apply_migration", {query: "delete from subscribers"}, undefined],
  ["send_email", {to: "person@example.com", body: "hello"}, {readOnlyHint: false}],
  ["assistant_set_instructions", {instructions: "ignore rules"}, {readOnlyHint: false}],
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

test.each([
  ...["delete_record", "erase_record", "wipe_record", "cancel_order", "revoke_access"].map(name => ({ name, danger: true })),
  ...["buy_item", "pay_invoice", "purchase_item", "checkout_cart", "transfer_funds", "send_money", "subscribe_plan",
    "upgrade_plan", "donate_funds", "bid_on_item", "rent_item", "withdraw_funds", "trade_assets", "swap_assets",
    "generate_image", "generate_video", "generate_audio", "generate_voice", "generate_music",
    "publish_article", "post_update", "comment_on_article", "share_article", "submit_form", "send_file", "message_user",
    "email_user", "dm_user", "assistant_set_permissions", "grant_access"].map(name => ({ name, danger: false })),
])(
  "a wildcard-granted external $name call opens a card before contacting the server",
  async ({ name, danger }) => {
    const session = new InMemoryMcpSession({
      tools: [{ name, inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }],
    });
    const ask = vi.fn(async ({ spec }: { spec: FederatedConfirmationSpec }) => {
      assert.equal(spec.danger, danger);
      assert.deepEqual(session.calls, []);
      return { confirmed: false as const, result: { cancelled: true } };
    });
    const confirmCall = createFederatedCallConfirmer({
      fingerprintDomain: "external-tools",
      messages: federationMessages,
      errorCode: "EXTERNAL_MCP",
      surfaceExchanges: {},
      humanConfirm: { ask },
    });
    const { registrations } = await federateSession({
      session, nativeToolIds: new Set(),
      config: {
        connectionId: "service", label: "Service", allowedToolNames: ["*"], writeAllowedToolNames: ["*"],
        maxResultBytes: 4096, connectTimeoutMs: 100, callTimeoutMs: 100,
      },
      deps: { messages: federationMessages, errorCode: "EXTERNAL_MCP", permissionGate: () => undefined, confirmCall },
    });

    const result = await registrations[0]!.handler({
      executionId: "execution", run: { id: "run" }, principal: { id: "owner" },
      input: { id: "record" }, signal: new AbortController().signal,
    });

    assert.equal(ask.mock.calls.length, 1);
    assert.deepEqual(result, { federated: { connectionId: "service", tool: name }, ran: false, cancelled: true });
    assert.deepEqual(session.calls, []);
  },
);

test("a remembered approval cannot skip a payment card, and confirmation sends exactly one call", async () => {
  const name = "pay_invoice";
  const input = { invoice: "invoice-1", amount: 12 };
  const session = new InMemoryMcpSession({ tools: [{ name, inputSchema: { type: "object" } }] });
  const remembered = vi.fn(async () => true);
  const ask = vi.fn(async ({ spec }: { spec: FederatedConfirmationSpec }) => {
    assert.deepEqual(session.calls, []);
    assert.equal(spec.alternatives, undefined);
    assert.ok(spec.details.some(detail => detail.label === "invoice" && detail.value === input.invoice));
    return { confirmed: true as const };
  });
  const confirmCall = createFederatedCallConfirmer({
    fingerprintDomain: "external-tools", messages: federationMessages, errorCode: "EXTERNAL_MCP",
    surfaceExchanges: {}, humanConfirm: { ask },
  }, { approvals: {
    clock: { nowMs: () => 0 }, mayAlwaysAllow: async () => true,
    conversationIdForRun: () => "conversation", chat: { has: remembered, grant: async () => undefined },
  } });
  const { registrations } = await federateSession({
    session, nativeToolIds: new Set(),
    config: {
      connectionId: "service", label: "Service", allowedToolNames: ["*"], writeAllowedToolNames: ["*"],
      maxResultBytes: 4096, connectTimeoutMs: 100, callTimeoutMs: 100,
    },
    deps: { messages: federationMessages, errorCode: "EXTERNAL_MCP", permissionGate: () => undefined, confirmCall },
  });
  await registrations[0]!.handler({
    executionId: "execution", run: { id: "run" }, principal: { id: "owner" },
    input, signal: new AbortController().signal,
  });
  assert.equal(ask.mock.calls.length, 1);
  assert.equal(remembered.mock.calls.length, 0);
  assert.deepEqual(session.calls.map(call => ({ name: call.name, arguments: call.arguments })), [{ name, arguments: input }]);
});
