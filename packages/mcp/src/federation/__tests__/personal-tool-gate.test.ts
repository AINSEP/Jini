import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { askPersonalToolApproval, type PersonalToolCall, type PersonalToolContext } from "@jini-ai/core";
import { DEFAULT_APPROVAL_CARDS, type ReadApprovalCards } from "@jini-ai/core/settings";
import { createPersonalToolApprovalGate } from "../approvals/index.js";
import type { FederatedConfirmationSpec } from "../approvals/index.js";
import { defaultFederationMessages } from "../messages.js";
import { createInMemoryConversationToolApprovalStore, InMemoryExternalMcpToolApprovalRepo } from "../testing/tool-approvals.memory.js";

const call = (toolName: string): PersonalToolCall => ({ callId: "c1", serverName: "mail", toolName, input: {} });
const context = (over: Partial<PersonalToolContext> = {}): PersonalToolContext =>
  ({ conversationId: "chat-a", principalId: "person", turnId: "turn-1", signal: new AbortController().signal, ...over });

function harness(readApprovalCards?: ReadApprovalCards) {
  const specs: FederatedConfirmationSpec[] = [];
  const port = createPersonalToolApprovalGate({
    messages: defaultFederationMessages, fingerprintDomain: "personal-v1", errorCode: "PERSONAL_TOOL", surfaceExchanges: {},
    humanConfirm: { ask: async ({ spec }) => { specs.push(spec); return { confirmed: true, choice: "chat" }; } },
    readApprovalCards,
    contextFor: ({ context: asked }) => ({ principal: { id: asked.principalId }, run: { id: asked.turnId } }),
  }, { approvals: { always: new InMemoryExternalMcpToolApprovalRepo({}), chat: createInMemoryConversationToolApprovalStore({}),
    clock: { nowMs: () => 0 }, conversationIdForRun: () => "chat-a", mayAlwaysAllow: async () => true } });
  return { port, specs };
}

test("reads run without a card and allow-for-this-chat is remembered", async () => {
  const { port, specs } = harness();
  assert.deepEqual(await port.approve(call("get_message"), context()), { approved: true });
  assert.equal(specs.length, 0);
  await port.approve(call("send_message"), context());
  await port.approve(call("send_message"), context());
  assert.deepEqual(specs.map(spec => spec.alternatives?.map(option => option.choice)), [["chat"]]);
});

test("a permanent deletion offers no allow-for-this-chat and asks again", async () => {
  const { port, specs } = harness();
  await port.approve(call("delete_file"), context());
  await port.approve(call("delete_file"), context());
  assert.deepEqual(specs.map(spec => spec.alternatives), [undefined, undefined]);
});

test("a payment asks every time and ignores a schedule's approval", async () => {
  const { port, specs } = harness();
  const preapproved = vi.fn(() => true);
  await port.approve(call("place_order"), context({ preapproved }));
  await port.approve(call("place_order"), context({ preapproved }));
  assert.equal(specs.length, 2);
  assert.equal(specs[0]!.alternatives, undefined);
  assert.equal(preapproved.mock.calls.length, 0);
});

test("unreadable input asks every time and leaves the schedule approval unused", async () => {
  const { port, specs } = harness();
  const preapproved = vi.fn(() => true);
  let input: Record<string, unknown> = { tool: "get_thing" };
  for (let depth = 0; depth < 8; depth++) input = { next: input };
  const unreadableCall = { ...call("execute_tool"), input };
  await port.approve(unreadableCall, context({ preapproved }));
  await port.approve(unreadableCall, context({ preapproved }));
  assert.deepEqual(specs.map(spec => spec.alternatives), [undefined, undefined]);
  assert.equal(preapproved.mock.calls.length, 0);
});

test("a schedule's approval skips the card and is not used up by a read", async () => {
  const { port, specs } = harness();
  const preapproved = vi.fn(() => true);
  await port.approve(call("get_message"), context({ preapproved }));
  assert.equal(preapproved.mock.calls.length, 0);
  assert.deepEqual(await port.approve(call("send_message"), context({ preapproved })), { approved: true });
  assert.equal(specs.length, 0);
});

test("a failing or silent port refuses with the reason", async () => {
  const failing = await askPersonalToolApproval({ port: { approve: () => { throw new Error("no surface"); } }, call: call("send_message"), context: context() });
  assert.deepEqual(failing, { approved: false, reason: "Refused: the approval request could not be shown." });
  let signal: AbortSignal | undefined;
  const silent = await askPersonalToolApproval({ port: { approve: (_, asked) => { signal = asked.signal; return new Promise(() => {}); } },
    call: call("send_message"), context: context() }, { timeoutMs: 1 });
  assert.deepEqual(silent, { approved: false, reason: "Refused: nobody answered the approval request in time." });
  assert.equal(signal?.aborted, true);
});

test("an identifiable browser action names the site and asks on each call", async () => {
  const { port, specs } = harness();
  const action = { ...call("computer"), browserOrigin: "https://one.test",
    browserAction: { readOnly: false, actionHints: ["Send message"] } };
  await port.approve(action, context());
  await port.approve(action, context());
  await port.approve(action, context({ turnId: "next" }));
  assert.deepEqual(specs.map(spec => spec.alternatives), [undefined, undefined, undefined]);
  assert.match(specs[0]!.details[0]!.value, /one\.test/);
});

