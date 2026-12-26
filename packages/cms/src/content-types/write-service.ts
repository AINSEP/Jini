type FieldIndexAction = "provision" | "teardown" | "reprovision";
import { nowIso as kernelNowIso } from "@jini-ai/core/primitives";
import { EntityNotLiveError } from "../core/entity-liveness.js";
import { canonicalJson } from "@jini-ai/core/records";
import type { MutationActor } from "@jini-ai/core/contracts/events";
import type { Clock } from "@jini-ai/core/primitives";
import {
  ContentTypeAlreadyExistsError,
  ContentTypeNotFoundError,
  ForbiddenError,
  InvalidFieldKindError,
  InvalidFieldNameGrammarError,
  InvalidKeyGrammarError,
  QueryableFieldCapExceededError,
  ReservedContentTypeKeyError,
  StorageOnlyFieldNotQueryableError,
  ValidationError,
  VersionConflictError,
} from "./errors.js";
import { resolveFieldIndexTransition, validateIdentifierGrammar } from "./index-provisioning.js";
import { type Result } from "@jini-ai/core/primitives";
import { type ActorIdentityInput, type ActorPrincipalKind, type ContentTypeFieldDef, type ContentTypeRecord, isContentTypeFieldKind, isIndexableFieldKind } from "./types.js";

/**
 * @file Write-service — `registerContentType`/`updateContentTypeFields`, the single write
 * chokepoint for the `content_types` registry.
 *
 * Purpose:
 * The ONLY path that creates or full-replaces a content type's field schema. Every export here:
 * `authorize` first (fail-closed) -> the fixed definition-time guard sequence ->
 * same-transaction row + revision write (+ watermark stamp when supplied) -> index provisioning.
 *
 * `registerContentType`'s guard order is binding, not incidental: key grammar ->
 * reserved-key -> field-name grammar -> field-kind -> storage-only-not-queryable -> queryable-cap,
 * evaluation stops at the first failure. The storage-only check is numbered 4b rather than
 * renumbering 5, because the fixed order is pinned by name in the certified suite and the existing
 * five guards keep both their relative order and their identity: 4b sits strictly between the
 * field-kind check and the queryable-cap check, and can only fire on a field whose kind already
 * passed guard 4. `updateContentTypeFields` additionally requires `expectedVersion`
 * to be checked BEFORE the `fields_empty` floor and before any per-field guard, so a stale
 * `expectedVersion` combined with `fields: []` reports `VERSION_CONFLICT`, never
 * `VALIDATION_ERROR(fields_empty)`.
 *
 * How it relates to the project:
 * `deps.watermark` and the actor-identity delegation fields
 * (`delegatedByWorkspaceId`/`delegatedById`) are both optional/additive — every
 * pre-existing call site that omits them is unaffected; `packages/cms/src/content-types/__tests__/watermark-stamping.test.ts`
 * exercises both.
 *
 * Architectural role:
 * `features/content-types` domain logic. Depends only on `core/ports` and this package's own
 * `errors.ts`/`index-provisioning.ts`/`types.ts` — no adapter, no other feature.
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */

/**
 * Uses Core's authorization contract while keeping the domain's public `AuthorizeFn` alias. `entityType`/`entityId` let `registerContentType`/`updateContentTypeFields`
 * (and `lifecycle.ts`'s three transitions, which import this same type) pass
 * `entityType: "content-type"` — matching every fronting HTTP route's own
 * `entityType: "content-type"` pre-check. See `entries/write-service.ts`'s identical `AuthorizeFn`
 * doc for why an omitted `entityType` here previously denied a content-type-scoped-only grant with
 * `resource_scope_mismatch` even though the route's pre-check allowed it, and why this chokepoint —
 * not the route — is the one that must stay at least as expressive.
 */
export type { AuthorizationPort as AuthorizeFn } from "@jini-ai/core/tool-permissions";
import type { AuthorizationPort as AuthorizeFn } from "@jini-ai/core/tool-permissions";

export interface ContentTypeRevisionInput {
  contentTypeKey: string;
  workspaceId: string;
  op: "register" | "field-change";
  stateJson: ContentTypeRecord;
  actorId: string;
  /**
   * Audit provenance — the actor CLASS behind `actorId` (`'user'` for a human admin request,
   * `'agent'` for a write made through the assistant's tool surface, `'system'` for an internal
   * boot-time registration). `null` when the caller did not supply one; see
   * `ActorIdentityInput.principalKind` for why `actorId` alone cannot answer the audit question.
   */
  principalKind: ActorPrincipalKind | null;
  delegatedByWorkspaceId: string | null;
  delegatedById: string | null;
  recordedAt: string;
}

