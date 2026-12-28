import { TOOL_PERMISSION_REFUSAL } from "@jini-ai/core/tool-permissions";
import type { OwningContentType } from "./types.js";

/**
 * @file Typed error surface for the `entries` package.
 *
 * `class X extends Error {}` does NOT give an instance a `.name` of `"X"` on this runtime unless
 * the constructor sets `this.name` explicitly — every class below sets it, matching the
 * `content-types` package's own convention.
 *
 * Architectural role:
 * `features/entries` domain logic. Uses the shared permission-refusal marker.
 */

export class ForbiddenError extends Error {
  readonly [TOOL_PERMISSION_REFUSAL] = "admin.collections.manage";

  constructor({ message }: { message: string }, _optional: Record<string, never> = {}) {
    super(message);
    this.name = "ForbiddenError";
  }
}

export class EntryNotFoundError extends Error {
  constructor(requiredArgs: { message: string }, optionalArgs: Record<string, never> = {}) {
    const { message } = requiredArgs;
    super(message);
    this.name = "ENTRY_NOT_FOUND";
  }
}

/** — the owning content type does not exist, or exists only in a different workspace. See docs/decisions/DR-002-content-lifecycle-and-cleanup.md. */
export class ContentTypeNotFoundError extends Error {
  constructor(requiredArgs: { message: string }, optionalArgs: Record<string, never> = {}) {
    const { message } = requiredArgs;
    super(message);
    this.name = "CONTENT_TYPE_NOT_FOUND";
  }
}

/** (create) / (update/publish/unpublish) — the owning content type's status forbids this write. See docs/decisions/DR-002-content-lifecycle-and-cleanup.md. */
export class ContentTypeNotActiveError extends Error {
  constructor(requiredArgs: { message: string }, optionalArgs: Record<string, never> = {}) {
    const { message } = requiredArgs;
    super(message);
    this.name = "ContentTypeNotActiveError";
  }
}

/** A create named no slug. */
export class EntrySlugRequiredError extends Error {
  constructor(requiredArgs: { message: string }, optionalArgs: Record<string, never> = {}) {
    super(requiredArgs.message);
    this.name = "EntrySlugRequiredError";
  }
}

/** — a second entry submitted with an identical `(workspaceId, type, slug)`. See docs/decisions/DR-002-content-lifecycle-and-cleanup.md. */
export class EntrySlugConflictError extends Error {
  constructor(requiredArgs: { message: string }, optionalArgs: Record<string, never> = {}) {
    const { message } = requiredArgs;
    super(message);
    this.name = "ENTRY_SLUG_CONFLICT";
  }
}

export class VersionConflictError extends Error {
  constructor(requiredArgs: { message: string }, optionalArgs: Record<string, never> = {}) {
    const { message } = requiredArgs;
    super(message);
    this.name = "VersionConflictError";
  }
}

/** The compare-and-set loss every `EntryRepoPort.save` adapter throws (one wording for all of them).
 *  `expectedVersion: null` is a create that found the id taken. */
export function entryVersionConflictError(required: { id: string; expectedVersion: number | null; found: number | null }): VersionConflictError {
  const expected = required.expectedVersion === null ? "no entry" : `version ${required.expectedVersion} for entry`;
  return new VersionConflictError({ message: `expected ${expected} '${required.id}', found ${required.found ?? "none"}` });
}

/** A write refused by the slug index: the reads hide a trashed holder, so that is the one the
 *  chokepoint's own slug check could not have seen. */
export function trashedSlugConflict({ slug }: { slug: string }, _options = {}): EntrySlugConflictError {
  return new EntrySlugConflictError({ message: `an entry with slug '${slug}' is in the Trash — restore it, or delete it permanently from the Trash, to reuse the slug` });
}

/** — `fieldsJson` failed `validateFieldsAgainstSchema` against the owning type's current schema. See docs/decisions/DR-002-content-lifecycle-and-cleanup.md. */
export class EntryFieldValidationError extends Error {
  readonly fieldErrors: Array<{ field: string; reason: string }>;
  /** Complete declared field schema and its owning namespace, for one-turn correction. */
  readonly entitySchema: { type: string; owner: string; fields: OwningContentType["fields"] } | undefined;

  constructor(requiredArgs: { fieldErrors: Array<{ field: string; reason: string }>; entitySchema?: { type: string; owner: string; fields: OwningContentType["fields"] } }, optionalArgs: Record<string, never> = {}) {
    const { fieldErrors, entitySchema } = requiredArgs;
    const reasons = fieldErrors.map((e) => `${e.field}: ${e.reason}`).join("; ");
    const schemaDetail = entitySchema ? `. Entity schema: ${JSON.stringify(entitySchema)}` : "";
    super(`fieldsJson failed schema validation: ${reasons}${schemaDetail}`);
    this.name = "EntryFieldValidationError";
    this.fieldErrors = fieldErrors;
    this.entitySchema = entitySchema;
  }
}
