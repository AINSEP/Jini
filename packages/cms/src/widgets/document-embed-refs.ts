import { isNonArrayRecord } from "@jini-ai/core/records";
import type { JsonObject, UUID } from "@jini-ai/core/primitives";
import { visitDocNodes } from "./document-walk.js";

export interface InlineEmbedRef {
  placementId: UUID;
  widgetEntryId: UUID;
  content?: JsonObject;
}

/** The inline ref a `widgetEmbed` node carries, or `undefined` for any other node or malformed attrs. */
function inlineEmbedRef(node: Record<string, unknown>): InlineEmbedRef | undefined {
  const attrs = { value: node.type === "widgetEmbed" ? node.attrs : undefined };
  if (!isNonArrayRecord(attrs) || typeof attrs.value.widgetEntryId !== "string" || typeof attrs.value.placementId !== "string") return undefined;
  return { placementId: attrs.value.placementId, widgetEntryId: attrs.value.widgetEntryId, ...(isNonArrayRecord({ value: attrs.value.content }) ? { content: attrs.value.content as JsonObject } : {}) };
}

/** Walks a TipTap-shaped bodyJson tree collecting every `widgetEmbed` node (REQ-21) — same shape `core/entry-refs/extractor.ts` walks, kept separate since this module has no dependency on `core/entry-refs`. */
export function collectWidgetEmbeds({ root, out }: { root: unknown; out: InlineEmbedRef[] }, _optional: Record<string, never> = {}): void {
  // An explicit stack, not recursion: a stored document's nesting depth is attacker/import-controlled
  // and a 5000-deep list overflowed the call stack here (GET /:slug -> 500) before `render.ts`'s own
  // MAX_RENDER_DEPTH placeholder could ever apply. Children are pushed in reverse so the walk stays
  // pre-order, the same visit order the recursive version had.
  visitDocNodes({ root, visit: (node) => {
    const candidate = { value: node };
    if (!isNonArrayRecord(candidate)) return;
    const embed = inlineEmbedRef(candidate.value);
    if (embed) out.push(embed);
  } });
}

/** Scans a TipTap-shaped `bodyJson` tree for every ref-based `image`/`media` node's `assetId`
 *  (`{assetId, transformName}` shape) — both the legacy image-only ref shape and the
 *  generic `media` node (2026-09-11, `render.ts`'s `renderDocMedia`'s own doc) share this collection,
 *  since both key their sizing/content-type override off the SAME `mediaAssetMetadata` map by
 *  `assetId` alone. Widened 2026-09-11 (owner-reported, verifying the admin Preview-tab fix: a
 *  `media` node embedded in a post's body rendered as a placeholder through this exact
 *  "post-content" IR path, even with the asset/transform fine, because this collector only ever
 *  recognized `"image"`) to match `routes/site/pages.ts`'s own `collectMediaRefAssetIds`, which was
 *  widened the same day — renamed from `isRefBasedImageNode`/`collectImageAssetIds` accordingly.
 *  Both collectors share the document walk; their attrs checks remain separate because this one
 *  also accepts arrays carrying an assetId property. A legacy `image` node (only `attrs.src`, no `assetId`) is never
 *  added — nothing here needs a sizing/version override for that shape. */
/** A TipTap `image` or `media` node carrying the `{assetId, transformName}` ref shape (vs. a legacy
 *  `image` node's `attrs.src`-only shape, which `media` has no equivalent of at all — see this file's
 *  header on `Media`/`renderDocMedia` for why). */
function isRefBasedMediaNode(obj: Record<string, unknown>): obj is Record<string, unknown> & { attrs: Record<string, unknown> } {
  return (obj.type === "image" || obj.type === "media") && typeof obj.attrs === "object" && obj.attrs !== null;
}

export function collectMediaRefAssetIds({ root, out }: { root: unknown; out: Set<string> }, _optional: Record<string, never> = {}): void {
  // Iterative for the same reason as {@link collectWidgetEmbeds} (a 5000-deep post overflowed here).
  visitDocNodes({ root, visit: (node) => {
    const candidate = { value: node };
    if (isNonArrayRecord(candidate) && isRefBasedMediaNode(candidate.value) && typeof candidate.value.attrs.assetId === "string") out.add(candidate.value.attrs.assetId);
  } });
}