export interface ContentTypeRepoPort {
  save(row: ContentTypeRecord): Promise<void>;
  /** Atomically replace an existing row at the expected version. */
  saveIfVersion?(row: ContentTypeRecord, expectedVersion: number): Promise<boolean>;
  appendRevision(revision: ContentTypeRevisionInput): Promise<void>;
  findByKey(params: { workspaceId: string; key: string }): Promise<ContentTypeRecord | null>;
  transaction<T>(required: { fn: () => Promise<T> }): Promise<T>;
}

export interface IndexProvisionerPort {
  provisionIndexesForNewContentType(input: {
    workspaceId: string;
    contentTypeKey: string;
    fields: ContentTypeFieldDef[];
  }): Promise<void>;
  applyFieldIndexTransitions(input: {
    workspaceId: string;
    contentTypeKey: string;
    transitions: Array<{ fieldName: string; action: FieldIndexAction }>;
  }): Promise<void>;
}

export interface OutboxPort {
  enqueue(event: { name: string; payload: Record<string, unknown>; actor?: MutationActor }): Promise<void>;
}

/** Optional — advances `database_write_watermark` by exactly 1 when supplied. See docs/decisions/DR-001-safe-schema-and-index-transitions.md. */
export interface WatermarkPort {
  stampWatermark(input: { workspaceId: string }): Promise<number>;
}

export interface ContentTypeWriteServiceDeps {
  repo: ContentTypeRepoPort;
  clock: Clock;
  ids: { newId: () => string };
  authorize: AuthorizeFn;
  indexProvisioner: IndexProvisionerPort;
  outbox: OutboxPort;
  watermark?: WatermarkPort;
  /** Host-owned public route segments which a collection key cannot claim. */
  reservedKeys?: ReadonlySet<string>;
}

/** Authorizes content-type management and preserves the caller-specific denial message. */
export async function authorizeContentTypeManage(
  { deps, input, action }: { deps: { authorize: AuthorizeFn }; input: { actorId: string; workspaceId: string }; action: string },
  _optional: Record<string, never> = {},
): Promise<ForbiddenError | null> {
  const result = await deps.authorize({ principalId: input.actorId, permission: "admin.collections.manage", workspaceId: input.workspaceId }, { entityType: "content-type" });
  return result.allowed ? null : new ForbiddenError({ message: `principal '${input.actorId}' cannot ${action} (${result.reason})` });
}

/**
 * Field-name guards shared by register and update, in order: every name passes the identifier
 * grammar (`InvalidFieldNameGrammarError`), THEN no name appears twice
 * (`VALIDATION_ERROR(fields_duplicate_name)`). Duplicates are refused because entry values are
 * stored keyed by field name and the index-transition diff builds a name-keyed map, so two defs
 * sharing a name leave one of them unaddressable (last one wins). Returns `null` when both pass.
 *
 * @complexity O(f) in the number of submitted fields.
 */
function fieldNameError(fields: ReadonlyArray<{ name: string }>): Error | null {
  for (const field of fields) {
    if (!validateIdentifierGrammar({ value: field.name })) {
      return new InvalidFieldNameGrammarError({ message: `field name '${field.name}' fails the identifier grammar gate` });
    }
  }
  const seen = new Set<string>();
  for (const field of fields) {
    if (seen.has(field.name)) {
      return new ValidationError({ message: `field name '${field.name}' appears more than once`, reason: "fields_duplicate_name" });
    }
    seen.add(field.name);
  }
  return null;
}

/** Reserved forever for the legacy `posts` table — an operator Collection can never take these keys. */
const RESERVED_CONTENT_TYPE_KEYS: ReadonlySet<string> = new Set(["post", "page"]);

/** Per-type cap on `queryable` fields (queryable-index sprawl mitigation). */
const QUERYABLE_FIELD_CAP = 20;

/**
 * Register-only key guards, in binding order: key grammar (guard 1) -> owner grammar (guard 1b)
 * -> reserved key (guard 2, legacy then host-reserved). Returns `null` when all pass.
 *
 * @complexity O(1) — bounded-length grammar checks and two set lookups.
 */
