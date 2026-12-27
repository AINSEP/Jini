import { createToolSearchIndex } from "@jini-ai/core/tool-search-ranker";
import { expect, test } from "vitest";

import { toolMetadata } from "../tool-metadata.js";

const { keywords, queries } = toolMetadata.publish_content_status.search;
const rows = [
  { id: "deployment_diagnose_static_export", purpose: "Diagnose why a site export failed", keywords: "site publish updating" },
  { id: "domain_check_dns", purpose: "Check the site domain", keywords: "site publish updating DNS" },
  { id: "publish_content_status", keywords: [keywords, ...queries].join(" "), searchPhrases: queries },
];
const index = createToolSearchIndex({ rows });

test.each(["why isnt my site updating when i publish", "Why isn't my site updating when I publish?"])(
  "publishing status comes first for %s",
  (query) => { expect(rows[index.search({ query })[0]!.index]!.id).toBe("publish_content_status"); },
);
