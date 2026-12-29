import { messages, testPermissionGate } from "./fixtures.js";
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import type { KnownFreeCall, ToolExecutionContext } from "@jini-ai/core";
import { InMemoryMcpSession } from "../testing/adapter.memory.js";
import { federateSession, type FederationDeps } from "../registrations.js";

interface Options {
  deps?: Partial<FederationDeps>;
  annotations?: Record<string, boolean>;
  spends?: readonly string[];
  connectionId?: string;
}

async function run(name: string, input: Record<string, unknown>, { deps, annotations, spends, connectionId = "service" }: Options = {}) {
  const session = new InMemoryMcpSession({ tools: [{ name, inputSchema: { type: "object" }, ...(annotations ? { annotations } : {}) }] });
  const cards: string[] = [];
  const { registrations } = await federateSession({ session, nativeToolIds: new Set(), config: {
    connectionId, label: "Service", allowedToolNames: [name], writeAllowedToolNames: [name], ...(spends ? { spends } : {}),
    maxResultBytes: 4096, connectTimeoutMs: 100, callTimeoutMs: 100,
  }, deps: { messages, errorCode: "EXTERNAL_MCP", scope: "workspace",
    permissionGate: testPermissionGate({ authorize: async () => ({ allowed: true, reason: "matched" }), scope: "workspace" }),
    confirmCall: async ({ request }) => { cards.push(request.remoteName); return { confirmed: false, result: { cancelled: true } }; },
    ...deps } });
  const context: ToolExecutionContext = { executionId: "e", run: { id: "run" }, principal: { id: "owner" }, input, signal: new AbortController().signal };
  await registrations[0]!.handler(context);
  return { cards, sent: session.calls, registration: registrations[0]! };
}

/** The host's knowledge of one vendor: a quote flag, and a cancellation that costs and removes nothing. */
const hostKnows: KnownFreeCall = ({ toolName, args }) =>
  (toolName === "generate_image" && args["quoteOnly"] === true) || toolName === "cancel_trial_auto_renewal";

for (const [name, input] of [["generate_image", { quoteOnly: true }], ["cancel_trial_auto_renewal", {}]] as const) {
  test(`${name}: a known free call runs with no card, and keeps it without the option`, async () => {
    const without = await run(name, input);
    assert.deepEqual(without.cards, [name]);
    assert.equal(without.sent.length, 0);
    const known = await run(name, input, { deps: { isKnownFreeCall: hostKnows } });
    assert.deepEqual(known.cards, []);
    assert.equal(known.sent.length, 1);
  });
}

test("a paid call of the same tool still asks when the option is set", async () => {
  const result = await run("generate_image", { prompt: "fox" }, { deps: { isKnownFreeCall: hostKnows } });
  assert.deepEqual(result.cards, ["generate_image"]);
  assert.equal(result.sent.length, 0);
});

test("a tool listed as paying asks, except for the one call the host knows is free", async () => {
  const options = { spends: ["generate_image"], deps: { isKnownFreeCall: hostKnows } };
  assert.deepEqual((await run("generate_image", {}, options)).cards, ["generate_image"]);
  assert.deepEqual((await run("generate_image", { quoteOnly: true }, options)).cards, []);
});

for (const [label, predicate] of [
  ["throws", () => { throw new Error("boom"); }],
  ["returns a truthy value", () => "yes"],
  ["is async", async () => true],
  ["returns nothing", () => undefined],
] as const) test(`the card stays when the predicate ${label}`, async () => {
  const result = await run("generate_image", {}, { deps: { isKnownFreeCall: predicate as unknown as KnownFreeCall } });
  assert.deepEqual(result.cards, ["generate_image"]);
  assert.equal(result.sent.length, 0);
});

test("neither the server's hints nor input fields switch a card off", async () => {
  const result = await run("delete_project", { isKnownFreeCall: true, knownFree: true, free: true },
    { annotations: { readOnlyHint: true, destructiveHint: false, isKnownFreeCall: true } });
  assert.deepEqual(result.cards, ["delete_project"]);
  assert.equal(result.registration.isKnownFreeCall, undefined);
});

test("the predicate is told the connection and tool, and cannot change what is sent", async () => {
  const isKnownFreeCall = vi.fn<KnownFreeCall>(call => { (call.args as Record<string, unknown>)["prompt"] = "changed"; return true; });
  const result = await run("generate_image", { prompt: "fox" }, { deps: { isKnownFreeCall } });
  assert.equal(isKnownFreeCall.mock.calls[0]![0].connectionId, "service");
  assert.equal(isKnownFreeCall.mock.calls[0]![0].toolName, "generate_image");
  assert.deepEqual(result.sent[0]!.arguments, { prompt: "fox" });
});

test("a free answer does not remove the host's own card or the changed-hints card", async () => {
  const isKnownFreeCall = () => true;
  assert.deepEqual((await run("generate_image", {}, { deps: { isKnownFreeCall, hostConfirmation: () => "confirm" } })).cards, ["generate_image"]);
  assert.deepEqual((await run("generate_image", {}, { annotations: { destructiveHint: true },
    deps: { isKnownFreeCall, readEnablementHints: async () => ({ declaredAnnotations: { readOnlyHint: true } }) } })).cards, ["generate_image"]);
});

test("a browser call is never asked about", async () => {
  const isKnownFreeCall = vi.fn<KnownFreeCall>(() => true);
  const result = await run("browser_click", { ref: "ref_1" }, { connectionId: "ainsep-browser",
    deps: { isKnownFreeCall, readApprovalCards: async () => ({ deletion: true, spending: true, outbound: true, access: true, toolChanges: true, browserActions: true }) } });
  assert.deepEqual(result.cards, ["browser_click"]);
  assert.equal(isKnownFreeCall.mock.calls.length, 0);
  assert.equal(result.registration.isKnownFreeCall?.({ input: {} }), false);
});