function registerKeyError(
  required: { key: string; owner: string | undefined },
  optional: { reservedKeys?: ReadonlySet<string> | undefined } = {},
): Error | null {
  const { key, owner } = required;
  // Guard 1: key grammar.
  if (!validateIdentifierGrammar({ value: key })) {
    return new InvalidKeyGrammarError({ message: `content-type key '${key}' fails the identifier grammar gate ^[a-z][a-z0-9_]{0,63}$` });
  }
  // Guard 1b: owner grammar, only when one is given. It becomes an object key inside every entry's
  // `fieldsJson.ext`, so it gets the same identifier gate as the type key.
  if (owner !== undefined && !validateIdentifierGrammar({ value: owner })) {
    return new InvalidKeyGrammarError({ message: `content-type owner '${owner}' fails the identifier grammar gate ^[a-z][a-z0-9_]{0,63}$` });
  }
  // Guard 2: reserved key.
  if (RESERVED_CONTENT_TYPE_KEYS.has(key)) {
    return new ReservedContentTypeKeyError({ message: `key '${key}' is permanently reserved for the legacy 'posts' table` });
  }
  if (optional.reservedKeys?.has(key.toLowerCase())) {
    return new ReservedContentTypeKeyError({ message: `key '${key}' is reserved for a host route` });
  }
  return null;
}

/**
 * Per-field guards shared by register and update, in binding order and stop-at-first-failure:
 * field-name grammar then uniqueness (guard 3) -> field-kind (guard 4) -> storage-only-not-
 * queryable (guard 4b) -> queryable-cap (guard 5). Returns `null` when all pass.
 *
 * @complexity O(f) in the number of submitted fields.
 */
function fieldSchemaError(required: { key: string; fields: ContentTypeFieldDef[] }): Error | null {
  const { key, fields } = required;
  // Guard 3: field-name grammar, then uniqueness (every field, before any kind/cap check).
  const nameError = fieldNameError(fields);
  if (nameError) return nameError;
  // Guard 4: field-kind, closed enum.
  const badKind = fields.find((field) => !isContentTypeFieldKind({ value: field.kind }));
  if (badKind) {
    return new InvalidFieldKindError({ message: `field '${badKind.name}' has kind '${badKind.kind}', not one of the closed field-kind enum` });
  }
  // Guard 4b: a storage-only kind cannot be queryable. Placed strictly between guard 4 and guard 5
  // so a bad kind still reports as a kind error, and a legal-but-unindexable kind is rejected
  // BEFORE the cap count and long before `resolveFieldIndexTransition` could hand it to the index
  // provisioner. This is the check that keeps a kind with no CAST target off the DDL path.
  const storageOnly = fields.find((field) => field.queryable && !isIndexableFieldKind({ value: field.kind }));
  if (storageOnly) {
    return new StorageOnlyFieldNotQueryableError({ message: `field '${storageOnly.name}' has storage-only kind '${storageOnly.kind}' and cannot be queryable` });
  }
  // Guard 5: queryable-field cap, submitted array alone.
  if (fields.filter((field) => field.queryable).length > QUERYABLE_FIELD_CAP) {
    return new QueryableFieldCapExceededError({ message: `content type '${key}' submits more than ${QUERYABLE_FIELD_CAP} queryable fields` });
  }
  return null;
}

async function writeContentType(
  { repo, row }: { repo: ContentTypeRepoPort; row: ContentTypeRecord },
  { expectedVersion }: { expectedVersion?: number } = {},
): Promise<void> {
  if (expectedVersion === undefined || !repo.saveIfVersion) return repo.save(row);
  if (await repo.saveIfVersion(row, expectedVersion)) return;
  const current = await repo.findByKey({ workspaceId: row.workspaceId, key: row.key });
  throw new VersionConflictError({ message: `expected version ${expectedVersion} for content type '${row.key}', found ${current?.version ?? "none"}` });
}

/**
 * Writes the row and its revision (+ watermark stamp when that port is supplied). Must be called
 * inside `deps.repo.transaction` so all three land or none do.
 *
 * @complexity O(1) — three port calls.
 */
export async function persistWithRevision(required: {
  deps: { repo: ContentTypeRepoPort; watermark?: WatermarkPort };
  input: ActorIdentityInput & { workspaceId: string; key: string };
  op: ContentTypeRevisionInput["op"];
  row: ContentTypeRecord;
  recordedAt: string;
}, optional: { expectedVersion?: number } = {}): Promise<void> {
  const { deps, input, op, row, recordedAt } = required;
  await writeContentType({ repo: deps.repo, row }, optional);
  await deps.repo.appendRevision({
    contentTypeKey: input.key,
    workspaceId: input.workspaceId,
    op,
    stateJson: row,
    actorId: input.actorId,
    principalKind: input.principalKind ?? null,
    delegatedByWorkspaceId: input.delegatedByWorkspaceId ?? null,
    delegatedById: input.delegatedById ?? null,
    recordedAt,
  });
  if (deps.watermark) await deps.watermark.stampWatermark({ workspaceId: input.workspaceId });
}

