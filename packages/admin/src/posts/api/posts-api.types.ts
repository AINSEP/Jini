import type { AdminPost as HeadlessAdminPost } from "@jini-ai/core/contracts/headless/contracts";

/** First Save's complete snapshot; creation owns one atomic row/revision write. */
export type AdminPostCreateInput = Pick<AdminPost, "title"> & Partial<Pick<AdminPost,
  "slug" | "bodyJson" | "status" | "templateChoice" | "overridesThemePage" | "publishAt" | "publishedAt" | "featuredMediaId" | "author" | "showAuthor" | "featured"
>> & { hideCoverImageInBody?: boolean };

/** Shared metadata follows the wire contract; the editor's legacy body and nullable inputs stay explicit. */
export interface AdminPost extends Pick<HeadlessAdminPost,
  "author" | "showAuthor" | "featured" | "id" | "workspaceId" | "kind" | "title" | "slug" | "status" |
  "updatedAt" | "version" | "templateChoice" | "overridesThemePage" | "ext"
> {
  /** Derived from the revision ledger for editor URL stability after unpublishing. */
  everPublished?: boolean;
  bodyJson: Record<string, unknown>;
  /**
   * Which body column this entry actually carries. `"doc"` is a Tiptap document in
   * `bodyJson`; `"html"` is a bespoke, AI-generated Page whose real content is `bodyHtml`.
   *
   * Optional here only as prototype debt. The server already returns a proper discriminated union
   * (the host's headless contracts and post serializer), and REQ-3 wants this type to mirror it
   * so that constructing Tiptap's props from an html-format entry is a COMPILE error rather than a
   * runtime branch. Widening this shared interface into a union touches every existing `AdminPost`
   * consumer, so for now `features/pages` narrows on `bodyFormat` explicitly and the compile-time
   * guarantee is owed, not delivered.
   */
  bodyFormat?: "doc" | "html";
  /** The bespoke HTML body — present only when `bodyFormat === "html"`. */
  bodyHtml?: string | null;
  /** Scheduled publishing (2026-10-05) — ISO UTC go-live time. A published row whose `publishAt`
   *  is still in the future is hidden from the public site until then. Sent only when set. */
  publishAt?: string | null;
  /** Editorial publication date in UTC. Future values schedule publication. */
  publishedAt?: string | null;
  /** Featured image (2026-10-05) — a media asset id; themes and og:image use it. Sent only when set. */
  featuredMediaId?: string | null;
}
