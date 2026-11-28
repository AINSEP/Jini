import { expect, it, vi } from "vitest";
import { renderDocNodeWith } from "../doc-nodes.js";
import type { DocNodeHost } from "../doc-render-contract.js";

it("BUG J-B37: an unregistered node named toString still renders its children", () => {
  const host: DocNodeHost = {
    media: { renderImageTag: vi.fn(), renderVideoTag: vi.fn(), mediaPublicPath: vi.fn(),
      mediaUrlKey: vi.fn(), isPlausibleMediaRefId: vi.fn(), plausibleMediaRefId: vi.fn() },
    attributes: { resolveEmbedHtmlAttributes: vi.fn(), formatHtmlAttributes: vi.fn(), omitKey: vi.fn() },
    safeUrl: { safeImageSrc: vi.fn(), extractYoutubeVideoId: vi.fn() },
    classes: { mediaPlaceholder: { box: "media", label: "label" }, contentPlaceholder: { box: "deep", label: "label" },
      youtubeEmbed: "youtube", postMention: "mention", widgetEmbed: "widget" },
  };

  const html = renderDocNodeWith({
    node: { type: "toString", content: [{ type: "paragraph", content: [{ type: "text", text: "Kept" }] }] },
    renderWidget: vi.fn(), host,
  });

  expect(html).toBe("<p>Kept</p>");
});
