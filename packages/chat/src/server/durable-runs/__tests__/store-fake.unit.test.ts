import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { unusedStoreMethods } from "./store-fake.js";

describe("recovery store fake rejects operations outside its contract", () => {
  const cases = [
    { name: "find", invoke: () => unusedStoreMethods.find({ runId: "run-old", principalId: "owner" }, {}) },
    { name: "accept", invoke: () => unusedStoreMethods.accept({
      runId: "run-new", conversationId: "conversation", messageId: "answer", principalId: "owner",
      workspaceId: "workspace", request: { agentId: "claude", contextRef: "{}" }, now: 1_790_000_000_000,
    }, {}) },
    { name: "cancel", invoke: () => unusedStoreMethods.cancel({ runId: "run-old", reason: "user" }, {}) },
    { name: "cancelPending", invoke: () => unusedStoreMethods.cancelPending({
      runId: "run-old", conversationId: "conversation", messageId: "answer", principalId: "owner",
      workspaceId: "workspace", now: 1_790_000_000_000,
    }, {}) },
    { name: "captureSession", invoke: () => unusedStoreMethods.captureSession({ runId: "run-old", sessionId: "session" }, {}) },
    { name: "clearSession", invoke: () => unusedStoreMethods.clearSession({ runId: "run-old", sessionId: "session" }, {}) },
    { name: "guardTool", invoke: () => unusedStoreMethods.guardTool({ runId: "run-old", toolId: "Read", input: { path: "README.md" } }, {}) },
    { name: "completeTool", invoke: () => unusedStoreMethods.completeTool({ runId: "run-old", toolUseId: "tool-1", content: "saved" }, {}) },
  ];

  it.each(cases)("fails synchronously and names the forbidden $name operation on repeated calls", ({ name, invoke }) => {
    // These are tripwires, not successful stand-ins for persistence: accepting a call
    // would let recovery tests hide an unexpected new dependency on the store.
    assert.throws(invoke, {
      name: "Error",
      message: `unexpected store.${name} call in a recovery test: recovery only loads, advances and clocks runs`,
    });
    assert.throws(invoke, {
      name: "Error",
      message: `unexpected store.${name} call in a recovery test: recovery only loads, advances and clocks runs`,
    });
  });
});