export interface RegisterContentTypeRequired {
  deps: ContentTypeWriteServiceDeps;
  input: ActorIdentityInput & {
    workspaceId: string;
    key: string;
    label: string;
    fields: ContentTypeFieldDef[];
    /**
     * The `fieldsJson.ext.<owner>` namespace this type's entries are stored under; omit for the
     * default `"site"`. For code that registers its OWN type (e.g. a host's widgets feature); the
     * agent tool and HTTP surfaces deliberately never pass it. See `ContentTypeRecord.owner`.
     */
    owner?: string | undefined;
  };
}

/**
 * 08 — registers a new content type. Guard order is, fixed and stop-at-first-
 * failure: key grammar -> reserved-key -> field-name grammar -> field-kind -> queryable-cap.
 *
 * @complexity O(f) in the number of submitted fields (two guard passes over `fields`).
 * @overallScore 100
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */
export async function registerContentType(
  required: RegisterContentTypeRequired
): Promise<Result<{ contentType: ContentTypeRecord }, Error>> {
  const { deps, input } = required;

  const authError = await authorizeContentTypeManage({ deps, input, action: "register a content type" });
  if (authError) return { ok: false, error: authError };

  const keyError = registerKeyError({ key: input.key, owner: input.owner }, { reservedKeys: deps.reservedKeys });
  if (keyError) return { ok: false, error: keyError };
  const schemaError = fieldSchemaError({ key: input.key, fields: input.fields });
  if (schemaError) return { ok: false, error: schemaError };

  // Row 7 — a pre-check outside the transaction. Not race-safe by itself (that's the in-tx check
  // below), but it avoids opening a transaction for the overwhelmingly common not-found case.
  const existingBeforeTx = await deps.repo.findByKey({ workspaceId: input.workspaceId, key: input.key });
  if (existingBeforeTx) {
    return { ok: false, error: new ContentTypeAlreadyExistsError({ key: input.key, tombstoned: existingBeforeTx.status === "tombstone" }) };
  }

  const now = kernelNowIso({ clock: deps.clock });
  const contentType: ContentTypeRecord = {
    workspaceId: input.workspaceId,
    key: input.key,
    label: input.label,
    fields: input.fields,
    status: "active",
    version: 1,
    tombstonedAt: null,
    // Only set when given, so a type registered without one stays byte-identical to before `owner` existed.
    ...(input.owner !== undefined ? { owner: input.owner } : {}),
  };

  try {
    await deps.repo.transaction({
      fn: async () => {
        // The check that actually closes the race: two concurrent first-widget creates both see the
        // pre-check above return null, but only one of them can win this in-tx re-check before save.
        const existingInTx = await deps.repo.findByKey({ workspaceId: input.workspaceId, key: input.key });
        if (existingInTx) {
          throw new ContentTypeAlreadyExistsError({ key: input.key, tombstoned: existingInTx.status === "tombstone" });
        }
        await persistWithRevision({ deps, input, op: "register", row: contentType, recordedAt: now });
      }
    });
  } catch (err) {
    if (err instanceof ContentTypeAlreadyExistsError) return { ok: false, error: err };
    throw err;
  }

  // Index provisioning runs only once the transaction has committed a new row — never on the
  // already-exists path above.
  await deps.indexProvisioner.provisionIndexesForNewContentType({
    workspaceId: input.workspaceId,
    contentTypeKey: input.key,
    fields: input.fields,
  });

  return { ok: true, value: { contentType } };
}

export interface UpdateContentTypeFieldsRequired {
  deps: ContentTypeWriteServiceDeps;
  input: ActorIdentityInput & {
    workspaceId: string;
    key: string;
    fields: ContentTypeFieldDef[];
    expectedVersion: number;
    /**
     * J1 (plan-publish-all-types-2026-09-25.md §0.2) — optional and additive. Before this, no
     * write path could ever change `label` after `registerContentType`, so a publish that carried
     * an imported `label` change hashed it (the planned publish factory's `transferred` field) but
     * had nothing to call that would apply it — a permanent false "still changed" on every
     * subsequent plan. Omitted, the current label is kept unchanged, exactly as before this field
     * existed.
     */
    label?: string | undefined;
  };
}

