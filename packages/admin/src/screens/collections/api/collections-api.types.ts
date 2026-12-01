/**
 * Collections (ADR-022/ADR-043) — mirrors `Jini packages/cms/src/content-types/types.ts` +
 * `Jini packages/cms/src/entries/types.ts`. The 18 routes these types back were wired in the
 * "Session 5" backend-gap-closure pass (`progress-ledger.md`); see this file's own
 * per-method comments for exact response envelope shapes.
 */
import type { ContentTypeFieldDef, ContentTypeStatus } from "@jini-ai/core/contracts/content-types";
export type { ContentTypeFieldKind, ContentTypeFieldDef, ContentTypeStatus } from "@jini-ai/core/contracts/content-types";

/** Runtime choices retain their order and the host's parity test; types come from universal core. */
export const CONTENT_TYPE_FIELD_KINDS = ["text", "integer", "real", "boolean", "datetime", "relation", "json"] as const;
/** A content type's lifecycle transition (`POST /content-types/:key/lifecycle`). */
export type ContentTypeLifecycleOp = "deprecate" | "reactivate" | "tombstone";

export interface AdminContentType {
  workspaceId: string;
  key: string;
  label: string;
  fields: ContentTypeFieldDef[];
  status: ContentTypeStatus;
  version: number;
  tombstonedAt?: string | null;
}

export type EntryStatus = "draft" | "published" | "unpublished";

export interface AdminEntry {
  id: string;
  workspaceId: string;
  type: string;
  slug: string;
  status: EntryStatus;
  title: string;
  bodyJson: unknown | null;
  fieldsJson: unknown;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}
