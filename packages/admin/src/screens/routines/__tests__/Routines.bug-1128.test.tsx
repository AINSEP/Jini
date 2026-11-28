import { expect, it } from "vitest";
import { createRoutinesApi, RoutinesApiError } from "../routines-api.js";

it("BUG J-B19: rejects a 503 with an unrecognized refusal reason", async () => {
  const api = createRoutinesApi({
    basePath: "/routines",
    requestAdminJson: async (request, options) => {
      expect([request, options]).toEqual([{ path: "", method: "GET" }, { basePath: "/routines" }]);
      throw Object.assign(new Error("Service unavailable"), {
        status: 503, body: { details: { reason: "toString" }, errorId: "err-a" },
      });
    },
  });
  const result = api.list();
  await expect(result).rejects.toBeInstanceOf(RoutinesApiError);
  await expect(result).rejects.toMatchObject({ message: "Service unavailable", status: 503, reason: "toString", errorId: "err-a", stale: false });
});
