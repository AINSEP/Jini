import { describe, expect, it, vi } from "vitest";
import { publishTargetsFor } from "../admin-publish-read.js";

describe("admin publish bindings", () => {
  it("keeps registry refusal logging and public target projection in the read owner", async () => {
    const refusal = vi.fn();
    const targets = publishTargetsFor({ deps: { workspaceId: "ws", loadDeployTargets: async () => ({ refusals: ["module unavailable"], list: () => [], get: () => undefined }), refusal } as unknown as Parameters<typeof publishTargetsFor>[0]["deps"] });
    expect(await targets()).toEqual([]);
    expect(refusal).toHaveBeenCalledWith("module unavailable");
  });
});
