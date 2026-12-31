import { expect, test } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { messages, testPermissionGate } from "./fixtures.js";
import { buildFederatedMcpRegistrations, type FederationDeps } from "../registrations.js";
import { InMemoryMcpSession } from "../testing/adapter.memory.js";
import type { RemoteToolResult } from "../ports.js";
import { BrowserCompanionReferences, classifyBrowserCompanionCall } from "../approvals/index.js";

const tabId = 1;
const ref = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1";
const target = { tabId, ref };
const reply = (structuredContent: object): RemoteToolResult => ({ structuredContent });
const snapshot = (label: string) => ({ tabId, frames: [{ frameId: 0, elements: [{ ref, label }] }] });
const step = (name: string, args: object) => ({ name, arguments: args });

function browser(replies: RemoteToolResult[], extra: Partial<FederationDeps> = {}) {
  const names = [
    "browser_snapshot", "browser_find", "browser_element", "browser_read_page", "browser_wait",
    "browser_batch", "browser_click", "browser_type", "browser_press", "browser_navigate", "browser_handoff", "switch_browser",
  ];
  const tools = names.map(name => ({
    name, inputSchema: { type: "object" }, annotations: { readOnlyHint: false },
  }));
  const session = new InMemoryMcpSession({ tools }, { onCall: () => replies.shift() ?? {} });
  const cards: [string, boolean][] = [];
  const config = {
    connectionId: "ainsep", label: "Browser", allowedToolNames: names, writeAllowedToolNames: names,
    connectTimeoutMs: 1000, callTimeoutMs: 1000, maxResultBytes: 4096,
  };
  const { registrations } = buildFederatedMcpRegistrations({ tools, session, config, nativeToolIds: new Set(), deps: {
    messages, errorCode: "EXTERNAL_MCP", scope: "workspace",
    permissionGate: testPermissionGate({ authorize: async () => ({ allowed: true, reason: "matched" }), scope: "workspace" }),
    confirmCall: async ({ request }) => {
      cards.push([request.remoteName, request.destructive]);
      return { confirmed: true };
    },
    ...extra,
  } });
  const ctx: Omit<ToolExecutionContext, "input"> = {
    executionId: "exec", principal: { id: "person" }, run: { id: "run" }, signal: new AbortController().signal,
  };
  return { cards, call: (name: string, input: object) => {
    const registration = registrations.find(entry => entry.descriptor.id === `mcp__${config.connectionId}__${name}`)!;
    return registration.handler({ ...ctx, input });
  } };
}

test.each([
  ["snapshot", reply(snapshot("Delete item")), true],
  ["find", reply({ tabId, matches: [{ ref, label: "Pay now" }] }), false],
  ["element", reply({ tabId, element: { label: "Send message" } }), false],
  ["read_page", reply({ tabId, tree: [{ children: [{ ref, name: "Grant access" }] }] }), false],
  ["wait", { content: [{ type: "text", text: JSON.stringify({ tabId, ref, label: "Delete item" }) }] }, true],
])("uses the current target name from a %s reply", async (source, result, destructive) => {
  const { call, cards } = browser([result]);
  await call(`browser_${source}`, target);
  expect(cards).toEqual([]);
  await call("browser_click", target);
  expect(cards).toEqual([["browser_click", destructive]]);
});

test("uses each batch receipt and resolves a target on a later batch step", async () => {
  const second = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb:1";
  const { call, cards } = browser([reply({ complete: false, entries: [
    { name: "browser_snapshot", result: snapshot("Open details") },
    { name: "browser_find", result: { tabId, matches: [{ ref: second, label: "Pay now" }] } },
  ] })]);
  await call("browser_batch", { steps: [step("browser_snapshot", { tabId }), step("browser_find", { tabId })] });
  await call("browser_batch", { steps: [step("browser_click", target), step("browser_click", { tabId, ref: second })] });
  expect(cards).toEqual([["browser_batch", false]]);
});

test.each([
  ["browser_type", { text: "Hello", enter: false }, { text: "Hello", enter: true }],
  ["browser_press", { key: "Delete" }, { key: "Enter" }],
])("uses the target of an Enter submission through %s", async (name, ordinary, submit) => {
  const { call, cards } = browser([reply(snapshot("Send message"))]);
  await call("browser_snapshot", { tabId });
  await call(name, { ...target, ...ordinary });
  expect(cards).toEqual([]);
  await call(name, { ...target, ...submit });
  expect(cards).toEqual([[name, false]]);
});

test("uses names in action change receipts", async () => {
  const { call, cards } = browser([reply({ tabId, changes: { controls: [{ ref, label: "Send message" }] } })]);
  await call("browser_click", { tabId, selector: "#details" });
  await call("browser_click", target);
  expect(cards).toEqual([["browser_click", false]]);
});

