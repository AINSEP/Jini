import { describe, expect, it } from "vitest";
import { EntityNotLiveError } from "../../../../core/entity-liveness.js";
import { RedirectConflictError, RedirectLoopError, RedirectTargetNotAllowedError, RedirectValidationError } from "../../../../redirects/index.js";
import { matchRedirectError, REDIRECT_WRITE_ERROR_MAPPINGS, rejectRedirectError, type RedirectErrorMapping } from "../shared.js";
import { refusalOf } from "./helpers.js";

describe("redirect write-error mapping", () => {
  it("maps each chokepoint error to its status/code with a fixed recovery message", () => {
    const cases: Array<[unknown, number, string, string]> = [
      [new EntityNotLiveError({ entityType: "redirect", entityId: "r", state: "trashed" }), 409, "ENTITY_IN_TRASH", "Restore this redirect from Trash before editing it. (error ERR-0000-0000-0000-0000)"],
      [new RedirectValidationError("bad"), 400, "REDIRECT_VALIDATION_ERROR", "Check the redirect source, destination and status code. (error ERR-0000-0000-0000-0000)"],
      [new RedirectTargetNotAllowedError("bad"), 400, "REDIRECT_TARGET_NOT_ALLOWED", "Choose an allowed destination for this redirect. (error ERR-0000-0000-0000-0000)"],
      [new RedirectConflictError("bad"), 409, "REDIRECT_CONFLICT", "A redirect with this source already exists. Edit that rule or choose a different source. (error ERR-0000-0000-0000-0000)"],
      [new RedirectLoopError("bad"), 409, "REDIRECT_LOOP_DETECTED", "Choose a destination that does not redirect back to the source. (error ERR-0000-0000-0000-0000)"],
    ];
    for (const [err, status, code, message] of cases) {
      expect(matchRedirectError({ err, mappings: REDIRECT_WRITE_ERROR_MAPPINGS })).toEqual({ status, error: message, code });
    }
  });

  it("classifies a non-Error value without returning it, and nothing for an unmapped error", () => {
    const custom: RedirectErrorMapping[] = [{ matches: ({ err }) => err === "teapot", status: 418, code: "TEAPOT" }];
    expect(matchRedirectError({ err: "teapot", mappings: custom })).toEqual({ status: 418, error: "Check the redirect rule before trying again. (error ERR-0000-0000-0000-0000)", code: "TEAPOT" });
    expect(matchRedirectError({ err: new Error("x"), mappings: REDIRECT_WRITE_ERROR_MAPPINGS })).toBeUndefined();
  });

  it("rejectRedirectError refuses a mapped error and rethrows anything else unchanged", async () => {
    expect(await refusalOf(() => rejectRedirectError({ err: new RedirectConflictError("dup"), mappings: REDIRECT_WRITE_ERROR_MAPPINGS }))).toEqual({ status: 409, body: { error: "A redirect with this source already exists. Edit that rule or choose a different source. (error ERR-0000-0000-0000-0000)", code: "REDIRECT_CONFLICT" } });
    const unexpected = new Error("crash");
    expect(() => rejectRedirectError({ err: unexpected, mappings: REDIRECT_WRITE_ERROR_MAPPINGS })).toThrow(unexpected);
  });
});