function contentTypeFieldUpdateError({ input, current }: { input: UpdateContentTypeFieldsRequired["input"]; current: ContentTypeRecord }): Error | null {
  // A tombstoned type is terminal, even if the supplied version is stale.
  if (current.status === "tombstone") {
    return new EntityNotLiveError({ entityType: "content type", entityId: input.key, state: "tombstoned" });
  }
  // Check the version before the fields_empty floor and per-field checks.
  if (input.expectedVersion !== current.version) {
    return new VersionConflictError({ message: `expected version ${input.expectedVersion} for content type '${input.key}', found ${current.version}` });
  }
  if (input.fields.length === 0) {
    return new ValidationError({ message: `content type '${input.key}' update submitted an empty fields array`, reason: "fields_empty" });
  }
  return fieldSchemaError({ key: input.key, fields: input.fields });
}

/**
 * — full-replace of a content type's field schema. : `expectedVersion` is
 * checked BEFORE the `fields_empty` floor and before any per-field guard, so a stale version
 * combined with an empty array reports `VERSION_CONFLICT`, never `VALIDATION_ERROR`.
 *
 * @complexity O(f) in the number of submitted fields.
 * @overallScore 100
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */
export async function updateContentTypeFields(required: UpdateContentTypeFieldsRequired, optional: { signal?: AbortSignal | undefined } = {}): Promise<Result<{ contentType: ContentTypeRecord }, Error>> {
  const { deps, input } = required;

  const authError = await authorizeContentTypeManage({ deps, input, action: `update content type '${input.key}'` });
  if (authError) return { ok: false, error: authError };

  const current = await deps.repo.findByKey({ workspaceId: input.workspaceId, key: input.key });
  if (!current) {
    return { ok: false, error: new ContentTypeNotFoundError({ message: `content type '${input.key}' was not found in workspace '${input.workspaceId}'` }) };
  }
  const updateError = contentTypeFieldUpdateError({ input, current });
  if (updateError) return { ok: false, error: updateError };

  const before = current.fields;
  const after = input.fields;
  const now = kernelNowIso({ clock: deps.clock });
  const updated: ContentTypeRecord = { ...current, fields: after, label: input.label ?? current.label, version: current.version + 1 };
  // A save that changes nothing keeps the version, so another editor's expectedVersion stays valid.
  const unchanged = canonicalJson({ value: [before, current.label] }) === canonicalJson({ value: [after, updated.label] });

  try {
    await deps.repo.transaction({
      fn: async () => {
        optional.signal?.throwIfAborted();
        // The check above ran on an unlocked read; re-check inside the transaction so a concurrent
        // edit that committed in between makes this one a version conflict, not a lost update.
        const inTx = await deps.repo.findByKey({ workspaceId: input.workspaceId, key: input.key });
        if (inTx?.status === "tombstone") throw new EntityNotLiveError({ entityType: "content type", entityId: input.key, state: "tombstoned" });
        if (inTx?.version !== current.version) {
          throw new VersionConflictError({ message: `expected version ${input.expectedVersion} for content type '${input.key}', found ${inTx?.version ?? "none"}` });
        }
        if (!unchanged) await persistWithRevision({ deps, input, op: "field-change", row: updated, recordedAt: now });
      }
    });
  } catch (err) {
    if (err instanceof VersionConflictError || err instanceof EntityNotLiveError) return { ok: false, error: err };
    throw err;
  }

  if (unchanged) return { ok: true, value: { contentType: current } };

  await deps.indexProvisioner.applyFieldIndexTransitions({
    workspaceId: input.workspaceId,
    contentTypeKey: input.key,
    transitions: computeFullReplaceTransitions(before, after),
  });

  return { ok: true, value: { contentType: updated } };
}

/**
 * composition — resolves an index transition for every field name present on either
 * side of a full-replace update (union of before/after names), one before/after comparison per
 * name, and returns only the actionable (non-`"none"`) transitions.
 *
 * @complexity O(f) in the number of distinct field names across both arrays.
 * @overallScore 100
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */
function computeFullReplaceTransitions(
  before: ContentTypeFieldDef[],
  after: ContentTypeFieldDef[]
): Array<{ fieldName: string; action: FieldIndexAction }> {
  const beforeByName = new Map(before.map((f) => [f.name, f]));
  const afterByName = new Map(after.map((f) => [f.name, f]));
  const allNames = new Set([...beforeByName.keys(), ...afterByName.keys()]);

  const transitions: Array<{ fieldName: string; action: FieldIndexAction }> = [];
  for (const name of allNames) {
    const b = beforeByName.get(name);
    const a = afterByName.get(name);
    const transition = resolveFieldIndexTransition({
      before: b ? { kind: b.kind, queryable: b.queryable } : undefined,
      after: a ? { kind: a.kind, queryable: a.queryable } : undefined,
    });
    if (transition.action !== "none") {
      transitions.push({ fieldName: name, action: transition.action });
    }
  }
  return transitions;
}
