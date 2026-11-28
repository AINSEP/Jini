import assert from "node:assert/strict";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { it } from "vitest";
import { escapeHtml } from "@jini-ai/core/text";
import { exportUrlLocations } from "../../../static-export/html-url-locations.js";
import { extractHtmlReferences, outputFileForUrl } from "../../../static-export/transforms.js";
import { staticDownloadLayout, type StaticDownloadHost } from "../static-download-layout.js";

it("BUG J-B47: drops a missing srcset candidate together with its descriptor", () => {
  const host: StaticDownloadHost = {
    sourceEdits: {
      elements: ({ html }) => parseFragment(html, { sourceCodeLocationInfo: true }).childNodes
        .filter((node): node is DefaultTreeAdapterMap["element"] => "tagName" in node),
      attribute: ({ node, name }) => (node as DefaultTreeAdapterMap["element"]).attrs.find(attr => attr.name === name)?.value,
      editedHtml: ({ html, edits }) => { assert.deepEqual(edits, []); return html; },
      escapeHtml,
    },
    validateSharePath: () => {}, sharePathAlias: ({ path }) => path, checkShareLimits: () => {},
    allocateThemes: () => [{ themeId: "basic", name: "basic" }],
    extractPlainText: ({ html }) => html, renderLanding: () => Buffer.from("Landing"),
    exportUrlLocations, extractHtmlReferences, outputFileForUrl,
  };
  const files = staticDownloadLayout({ host, copy: { themeId: "basic", files: [
    { path: "index.html", content: Buffer.from('<img srcset="/m/gone/public.png 1x, /m/keep/public.png 2x">') },
    { path: "m/keep/public.png", content: Buffer.from([1]) },
  ] } });

  const html = files.find(file => file.path === "sites/basic/index.html")?.content.toString();
  assert.ok(html);
  const srcset = /srcset="([^"]*)"/.exec(html)?.[1];
  assert.deepEqual(srcset?.split(",").map(candidate => candidate.trim()).filter(Boolean), ["../../media/keep.png 2x"]);
});