test("keeps names within the connection and tab that reported them", async () => {
  const first = browser([reply(snapshot("Delete item"))]);
  const second = browser([]);
  await first.call("browser_snapshot", { tabId });
  await second.call("browser_click", target);
  await first.call("browser_click", { ...target, tabId: 2 });
  await first.call("browser_click", { ...target, ref: "unseen" });
  expect(first.cards).toEqual([]);
  expect(second.cards).toEqual([]);
  await first.call("browser_click", target);
  expect(first.cards).toEqual([["browser_click", true]]);
});

test("continues a snapshot across pages and replaces its refs on a fresh snapshot", async () => {
  const empty = reply({ tabId, frames: [] });
  const { call, cards } = browser([reply(snapshot("Delete item")), empty, {}, empty]);
  await call("browser_snapshot", { tabId });
  await call("browser_snapshot", { tabId, cursor: "next" });
  await call("browser_click", target);
  expect(cards).toEqual([["browser_click", true]]);
  await call("browser_snapshot", { tabId });
  await call("browser_click", target);
  expect(cards).toEqual([["browser_click", true]]);
});

test("keeps stable refs across snapshots and clears them after navigation", async () => {
  const { call, cards } = browser([
    reply({ tabId, matches: [{ ref, label: "Delete item" }] }),
    reply({ tabId, frames: [] }), {}, reply({ tabId, dispatched: true }),
  ]);
  await call("browser_find", { tabId });
  await call("browser_snapshot", { tabId });
  await call("browser_click", target);
  expect(cards).toEqual([["browser_click", true]]);
  await call("browser_navigate", { tabId, url: "https://example.test" });
  await call("browser_click", target);
  expect(cards).toEqual([["browser_click", true]]);
});

test("keeps target names while an active tab reports handoff status", async () => {
  const { call, cards } = browser([reply(snapshot("Delete item")), reply({ tabId, status: "ready" })]);
  await call("browser_snapshot", { tabId });
  await call("browser_handoff", { tabId, action: "status" });
  await call("browser_click", target);
  expect(cards).toEqual([["browser_click", true]]);
});

test("applies navigation and observation receipts in batch order", async () => {
  const { call, cards } = browser([reply({ entries: [
    { name: "browser_find", result: { tabId, matches: [{ ref, label: "Delete item" }] } },
    { name: "browser_navigate", result: { tabId, dispatched: true } },
    { name: "browser_snapshot", result: snapshot("Pay now") },
  ] })]);
  await call("browser_batch", { steps: [
    step("browser_find", { tabId }),
    step("browser_navigate", { tabId, url: "https://example.test" }),
    step("browser_snapshot", { tabId }),
  ] });
  await call("browser_click", target);
  expect(cards).toEqual([["browser_click", false]]);
});

test("the shared classifier accepts bounded target names from a bridge", () => {
  const references = new BrowserCompanionReferences();
  const classify = (args: typeof target) => classifyBrowserCompanionCall({ toolName: "browser_click", args, references });
  const elements = Array.from({ length: 4097 }, (_, index) => ({ ref: `element:${index}`, label: "Send message" }));
  references.observe("browser_snapshot", { tabId }, reply({ tabId, frames: [{ elements }] }));
  expect(classify({ tabId, ref: "element:0" }).reason).toBeNull();
  expect(classify({ tabId, ref: "element:4096" }).reason).toBe("outbound");
  for (let id = 2; id <= 33; id++) {
    references.observe("browser_wait", { tabId: id }, reply({ tabId: id, ref, label: "Delete item" }));
  }
  expect(classify({ tabId, ref: "element:4096" }).reason).toBeNull();
  expect(classify({ tabId: 33, ref }).reason).toBe("deletion");
});

test("gives the host policy the control names behind the referenced elements", async () => {
  const asked: (readonly string[] | undefined)[] = [];
  const second = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb:1";
  const { call, cards } = browser([reply({ tabId, frames: [{ frameId: 0, elements: [{ ref, label: "Publish" }, { ref: second, label: "Preview" }] }] })],
    { hostConfirmation: ({ controlNames }) => { asked.push(controlNames); return controlNames?.includes("Publish") ? "confirm" : "none"; } });
  await call("browser_snapshot", { tabId });
  await call("browser_click", target);
  await call("browser_batch", { steps: [step("browser_click", { tabId, ref: second }), step("browser_click", target)] });
  await call("browser_click", { tabId, ref: "unknown:1" });
  expect(asked).toEqual([undefined, ["Publish"], ["Preview", "Publish"], undefined]);
  expect(cards.map(([name]) => name)).toEqual(["browser_click", "browser_batch"]);
});

test.each([
  ["Delete item", "deletion"], ["Pay now", "spending"], ["Send message", "outbound"], ["Open details", null],
])("classifies a resolved click on %s", (label, reason) => {
  const references = { nameFor: () => label };
  expect(classifyBrowserCompanionCall({ toolName: "browser_click", args: target, references }).reason).toBe(reason);
  expect(classifyBrowserCompanionCall({ toolName: "browser_type", args: target, references }).reason).toBeNull();
});
