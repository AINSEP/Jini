import { expect, test } from "vitest";
import type { PostToolDeps } from "../post-tool-deps.js";
import { createPostFeaturedImageRefusals } from "../post-tool-policy.js";

// Typecheck-only claim: under exactOptionalPropertyTypes (tsconfig.base.json) the published port
// passes `{ contentType?: string | undefined }`, so the factory's narrower `{ contentType?: string }`
// parameter makes this assignment fail `tsrs -p tsconfig.json` (TS2322). The runtime already copes.
test("BUG J-B38: featured-image refusals accept the published host port's explicit undefined MIME", () => {
  const refusals: PostToolDeps["featuredImageRefusals"] = createPostFeaturedImageRefusals({ mediaAssetReadToolId: "read_media" });

  expect(refusals["not-image"]({ ref: "asset" }, { contentType: undefined })).toContain("is not an image");
});
