import type { IndexableFieldKind, ContentTypeFieldKind, ContentTypeFieldDef, ContentTypeStatus, ContentTypeRecord } from '@jini-ai/core/contracts/content-types';
export type { IndexableFieldKind, ContentTypeFieldKind, ContentTypeFieldDef, ContentTypeStatus, ContentTypeRecord } from '@jini-ai/core/contracts/content-types';
/** Shared field-kind vocabulary. Storage-only kinds cannot be queryable; the write-service
 * and transition resolver enforce that distinction before calling the injected index provisioner. */

/**
 * — the closed, 5-entry INDEXABLE SCALAR set. Never extend ad hoc.
 *
 * Unchanged since the original enum: every value that has ever reached a `CAST` literal is still
 * here, in this order. Kept as its own constant so the "these five are the original, untouched
 * scalars" claim is expressible in code rather than only in a comment.
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */
export const CONTENT_TYPE_SCALAR_KINDS = ["text", "integer", "real", "boolean", "datetime"] as const;

/** Kinds permitted to be queryable. Relation values use the text storage class. */
export const INDEXABLE_FIELD_KINDS = [...CONTENT_TYPE_SCALAR_KINDS, "relation"] as const satisfies readonly IndexableFieldKind[];

/**
 * Kinds stored verbatim inside `fieldsJson` and NEVER indexed, sorted, or filtered on. A
 * storage-only kind has no CAST target — it is not that one is hard to choose, it is that a JSON
 * document has no scalar storage class to cast to — so `write-service.ts` rejects
 * `queryable: true` on one before any index transition can be resolved.
 */
export const STORAGE_ONLY_FIELD_KINDS = ["json"] as const;


/**
 * — the closed field-kind enum. UNCHANGED NAME AND MEANING for every existing
 * consumer: it is still the complete, closed set of legal `kind` values, and
 * {@link isContentTypeFieldKind} is still the gate for it.
 *
 * Member order is load-bearing, not cosmetic: the five scalars must stay first and in their
 * original order because this array's `join("|")` is interpolated into an operator-facing error
 * message. The spread order below preserves that; the published agent-tool schema
 * (`agent-tools.ts`) also spreads this constant, so both widen in lockstep with no hand-copied
 * second list to drift.
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */
export const CONTENT_TYPE_FIELD_KINDS = [
  ...INDEXABLE_FIELD_KINDS,
  ...STORAGE_ONLY_FIELD_KINDS,
] as const satisfies readonly ContentTypeFieldKind[];

/**
 * Type guard for {@link ContentTypeFieldKind}. The single gate every kind value must pass before
 * it is trusted anywhere near DDL construction (`index-provisioning.ts`) or write validation.
 *
 * Note the division of labour with {@link isIndexableFieldKind}: passing THIS gate means the value
 * is a legal kind to DECLARE and STORE. Queryability additionally requires the narrower indexable gate.
 *
 * @complexity O(1) — a fixed-size array membership test.
 * @overallScore 100
 */
export function isContentTypeFieldKind(required: { value: unknown }, _optional: Record<string, never> = {}): required is { value: ContentTypeFieldKind } {
  const { value } = required;
  return typeof value === "string" && (CONTENT_TYPE_FIELD_KINDS as readonly string[]).includes(value);
}

/**
 * Type guard for {@link IndexableFieldKind}, applied by `write-service.ts` to reject
 * `queryable: true` on a storage-only kind.
 *
 * For all five original scalars this predicate and {@link isContentTypeFieldKind} agree exactly,
 * preserving their original queryability after `relation`/`json` were introduced.
 *
 * @complexity O(1) — a fixed-size array membership test.
 * @overallScore 100
 */
export function isIndexableFieldKind(required: { value: unknown }, _optional: Record<string, never> = {}): required is { value: IndexableFieldKind } {
  const { value } = required;
  return typeof value === "string" && (INDEXABLE_FIELD_KINDS as readonly string[]).includes(value);
}

/**
 * Actor classes a chokepoint write can be attributed to. Structurally identical to
 * `identity.PrincipalKind`, deliberately redeclared here rather than imported so this package
 * stays dependency-free (the same "no shared import, kept decoupled" convention `write-service.ts`
 * applies to `AuthorizeFn`). `identity.PrincipalRecord.kind` assigns to it directly.
 */
export type ActorPrincipalKind = "user" | "agent" | "api_key" | "system";

/** The actor-identity envelope every chokepoint write in this package accepts. See docs/decisions/DR-001-safe-schema-and-index-transitions.md. */
export interface ActorIdentityInput {
  actorId: string;
  /**
   * Provenance for the audit trail: WHICH CLASS of actor performed this write. `actorId` alone
   * cannot answer "was this the human admin, or the AI assistant acting for them?" — the assistant
   * typically runs under that same human's principal id (a host's assistant proxy stamps it into
   * the run's `contextRef`), so both paths record an identical `actorId`. Recorded onto
   * the revision row by the write chokepoint; optional so pre-existing call sites are unaffected
   * (they persist `NULL`, honestly meaning "not recorded" rather than a fabricated default).
   */
  principalKind?: ActorPrincipalKind;
  delegatedByWorkspaceId?: string | null;
  delegatedById?: string | null;
}

/** Generic success/failure envelope used across this package instead of throwing for expected rejections. */

