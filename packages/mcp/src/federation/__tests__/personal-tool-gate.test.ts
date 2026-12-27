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
