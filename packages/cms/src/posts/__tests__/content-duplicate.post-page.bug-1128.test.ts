import { expectTypeOf, test } from "vitest";
import type { PostToolDeps } from "../post-tool-deps.js";
import { createPostFeaturedImageRefusals } from "../post-tool-policy.js";

test("BUG J-B38: featured-image refusals accept the published host port's explicit undefined MIME", () => {
  const refusals = createPostFeaturedImageRefusals({ mediaAssetReadToolId: "read_media" });

  // The runtime already handles undefined. This is a typecheck assertion under exactOptionalPropertyTypes.
  expectTypeOf(refusals["not-image"]).toMatchTypeOf<PostToolDeps["featuredImageRefusals"]["not-image"]>();
});
