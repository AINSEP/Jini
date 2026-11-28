import assert from "node:assert/strict";
import { resolveDefinitionRaw } from "@jini-ai/core/settings";
import { test } from "vitest";
import { parseVisitorToolsConfigure } from "../visitor-tools-configure.js";
import type { VisitorToolsHostContract } from "../visitor-tools-contract.js";

test("BUG J-B41: configure accepts a dotted visitor tool ID", () => {
  const defaultLimits = { perIpPerHour: 5, perSitePerDay: 50 };
  const visitorTools: VisitorToolsHostContract = {
    setting: { namespace: "test.visitor", key: "policy" }, permission: "test.visitor.manage",
    callsPerTurn: 3, defaultLimits, resolveDefinitionRaw, ValidationError: Error,
    object: ({ value, keys }) => {
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("not an object");
      if (keys && Object.keys(value).some(key => !keys.includes(key))) throw new Error("unknown field");
      return value as Record<string, unknown>;
    },
    parsePolicy: () => { throw new Error("unexpected policy read"); },
    resolveChoice: () => ({ mode: "off", limits: defaultLimits }),
  };

  assert.deepEqual(parseVisitorToolsConfigure({
    value: { toolId: "plugin.lookup", expectedRevisionSeq: 2, mode: "off" }, visitorTools,
  }), { toolId: "plugin.lookup", expectedRevisionSeq: 2, mode: "off" });
});
