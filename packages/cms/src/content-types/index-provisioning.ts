import { InvalidFieldKindError, InvalidFieldNameGrammarError, InvalidKeyGrammarError } from "./errors.js";
import {
  INDEXABLE_FIELD_KINDS,
  type ContentTypeFieldKind,
  type IndexableFieldKind,
  isIndexableFieldKind,
} from "./types.js";

/**
 * — the closed identifier grammar every `content_types.key` and field name must satisfy,
 * as a pattern string so the agent-facing JSON Schemas in `agent-tools.ts` can publish the very
 * same grammar instead of restating it. A cross-cutting single-source-of-truth governance rule makes this grammar load-bearing for DDL
 * safety, so it must have exactly one definition; {@link IDENTIFIER_GRAMMAR} is compiled from this
 * string rather than written twice.
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */
export const IDENTIFIER_GRAMMAR_PATTERN = "^[a-z][a-z0-9_]{0,63}$";

/** — the closed identifier grammar every `content_types.key` and field name must satisfy. See docs/decisions/DR-001-safe-schema-and-index-transitions.md. */
const IDENTIFIER_GRAMMAR = new RegExp(IDENTIFIER_GRAMMAR_PATTERN);

/**
 * Structural grammar gate for a `content_types.key` or field name.
 *
 * @complexity O(n) in the string's length (regex match), bounded at 64 chars.
 * @overallScore 100
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */
export function validateIdentifierGrammar(requiredArgs: { value: string }, optionalArgs: Record<string, never> = {}): boolean {
  const { value } = requiredArgs;
  return IDENTIFIER_GRAMMAR.test(value);
}

/** Only these fixed literal values may reach a SQL CAST position; never interpolate the kind.
 * Exhaustiveness over IndexableFieldKind keeps storage-only kinds out of this table. */
const KIND_TO_CAST_LITERAL: Record<IndexableFieldKind, string> = {
  text: "TEXT",
  integer: "INTEGER",
  real: "REAL",
  boolean: "BOOLEAN",
  datetime: "TEXT",
  relation: "TEXT",
};

/** Map an indexable kind to a fixed SQL token; reject storage-only or untrusted input.
 * @complexity O(1), bounded by the closed field-kind set. */
export function mapFieldKindToCast(requiredArgs: { kind: ContentTypeFieldKind }, optionalArgs: Record<string, never> = {}): string {
  const { kind } = requiredArgs;
  const candidate = { value: kind };
  if (!isIndexableFieldKind(candidate)) {
    throw new InvalidFieldKindError({ message: `'${String(kind)}' is not an indexable field kind (${INDEXABLE_FIELD_KINDS.join("|")})` });
  }
  return KIND_TO_CAST_LITERAL[candidate.value];
}

/** Preserve the historical UTF-8 SHA-256 workspace segment, including surrogate replacement.
 * @complexity O(n) time and space in the workspace ID length. */
async function workspaceIndexSegment(workspaceId: string): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(workspaceId));
  const digest = Array.from(new Uint8Array(hash).subarray(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `w${digest}`;
}

/** Grammar failures throw synchronously before hashing; digest failures reject the promise.
 * Slash delimiters are outside the identifier alphabet, preventing boundary-shift collisions.
 * @complexity O(n) time and space in the workspace ID length, plus bounded grammar checks. */
export function buildQueryableFieldIndexName(params: {
  workspaceId: string;
  contentTypeKey: string;
  fieldName: string;
}): Promise<string> {
  if (!validateIdentifierGrammar({ value: params.contentTypeKey })) {
    throw new InvalidKeyGrammarError({ message: `content-type key '${params.contentTypeKey}' fails the identifier grammar gate ^[a-z][a-z0-9_]{0,63}$` });
  }
  if (!validateIdentifierGrammar({ value: params.fieldName })) {
    throw new InvalidFieldNameGrammarError({ message: `field name '${params.fieldName}' fails the identifier grammar gate ^[a-z][a-z0-9_]{0,63}$` });
  }
  const { workspaceId, contentTypeKey, fieldName } = params;
  return workspaceIndexSegment(workspaceId).then(
    (segment) => `q/${segment}/${contentTypeKey}/${fieldName}`,
  );
}

/** A field's `(kind, queryable)` pair at one side of an update call, or `undefined` if absent (new/removed). */
export type FieldIndexState = { kind: ContentTypeFieldKind; queryable: boolean } | undefined;

export interface FieldIndexTransition {
  action: "none" | "provision" | "teardown" | "reprovision";
  /**
   * Present only for `provision`/`reprovision` — always the field's POST-call kind, and always
   * INDEXABLE. A storage-only kind cannot be `queryable` (rejected by `write-service.ts`'s guard
   * 4b, which runs before any transition is resolved), so it can never reach these two arms.
   */
  newKind?: IndexableFieldKind;
}

/**
 * Narrows a post-call field kind for the two arms that hand a kind to the index provisioner.
 *
 * Expected to be unreachable: `write-service.ts`'s guard chain rejects `queryable: true` on a
 * storage-only kind before any transition is resolved. Asserted rather than cast away so that a
 * future caller which bypasses that chain fails loudly here — at the last point before a kind
 * becomes an index — instead of silently provisioning an index for an unindexable kind.
 *
 * @complexity O(1).
 * @overallScore 100
 */
function assertIndexableForProvisioning(kind: ContentTypeFieldKind): IndexableFieldKind {
  const candidate = { value: kind };
  if (!isIndexableFieldKind(candidate)) {
    // See docs/decisions/DR-001-safe-schema-and-index-transitions.md for the invariant behind this refusal; keep external identifiers out of caller-facing messages.
    throw new InvalidFieldKindError({ message: `storage-only kind '${String(kind)}' reached index provisioning; only (${INDEXABLE_FIELD_KINDS.join("|")}) may be queryable` }
    );
  }
  return candidate.value;
}

/**
 * Whether one side of a field's transition carries a queryable index; an absent field
 * (newly added on the before side, removed on the after side) never does.
 *
 * @complexity O(1).
 * @overallScore 100
 */
function isQueryable(state: FieldIndexState): boolean {
  return state?.queryable ?? false;
}

/**
 * — resolves a single field's index transition from ONE before/after comparison of
 * its `(kind, queryable)` pair, never from two independent branches that each assume the other
 * property is unchanged (the bug class this closes: a field whose `kind` AND `queryable` both
 * change in the same call must still resolve correctly — (b)).
 *
 * @complexity O(1) — four comparisons, one of four fixed outcomes.
 * @overallScore 100
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */
export function resolveFieldIndexTransition(params: {
  before: FieldIndexState;
  after: FieldIndexState;
}): FieldIndexTransition {
  const beforeQueryable = isQueryable(params.before);
  if (!isQueryable(params.after)) return { action: beforeQueryable ? "teardown" : "none" };
  // `after` is queryable, so it is present.
  const after = params.after!;
  if (!beforeQueryable) {
    return { action: "provision", newKind: assertIndexableForProvisioning(after.kind) };
  }
  // `before` is queryable, so it is present.
  if (params.before!.kind === after.kind) return { action: "none" };
  return { action: "reprovision", newKind: assertIndexableForProvisioning(after.kind) };
}