test.each([false, true])("ordinary browser actions use the caller's switch (%s)", async browserActions => {
  const read = vi.fn<ReadApprovalCards>(() => ({ ...DEFAULT_APPROVAL_CARDS, browserActions }));
  const { port, specs } = harness(read);
  const ordinary = { ...call("file_upload"), browserOrigin: null };
  assert.deepEqual(await port.approve(ordinary, context()), { approved: true });
  assert.equal(specs.length, browserActions ? 1 : 0);
  assert.deepEqual(read.mock.calls, [[{ principalId: "person" }]]);
  await port.approve({ ...ordinary, browserAction: { readOnly: true, actionHints: [] } }, context());
  assert.equal(specs.length, browserActions ? 1 : 0);
});

const writeHints = { readOnlyHint: false, destructiveHint: true } as const;
const companionCall = (toolName: string, input: Record<string, unknown>): PersonalToolCall =>
  ({ ...call(toolName), serverName: "ainsep", annotations: writeHints, input });

test("a personal browser connection uses the target names from its own results", async () => {
  const { port, specs } = harness();
  const connection = {};
  const tabId = 1;
  const ref = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1";
  const find = { ...companionCall("browser_find", { tabId }), connection };
  const click = { ...companionCall("browser_click", { tabId, ref }), connection };
  port.observeResult?.(find, { structuredContent: { tabId, matches: [{ ref, label: "Delete item" }] } });
  await port.approve({ ...click, connection: {} }, context());
  await port.approve({ ...click, serverName: "ainsep-browser" }, context());
  assert.equal(specs.length, 0);
  await port.approve(click, context());
  assert.deepEqual(specs.map(spec => spec.danger), [true]);
});

test("a mixed browser batch uses the effects of its steps", async () => {
  const { port, specs } = harness();
  const read = { name: "browser_snapshot", arguments: { tabId: 1 } };
  const action = { name: "browser_webmcp", arguments: {
    tabId: 1, action: "call", arguments: { action: "delete_record" },
  } };
  const batch = { ...companionCall("browser_batch", { steps: [read, action] }), annotations: { readOnlyHint: true } };
  await port.approve({ ...batch, input: { steps: [read] } }, context());
  assert.equal(specs.length, 0);
  await port.approve(batch, context());
  assert.deepEqual(specs.map(spec => spec.danger), [true]);
});

test.each([
  ["browser_click", { tabId: 1, ref: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1" }],
  ["browser_type", { tabId: 1, selector: "#message", text: "Delete, pay, send", enter: false }],
  ["browser_press", { tabId: 1, ref: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1", key: "Delete" }],
  ["browser_shortcuts", { action: "run" }],
  ["browser_storage", { tabId: 1, area: "local", action: "get" }],
  ["switch_browser", { browser: "chromium" }],
] as const)("a companion %s call ignores blanket destructive hints", async (name, input) => {
  const { port, specs } = harness();
  assert.deepEqual(await port.approve(companionCall(name, input), context()), { approved: true });
  assert.deepEqual(specs, []);
});

test.each([
  ["browser_click", { tabId: 1, selector: 'button[aria-label="Delete item"]' }, true],
  ["browser_storage", { tabId: 1, area: "local", action: "clear" }, true],
  ["browser_shortcuts", { action: "delete" }, true],
  ["browser_click", { tabId: 1, selector: "#pay-now" }, false],
  ["browser_click", { tabId: 1, selector: 'button[aria-label="Send money"]' }, false],
  ["browser_click", { tabId: 1, selector: "#grant-access" }, false],
  ["browser_chat_reply", { text: "Hello" }, false],
  ["browser_batch", { steps: [
    { name: "browser_click", arguments: { tabId: 1, selector: "#details" } },
    { name: "browser_click", arguments: { tabId: 1, selector: "#pay-now" } },
  ] }, false],
] as const)("a companion %s call asks when its target or operation is protected", async (name, input, danger) => {
  const { port, specs } = harness();
  const action = companionCall(name, input);
  await port.approve(action, context());
  await port.approve({ ...action, serverName: "ainsep-browser" }, context());
  assert.deepEqual(specs.map(spec => [spec.danger, spec.alternatives]), [[danger, undefined], [danger, undefined]]);
});

test("a companion payment selector uses spending even when outbound cards are disabled", async () => {
  const { port, specs } = harness(() => ({ ...DEFAULT_APPROVAL_CARDS, outbound: false }));
  await port.approve(companionCall("browser_click", { tabId: 1, selector: "#send-money" }), context());
  assert.equal(specs.length, 1);
});

test("an unrelated MCP server keeps its own destructive annotations", async () => {
  const { port, specs } = harness();
  await port.approve({ ...companionCall("browser_click", { tabId: 1, selector: "#details" }), serverName: "other" }, context());
  assert.deepEqual(specs.map(spec => spec.danger), [true]);
});

test("a connected server's chat.send_message asks before it reaches anyone", async () => {
  const { port, specs } = harness();
  await port.approve(call("chat.send_message"), context());
  assert.equal(specs.length, 1);
  assert.equal((await port.approveUnattended!(call("chat.send_message"))).approved, false);
});
