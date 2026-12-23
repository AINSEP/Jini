import { describe, expect, it } from "vitest";
import { accessTokenRowElementId, accessTokenRowsForProvider, buildAccessTokenRows } from "../access-token-rows.js";

describe("a publish token that works for two hosts", () => {
  const rows = buildAccessTokenRows({
    kind: "publish",
    raws: [{ id: "t1", providerId: "workers", publishHosts: ["workers", "pages"], defaultFor: ["pages"], label: "Deploy", isDefault: false, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    providerLabel: ({ ref }) => ref.providerId,
    sentinelLabels: { publish: "default", "source-control": "default" },
  });

  it("is listed under both, with that host's default flag and its own element id", () => {
    const [home] = accessTokenRowsForProvider({ rows, ref: { kind: "publish", providerId: "workers" } });
    const [second] = accessTokenRowsForProvider({ rows, ref: { kind: "publish", providerId: "pages" } });
    expect([home?.providerId, home?.isDefault]).toEqual(["workers", false]);
    expect([second?.providerId, second?.isDefault]).toEqual(["pages", true]);
    expect(accessTokenRowElementId({ row: home! })).not.toBe(accessTokenRowElementId({ row: second! }));
  });
});
