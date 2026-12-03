import { expect, it, vi } from "vitest";
import { knownMappedErrorResponse, mappedErrorResponse } from "../route-helpers.js";

it("first typed refusal wins without rendering unknown exceptions", () => {
  class Parent extends Error {} class Child extends Parent {}
  const table = [[Parent, 409, "FIRST"], [Child, 400, "SECOND"]] as const;
  expect(knownMappedErrorResponse({ err: new Child("safe"), table })).toEqual({ status: 409, body: { error: "Could not complete the publishing request. Check the publishing status before trying again. (error ERR-0000-0000-0000-0000)", code: "FIRST" } });
  expect(knownMappedErrorResponse({ err: new Error("private driver detail"), table })).toBeUndefined();
});

it("answers a typed publish failure locally without exposing it to the incident reporter", () => {
  class PeerGone extends Error {}
  const incident = vi.fn(() => ({ status: 500, body: { error: "Incident recorded" } }));
  expect(mappedErrorResponse({ err: new PeerGone("Remote was removed"), table: [[PeerGone, 404, "PEER_NOT_FOUND"]],
    incident, operation: "publish" })).toStrictEqual({ status: 404, body: { error: "The destination is no longer connected. Choose a connected site. (error ERR-0000-0000-0000-0000)", code: "PEER_NOT_FOUND" } });
  expect(incident).not.toHaveBeenCalled();
});
