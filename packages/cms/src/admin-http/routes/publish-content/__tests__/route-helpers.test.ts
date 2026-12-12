import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { expect, it, vi } from "vitest";
import { knownMappedErrorResponse, mappedErrorResponse } from "../route-helpers.js";

it("first typed refusal wins without rendering unknown exceptions", () => {
  class Parent extends Error {} class Child extends Parent {}
  const table = [[Parent, 409, "FIRST"], [Child, 400, "SECOND"]] as const;
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
  // A typed 4xx keeps the error's own message, carries no incident id and records nothing.
  const refusal = knownMappedErrorResponse({ err: new Child("safe"), table }, { reporter });
  expect(refusal).toEqual({ status: 409, body: { error: "safe", code: "FIRST" } });
  expect(JSON.stringify(refusal)).not.toContain("ERR-");
  expect(reports).toHaveLength(0);
  expect(knownMappedErrorResponse({ err: new Error("private driver detail"), table })).toBeUndefined();
});

it("answers a typed publish failure locally without exposing it to the incident reporter", () => {
  class PeerGone extends Error {}
  const incident = vi.fn(() => ({ status: 500, body: { error: "Incident recorded" } }));
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
  expect(mappedErrorResponse({ err: new PeerGone("Remote was removed"), table: [[PeerGone, 404, "PEER_NOT_FOUND"]],
    incident, operation: "publish" }, { reporter })).toStrictEqual({ status: 404, body: { error: "Remote was removed", code: "PEER_NOT_FOUND" } });
  expect(reports).toHaveLength(0);
  expect(incident).not.toHaveBeenCalled();
});
