import { nowIso as clockNowIso } from "@jini-ai/core/primitives";
/**
 * @file THE `redirects` write chokepoint.
 *
 *
 * Purpose:
 * `createRedirect`/`updateRedirect`/`tombstoneRedirect`/`importRedirects` —
 * the single manual-write entry point for redirect rules. Validates the
 * pattern (via `RedirectMatcher.validatePattern`), rejects unsafe targets —
 * absolute ones against the origin allowlist and site-relative ones against
 * the admin application's own URL space (write-path open-redirect oracle,
 * REQ-08; see `assertTargetAllowed`) — collapses/rejects
 * one-hop chains (INV-04), enforces the exact-match dedup rule
 * (behavior.spec.md §5.1), and writes the record + its revision in one
 * transaction via `ports.internal.ts`'s shared `insertRedirectAndRevision`
 * (INV-01/INV-07 — no other file writes `redirects`/`redirect_revisions`).
 *
 * Architectural role:
 * Feature logic. No Express/route code — route handlers (Phase 2) call these
 * functions directly and map thrown typed errors to HTTP codes per
 * errors.spec.md.
 */
import { type Clock as ClockPort, type IdGenerator as IdGeneratorPort } from "@jini-ai/core/primitives";
import { assertEntityLive } from "../core/index.js";
import { type DomainEvent, type OutboxPort } from "@jini-ai/core/contracts/events";
import { callerSafeErrorMessage, type CallerSafeErrorRule } from "@jini-ai/core/model-facing-tool-errors";
import type { OriginRegistryPort } from "@jini-ai/core/contracts/server/verified-origin";

import { insertRedirectAndRevision, type RedirectDbHandle } from "./ports.internal.js";
import type { RedirectMatcher, RedirectMutatedEvent, RedirectRepoPort } from "./ports.js";
import { assertRedirectSourceAllowed, assertTargetAllowed, isAbsoluteOrProtocolRelative } from "./write-target-policy.js";
import { DYNAMIC_SET_LIMIT } from "../core/redirect-wildcard-cap.js";
import {
  RedirectConflictError,
  RedirectLoopError,
  RedirectNotFoundError,
  RedirectTargetNotAllowedError,
  RedirectValidationError,
} from "./types.js";
import type {
  CreateRedirectInput,
  ListRedirectsFilter,
  RedirectMatchType,
  RedirectRecord,
  RedirectRevision,
  RedirectStatus,
  RedirectStatusCode,
  UpdateRedirectInput,
} from "./types.js";

export { assertRedirectSourceAllowed, siteRelativeTargetReason } from "./write-target-policy.js";

// Exported (unchanged values) so `agent-tools.ts`'s published JSON Schema can reuse the exact
// bounds this chokepoint validates against, rather than restating them — same discipline as
// `seo/write-service.ts`'s identical export note.
export const MIN_TARGET_LENGTH = 1;
export const MAX_TARGET_LENGTH = 2048;
export const MIN_PRIORITY = 0;
export const MAX_PRIORITY = 1000;
const DEFAULT_PRIORITY = 0;
export const VALID_STATUS_CODES: readonly RedirectStatusCode[] = [301, 302, 307, 308];
const VALID_STATUSES: readonly RedirectStatus[] = ["active", "disabled"];
export const MAX_IMPORT_BATCH_SIZE = 500;

/**
 * The removal primitive this domain is handed, rather than one it implements.
 *
 * Structurally typed ON PURPOSE — `features/redirects` imports nothing from `features/trash`, and
 * must not. The composition root binds the real implementation (marker flip AND Trash index row, in
 * one transaction) pre-bound to this domain's entity type. `display` is required so the two strings
 * the Trash screen shows come from columns the caller already holds.
 */
export type RemoveRedirectFn = (required: {
  workspaceId: string;
  id: string;
  display: { title: string; subtitle?: string | null };
  at: string;
  expectedVersion: number | null;
  actor: { principalId: string; pluginId?: string | null };
}) => Promise<{ ok: true; version: number | null } | { ok: false; reason: "not-found" | "version-changed" }>;

export interface RedirectsWriteDeps {
  repo: RedirectRepoPort;
  /** See {@link RemoveRedirectFn}. Replaces `tombstoneRedirect`'s own `status` write. */
  remove: RemoveRedirectFn;
  /**
   * Whether this rule has a Trash index row (S7, web-high fix plan 2026-09-24) — the thing
   * `tombstoneRedirect` creates and Trash restore/purge match on, and NOT the same thing as
   * `status === "disabled"` (an ordinary toggle-off has no Trash row at all). Structurally typed,
   * same discipline as {@link RemoveRedirectFn}: this domain imports nothing from `features/trash`.
   */
  isInTrash: (required: { workspaceId: string; id: string }) => Promise<boolean>;
  /**
   * Un-trashes this rule (S7). Mirrors `TrashPort.restore`'s outcome union structurally, again
   * without importing `features/trash`. `"adapter-unavailable"` is not reachable for redirects (the
   * composition root always registers an adapter for `REDIRECT_ENTITY_TYPE`), but is part of the
   * union it mirrors.
   */
  restore: (required: {
    workspaceId: string;
    id: string;
    at: string;
    actor: { principalId: string; pluginId?: string | null };
  }) => Promise<"restored" | "not-found" | "version-changed" | "adapter-unavailable">;
  /** The shared, non-tx-opening write handle (Decision A) — used via `ports.internal.ts`. */
  db: RedirectDbHandle;
  /** Opens/commits/rolls back the chokepoint's own transaction around a write. */
  transaction: <T>(fn: () => Promise<T>) => Promise<T>;
  matcher: RedirectMatcher;
  originRegistry: OriginRegistryPort;
  /** First path segments reserved by the composing host; no product-policy default. */
  reservedSegments: ReadonlySet<string>;
  clock: ClockPort;
  idGen: IdGeneratorPort;
  outbox: OutboxPort;
}

function validateStatusCode(statusCode: RedirectStatusCode): void {
  if (!VALID_STATUS_CODES.includes(statusCode)) {
    throw new RedirectValidationError(`statusCode must be one of ${VALID_STATUS_CODES.join(", ")}`);
  }
}

/**
 * `RedirectStatus`'s union isn't enforced at the HTTP boundary — the admin PATCH route
 * (`routes/redirects/update.ts`) passes `body.status` straight through as a cast, so a
 * non-canonical spelling (`"Disabled"`, `"ACTIVE"`, `""`) would otherwise be stored as-is. Both
 * repo backends read only `status === "active"` rows, so a garbage value fails closed for
 * matching — but it also misses {@link isDisableOnlyUpdate}'s exact-string fast path, silently
 * routing that PATCH through the full field re-validation instead of the disable-only skip.
 */
function validateStatus(status: RedirectStatus): void {
  if (!VALID_STATUSES.includes(status)) {
    throw new RedirectValidationError(`status must be one of ${VALID_STATUSES.join(", ")}`);
  }
}

function validateToTargetLength(toTarget: string): void {
  if (toTarget.length < MIN_TARGET_LENGTH || toTarget.length > MAX_TARGET_LENGTH) {
    throw new RedirectValidationError(
      `toTarget must be ${MIN_TARGET_LENGTH}-${MAX_TARGET_LENGTH} characters (got ${toTarget.length})`
    );
  }
}

function validatePriority(priority: number): void {
  if (!Number.isInteger(priority) || priority < MIN_PRIORITY || priority > MAX_PRIORITY) {
    throw new RedirectValidationError(
      `priority must be an integer ${MIN_PRIORITY}-${MAX_PRIORITY} (got ${priority})`
    );
  }
}

/**
 * Resolve the actual target this rule should persist, applying one-hop
 * collapse (AC-16) and cycle rejection (AC-17): if `toTarget` (relative)
 * itself matches an existing active rule's `fromPattern`, collapse to that
 * rule's own target — the request path never chases more than one hop
 * (INV-04). If the collapsed target equals `fromPattern`, this create/update
 * would introduce a cycle; reject it instead of writing a self-loop.
 */
async function resolveCollapsedTarget(
  repo: RedirectRepoPort,
  workspaceId: string,
  fromPattern: string,
  toTarget: string
): Promise<string> {
  const finalTarget = await collapseOneHop({ repo, workspaceId, toTarget });
  if (finalTarget === fromPattern) {
    throw new RedirectLoopError(
      `redirect from '${fromPattern}' would create a cycle via '${toTarget}' (resolves back to '${fromPattern}')`
    );
  }
  await assertChainDoesNotReturn({ repo, workspaceId, fromPattern, toTarget, finalTarget });
  return finalTarget;
}

/**
 * The single hop {@link resolveCollapsedTarget} collapses: a relative target that is itself an
 * active rule's `fromPattern` becomes that rule's target (AC-16).
 *
 * @complexity O(1) plus one repo read for a relative target.
 */
async function collapseOneHop(
  { repo, workspaceId, toTarget }: { repo: RedirectRepoPort; workspaceId: string; toTarget: string },
): Promise<string> {
  if (isAbsoluteOrProtocolRelative(toTarget)) return toTarget;
  const chained = await repo.findByFromPattern({ workspaceId, fromPattern: toTarget });
  return chained && chained.status === "active" ? chained.toTarget : toTarget;
}

/**
 * Walk existing rules from `finalTarget` and refuse a write whose chain leads back to `fromPattern`.
 *
 * @throws {RedirectLoopError} When the walk reaches `fromPattern` within 32 hops.
 * @complexity O(32) repo reads at most.
 */
async function assertChainDoesNotReturn(
  { repo, workspaceId, fromPattern, toTarget, finalTarget }:
  { repo: RedirectRepoPort; workspaceId: string; fromPattern: string; toTarget: string; finalTarget: string },
): Promise<void> {
  // The collapse above only follows ONE hop (INV-04's own bound on what a request resolution
  // chases). But a create/update whose finalTarget lands on an EXISTING rule can still complete a
  // longer cycle through rules this call never collapses through — walk the rest of the chain (up
  // to 32 hops, matching REQ-26) so e.g. /b->/c, /c->/a, then creating /a->/b is rejected too.
  // Only a walk that reaches `fromPattern` itself is THIS write's cycle. A loop among other rules
  // (legacy data written before this walk existed) ends the walk instead: this write neither
  // creates it nor would removing this rule break it, and naming `fromPattern` would be false.
  let cur = finalTarget;
  const seen = new Set<string>();
  for (let hop = 0; hop < 32; hop++) {
    if (isAbsoluteOrProtocolRelative(cur)) return;
    if (cur === fromPattern) {
      throw new RedirectLoopError(
        `redirect from '${fromPattern}' would create a cycle via '${toTarget}' (following existing redirects leads back to '${fromPattern}')`
      );
    }
    if (seen.has(cur)) return;
    seen.add(cur);
    const rule = await repo.findByFromPattern({ workspaceId, fromPattern: cur });
    if (!rule || rule.status !== "active") return;
    cur = rule.toTarget;
  }
}

async function assertNoDuplicate(
  repo: RedirectRepoPort,
  workspaceId: string,
  matchType: string,
  fromPattern: string,
  excludeId?: string
): Promise<void> {
  if (matchType !== "exact") return;
  const dup = await repo.lookupExact({ workspaceId, path: fromPattern, includeOverrideOnly: false });
  if (dup && dup.id !== excludeId) {
    throw new RedirectConflictError(`an active exact rule for '${fromPattern}' already exists`);
  }
}

/** The rule fields every create/update/precheck validates. */
interface WriteValidatedFields {
  matchType: RedirectMatchType;
  fromPattern: string;
  toTarget: string;
  statusCode: RedirectStatusCode;
  priority: number;
}

/**
 * The one validation sequence {@link createRedirect}, {@link updateRedirect} and
 * {@link checkRedirectFieldsWouldWrite} share, so the three can never drift onto different rulesets.
 * Returns the target to store (one-hop collapsed, AC-16).
 *
 * @param optional.excludeId The row's own id, when validating an update against itself.
 * @param optional.status A merged update's status, checked in the same position an update always checked it.
 * @throws {RedirectValidationError | RedirectTargetNotAllowedError | RedirectLoopError | RedirectConflictError}
 * @complexity O(n) in the target length, plus the repo and origin reads each check makes.
 */
async function validateWriteFields(
  { deps, workspaceId, fields }: { deps: RedirectsWriteDeps; workspaceId: string; fields: WriteValidatedFields },
  { excludeId, status }: { excludeId?: string | undefined; status?: RedirectStatus } = {},
): Promise<string> {
  const patternCheck = deps.matcher.validatePattern({ matchType: fields.matchType, fromPattern: fields.fromPattern });
  if (!patternCheck.ok) throw new RedirectValidationError(patternCheck.reason);
  validateToTargetLength(fields.toTarget);
  validateStatusCode(fields.statusCode);
  if (status !== undefined) validateStatus(status);
  validatePriority(fields.priority);

  assertRedirectSourceAllowed({ fromPattern: fields.fromPattern, reservedSegments: deps.reservedSegments });
  await assertTargetAllowed(deps.originRegistry, workspaceId, fields.toTarget, deps.reservedSegments);
  const finalTarget = await resolveCollapsedTarget(deps.repo, workspaceId, fields.fromPattern, fields.toTarget);
  if (finalTarget !== fields.toTarget) {
    await assertTargetAllowed(deps.originRegistry, workspaceId, finalTarget, deps.reservedSegments);
  }
  await assertNoDuplicate(deps.repo, workspaceId, fields.matchType, fields.fromPattern, excludeId);
  return finalTarget;
}

/**
 * Pure precondition check mirroring every validator `createRedirect`/`updateRedirect` run, with NO
 * write — `features/redirects/publish-content.ts`'s `precheck()` reuses this so the two can never
 * drift onto different rulesets. Returns the refusal message a create/update against these exact
 * fields would throw, or `null` when nothing would block.
 *
 * @param excludeId Mirrors {@link assertNoDuplicate}'s own parameter — the destination's own row id,
 * when checking an update against itself.
 * @complexity O(n) in `toTarget`'s length, plus the repo/origin reads each check makes — identical
 * cost to `createRedirect`'s own validation pass, since this runs the exact same sequence.
 */
export async function checkRedirectFieldsWouldWrite(
  { deps, fields }: { deps: RedirectsWriteDeps; fields: WriteValidatedFields & { workspaceId: string } },
  { excludeId }: { excludeId?: string } = {},
): Promise<string | null> {
  try {
    await validateWriteFields({ deps, workspaceId: fields.workspaceId, fields }, { excludeId });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

async function enqueueMutatedEvent(
  deps: RedirectsWriteDeps,
  record: RedirectRecord,
  change: "created" | "updated" | "tombstoned"
): Promise<void> {
  const event: RedirectMutatedEvent = {
    id: deps.idGen.newId(),
    name: `redirect.${change}`,
    occurredAt: clockNowIso({ clock: deps.clock }),
    aggregateId: record.id,
    workspaceId: record.workspaceId,
    actorId: record.createdByPrincipal,
    payload: { workspaceId: record.workspaceId, redirectId: record.id, change },
  };
  // `OutboxPort.enqueue`'s `DomainEvent` parameter defaults its payload generic to
  // `Record<string, unknown>`; a named `interface` payload (as opposed to a type alias/object
  // literal) isn't automatically assignable to that without an explicit index signature — the
  // same TS quirk affects every other typed-payload event in this codebase (e.g.
  // `menu-service.ts`'s `NavMenuChangedPayload`). `ports.ts`'s `RedirectMutatedEventPayload` stays
  // unchanged (ADR-PIPE-009 says `ports.ts` is frozen), so the widening is a call-site cast.
  await deps.outbox.enqueue(event as unknown as DomainEvent);
}

/** Builds the audit revision associated with a redirect record. */
function redirectRevision(
  { record, input, tombstoned }: { record: RedirectRecord; input: { actorId: string; pluginId?: string | undefined }; tombstoned: boolean },
  _optional: Record<string, never> = {},
): RedirectRevision {
  return { redirectId: record.id, workspaceId: record.workspaceId, seq: record.version, state: record, tombstoned, actorId: input.actorId, pluginId: input.pluginId, recordedAt: record.updatedAt };
}

export interface CreateRedirectRequired {
  deps: RedirectsWriteDeps;
  input: CreateRedirectInput;
  /**
   * Provenance to stamp on the created record (REQ-01/26). Defaults to
   * `'manual'`. `importRedirects` (C-004) passes `'import'` here — this is
   * an internal parameter, not part of `CreateRedirectInput`'s public shape
   * (an API caller never chooses their own provenance).
   */
  source?: "manual" | "import";
}

async function requireWildcardCapacity(
  { deps, record, existingId }: { deps: RedirectsWriteDeps; record: RedirectRecord; existingId: string | undefined },
): Promise<void> {
  if (record.status !== "active" || record.matchType !== "wildcard") return;
  const dynamic = await deps.repo.listDynamic({
    workspaceId: record.workspaceId, includeOverrideOnly: false, limit: DYNAMIC_SET_LIMIT + 1,
  });
  if (dynamic.some((rule) => rule.id === existingId)) return;
  if (dynamic.length >= DYNAMIC_SET_LIMIT) {
    throw new RedirectValidationError("This site already has 500 active wildcard redirects, the most it can use. Turn off or merge some before adding another.");
  }
}

/** C-001: manual-create entry point (REQ-01). */
export async function createRedirect(required: CreateRedirectRequired, _optional: Record<string, never> = {}): Promise<{ record: RedirectRecord }> {
  const { deps, input, source = "manual" } = required;

  const priority = input.priority ?? DEFAULT_PRIORITY;
  const record = await deps.transaction(async () => {
    const finalTarget = await validateWriteFields({ deps, workspaceId: input.workspaceId, fields: { ...input, priority } });

    const now = clockNowIso({ clock: deps.clock });
    const id = deps.idGen.newId();
    const record: RedirectRecord = {
      id,
      workspaceId: input.workspaceId,
      matchType: input.matchType,
      fromPattern: input.fromPattern,
      toTarget: finalTarget,
      statusCode: input.statusCode,
      status: "active",
      override: input.override ?? false,
      priority,
      source,
      createdByPrincipal: input.actorId,
      createdByPluginId: input.pluginId,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    await requireWildcardCapacity({ deps, record, existingId: undefined });
    await insertRedirectAndRevision({ db: deps.db, record, revision: redirectRevision({ record, input, tombstoned: false }) });
    return record;
  });
  await enqueueMutatedEvent(deps, record, "created");
  return { record };
}

export interface UpdateRedirectRequired {
  deps: RedirectsWriteDeps;
  input: UpdateRedirectInput;
}

/** The PATCH-able subset of a redirect record — `updateRedirect`'s input, one field at a time,
 *  falls back to `existing`'s own value. */
type UpdatableRedirectFields = Pick<
  RedirectRecord,
  "matchType" | "fromPattern" | "toTarget" | "statusCode" | "priority" | "override" | "status"
>;

/** Merges a partial `UpdateRedirectInput` over the existing record's own values — C-002's
 *  "apply only what changed" PATCH semantics, isolated as its own defaulting decision so
 *  {@link updateRedirect} itself only has to sequence validate → write against the result. */
function resolveUpdateFields(input: UpdateRedirectInput, existing: RedirectRecord): UpdatableRedirectFields {
  return {
    matchType: input.matchType ?? existing.matchType,
    fromPattern: input.fromPattern ?? existing.fromPattern,
    toTarget: input.toTarget ?? existing.toTarget,
    statusCode: input.statusCode ?? existing.statusCode,
    priority: input.priority ?? existing.priority,
    override: input.override ?? existing.override,
    status: input.status ?? existing.status,
  };
}

/** Every PATCH-able field except `status`, for {@link isDisableOnlyUpdate}'s "nothing else changed" test. */
const NON_STATUS_UPDATABLE_FIELDS = [
  "matchType",
  "fromPattern",
  "toTarget",
  "statusCode",
  "priority",
  "override",
] as const satisfies readonly (keyof UpdatableRedirectFields)[];

function hasRedirectPatch(input: UpdateRedirectInput): boolean {
  return input.status !== undefined || NON_STATUS_UPDATABLE_FIELDS.some((key) => input[key] !== undefined);
}

function matchesRedirectFields(fields: UpdatableRedirectFields, existing: RedirectRecord): boolean {
  return fields.status === existing.status && NON_STATUS_UPDATABLE_FIELDS.every((key) => fields[key] === existing[key]);
}

/**
 * Whether this update does nothing but switch the rule OFF (t91 review F2, coordinator ruling
 * 2026-09-16). The admin Redirects screen's on/off toggle PATCHes `status` alone, and a legacy rule
 * whose stored target the gate now refuses used to fail that toggle on the target check. A disabled
 * rule is never served, so turning one off only reduces risk; re-enabling it, or changing any other
 * field, is a full update and runs every check. A field sent with the value it already has counts as
 * unchanged, so a client that PATCHes the whole record gets the same answer as one that sends only
 * `status`.
 *
 * @param fields - {@link resolveUpdateFields}'s merge of the input over `existing`.
 * @param existing - The stored record being updated.
 * @returns `true` only when `fields.status` is `disabled` and every other field equals `existing`'s.
 * @complexity O(1) — a fixed set of scalar comparisons.
 */
function isDisableOnlyUpdate(fields: UpdatableRedirectFields, existing: RedirectRecord): boolean {
  return fields.status === "disabled" && NON_STATUS_UPDATABLE_FIELDS.every((key) => fields[key] === existing[key]);
}

/**
 * Whether this update states nothing but `status: "active"` (S7, web-high fix plan 2026-09-24) — a
 * pure re-enable, which on a rule that is in the Trash means "restore it," the same intent the admin
 * Redirects screen's Enable toggle already carries for an ordinary disabled rule. Checked against
 * the INPUT actually sent, not {@link resolveUpdateFields}'s merge over `existing` — unlike
 * {@link isDisableOnlyUpdate}'s "unchanged" test, a trashed row's OWN stored fields cannot be used as
 * the comparison basis here, since nothing about being in the Trash guarantees they are still valid
 * (the whole point of the `else` branch below is that a trashed row may not be edited sight-unseen).
 *
 * @complexity O(1) — a fixed set of `undefined` checks.
 */
function isRestoreOnlyUpdate(input: UpdateRedirectInput): boolean {
  return input.status === "active" && NON_STATUS_UPDATABLE_FIELDS.every((key) => input[key] === undefined);
}

/**
 * S7: the only update a trashed rule accepts is a pure restore ({@link isRestoreOnlyUpdate}); any
 * other PATCH is refused rather than editing a row the caller cannot see the current shape of.
 *
 * @throws {EntityNotLiveError} On a non-restore update.
 * @throws {RedirectNotFoundError | RedirectConflictError} When the restore does not land.
 * @complexity O(1) plus the restore and one repo re-read.
 */
async function restoreTrashedRedirect(
  { deps, input, existing }: { deps: RedirectsWriteDeps; input: UpdateRedirectInput; existing: RedirectRecord },
): Promise<{ record: RedirectRecord }> {
  if (!isRestoreOnlyUpdate(input)) {
    assertEntityLive({ entityType: "redirect", entityId: input.id, state: "trashed" });
  }

  assertRedirectSourceAllowed({ fromPattern: existing.fromPattern, reservedSegments: deps.reservedSegments });
  // A restored wildcard counts against the active-wildcard cap like a new one: leaving Trash must
  // not become the way past the limit that create and update enforce.
  await requireWildcardCapacity({ deps, record: { ...existing, status: "active" }, existingId: existing.id });
  const outcome = await deps.restore({
    workspaceId: input.workspaceId,
    id: input.id,
    at: clockNowIso({ clock: deps.clock }),
    actor: { principalId: input.actorId, pluginId: input.pluginId ?? null },
  });
  assertRestoreLanded({ outcome, id: input.id });

  const restored = await deps.repo.findById({ workspaceId: input.workspaceId, id: input.id });
  if (!restored) throw new RedirectNotFoundError(`redirect '${input.id}' was not found`);
  await enqueueMutatedEvent(deps, restored, "updated");
  return { record: restored };
}

/**
 * Map a non-"restored" Trash outcome to the error the caller sees.
 *
 * @complexity O(1).
 */
function assertRestoreLanded(
  { outcome, id }: { outcome: Awaited<ReturnType<RedirectsWriteDeps["restore"]>>; id: string },
): void {
  if (outcome === "not-found") throw new RedirectNotFoundError(`redirect '${id}' was not found`);
  if (outcome === "version-changed") {
    throw new RedirectConflictError(`redirect '${id}' changed while it was being restored`);
  }
  if (outcome === "adapter-unavailable") {
    throw new Error(`trash: no Trash adapter is registered for entity type 'redirect' (id '${id}')`);
  }
}

/**
 * C-002: symmetric chokepoint entry for updates (REQ-04). A disable-only update
 * ({@link isDisableOnlyUpdate}) writes the status change without re-validating the unchanged fields
 * — it stores the existing target as-is, with no one-hop collapse.
 *
 * S7 (web-high fix plan 2026-09-24): a rule with a Trash index row (`deps.isInTrash`, distinct from
 * `status === "disabled"` — see {@link RedirectsWriteDeps.isInTrash}'s own doc) refuses every update
 * EXCEPT a pure `status: "active"` PATCH ({@link isRestoreOnlyUpdate}), which restores it instead of
 * editing a row the caller cannot see the current shape of.
 *
 * @throws {EntityNotLiveError} On a non-restore update to a rule in the Trash.
 * @throws {RedirectConflictError} If the Trash row's version moved before the restore landed, or the
 *   stored row is no longer at `input.expectedVersion`.
 */
export async function updateRedirect(required: UpdateRedirectRequired, _optional: Record<string, never> = {}): Promise<{ record: RedirectRecord }> {
  const { deps, input } = required;
  // The read, the `expectedVersion` comparison, validation and the write are ONE writer transaction:
  // `deps.transaction` holds the redirect write lock, so no other chokepoint write can land between the
  // comparison and the write. A comparison made on a read taken before the lock would not be a CAS.
  const outcome = await deps.transaction(() => updateUnderWriteLock({ deps, input }));
  // The restore runs outside the lock: `deps.restore` opens its own Trash transaction and guards it
  // with the Trash row's own version check. Publish never reaches it (it is never a pure restore).
  if (outcome.trashed) return restoreTrashedRedirect({ deps, input, existing: outcome.existing });
  if (outcome.changed) await enqueueMutatedEvent(deps, outcome.record, "updated");
  return { record: outcome.record };
}

/** Plain words for a lost `expectedVersion` race; the stored row is left exactly as the other writer left it. */
const CHANGED_DURING_WRITE = "This redirect changed while it was being published. Review it and try again.";

/**
 * {@link updateRedirect}'s body under the writer lock: load, compare the caller's version basis, then
 * (for a live rule) validate and write the row and its revision. A trashed rule is handed back
 * unwritten so the restore decision runs after the lock is released.
 *
 * @throws {RedirectNotFoundError} If the row is gone.
 * @throws {RedirectConflictError} If the row is no longer at `input.expectedVersion`.
 * @complexity O(1) plus the validation reads.
 */
async function updateUnderWriteLock(
  { deps, input }: { deps: RedirectsWriteDeps; input: UpdateRedirectInput },
  _optional: Record<string, never> = {},
): Promise<{ trashed: true; existing: RedirectRecord } | { trashed: false; record: RedirectRecord; changed: boolean }> {
  const existing = await deps.repo.findById({ workspaceId: input.workspaceId, id: input.id });
  if (!existing) throw new RedirectNotFoundError(`redirect '${input.id}' was not found`);
  if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
    throw new RedirectConflictError(CHANGED_DURING_WRITE, { currentVersion: existing.version });
  }

  const inTrash = await deps.isInTrash({ workspaceId: input.workspaceId, id: input.id });
  if (inTrash) return { trashed: true, existing };

  if (!hasRedirectPatch(input)) return { trashed: false, record: existing, changed: false };
  const fields = resolveUpdateFields(input, existing);
  // Every field check a create runs, against the merged update; a disable-only update skips it as
  // one decision and keeps the existing target as-is.
  const finalTarget = isDisableOnlyUpdate(fields, existing)
    ? existing.toTarget
    : await validateWriteFields({ deps, workspaceId: input.workspaceId, fields }, { excludeId: existing.id, status: fields.status });

  const validated = { ...fields, toTarget: finalTarget };
  if (matchesRedirectFields(validated, existing)) {
    return { trashed: false, record: existing, changed: false };
  }
  const now = clockNowIso({ clock: deps.clock });
  const version = existing.version + 1;
  const record: RedirectRecord = { ...existing, ...validated, updatedAt: now, version };
  await requireWildcardCapacity({ deps, record, existingId: existing.id });
  // Joins the transaction opened by `updateRedirect`, so no nested lock is taken.
  await insertRedirectAndRevision({ db: deps.db, record, revision: redirectRevision({ record, input, tombstoned: false }) });
  return { trashed: false, record, changed: true };
}

export interface TombstoneRedirectRequired {
  deps: RedirectsWriteDeps;
  input: { workspaceId: string; id: string; actorId: string; pluginId?: string };
}

/** C-003: soft-delete (REQ-05). */
export async function tombstoneRedirect(
  required: TombstoneRedirectRequired,
  _optional: Record<string, never> = {},
): Promise<{ record: RedirectRecord }> {
  const { deps, input } = required;

  const existing = await deps.repo.findById({ workspaceId: input.workspaceId, id: input.id });
  if (!existing) throw new RedirectNotFoundError(`redirect '${input.id}' was not found`);

  // Idempotent no-op: already in the Trash, no new revision needed. Keyed on the Trash index row,
  // not `status === "disabled"` (Bug B, 2026-10-22): a rule an operator merely toggled off is also
  // `disabled`, and treating that as "already removed" left it in the normal list for good.
  if (await deps.isInTrash({ workspaceId: input.workspaceId, id: input.id })) {
    return { record: existing };
  }

  const now = clockNowIso({ clock: deps.clock });
  const version = existing.version + 1;
  const record: RedirectRecord = { ...existing, status: "disabled", updatedAt: now, version };
  const revision = redirectRevision({ record, input, tombstoned: true });

  // The marker flip, the Trash index row and the revision append are one unit. `deps.remove` joins
  // this transaction rather than opening its own, so a tombstone can never land without its Trash
  // row (which would make the redirect unrecoverable through the UI) or vice versa.
  await deps.transaction(async () => {
    const removed = await deps.remove({
      workspaceId: input.workspaceId,
      id: input.id,
      // From columns already loaded above — no second read.
      display: { title: existing.fromPattern, subtitle: existing.toTarget },
      at: now,
      expectedVersion: existing.version,
      actor: { principalId: input.actorId, pluginId: input.pluginId ?? null },
    });
    if (!removed.ok) {
      if (removed.reason === "not-found") throw new RedirectNotFoundError(`redirect '${input.id}' was not found`);
      throw new RedirectConflictError(`redirect '${input.id}' changed while it was being tombstoned`);
    }
    await deps.db.insertRevision(revision);
  });
  await enqueueMutatedEvent(deps, record, "tombstoned");

  return { record };
}

/** The two ports {@link listRedirects} reads — a structural slice of {@link RedirectsWriteDeps}. */
export interface ListRedirectsDeps {
  repo: Pick<RedirectRepoPort, "list">;
  isInTrash: RedirectsWriteDeps["isInTrash"];
}

export interface ListRedirectsRequired {
  deps: ListRedirectsDeps;
  filter: ListRedirectsFilter;
}

/**
 * The admin/AI rule list (Bug B, 2026-10-22): {@link RedirectRepoPort.list} minus every rule in the
 * Trash. Removing a rule moves it to the Trash, so it must leave the normal list and be visible only
 * there until it is restored (Trash restore, or an `updateRedirect` `status: "active"` PATCH). Only
 * `disabled` rules are checked — {@link tombstoneRedirect}'s marker is `disabled`, so an `active`
 * row cannot be in the Trash — which keeps the lookups to the switched-off rows. They run one at a
 * time so a long list never fans out into a burst of concurrent index reads.
 *
 * @complexity O(n) for n listed rules, plus one Trash index lookup per `disabled` rule.
 */
export async function listRedirects(required: ListRedirectsRequired, _optional: Record<string, never> = {}): Promise<RedirectRecord[]> {
  const { deps, filter } = required;
  const listed: RedirectRecord[] = [];
  for (const rule of await deps.repo.list(filter)) {
    const removed = rule.status === "disabled" && await deps.isInTrash({ workspaceId: filter.workspaceId, id: rule.id });
    if (!removed) listed.push(rule);
  }
  return listed;
}

export interface ImportRedirectsRequired {
  deps: RedirectsWriteDeps;
  input: { workspaceId: string; actorId: string; rules: CreateRedirectInput[] };
}

export interface ImportRedirectsFailure {
  index: number;
  code: string;
  message: string;
}

/**
 * The classes whose message a per-rule import failure may carry verbatim, paired with their
 * fixed failure codes (wm S16, 2026-10-04). `failed[]` is a RETURNED result (the agent tool
 * and the admin import route both hand it out as-is), so it bypasses the transport's
 * INTERNAL_ERROR redaction; before this, an infrastructure error (a driver failure quoting a file
 * path, say) put its raw message straight into the model's and the admin's view.
 */
const IMPORT_FAILURE_SAFE_RULES: readonly (CallerSafeErrorRule & { readonly code: string })[] = [
  { error: RedirectValidationError, code: "REDIRECT_VALIDATION_ERROR" },
  { error: RedirectTargetNotAllowedError, code: "REDIRECT_TARGET_NOT_ALLOWED" },
  { error: RedirectConflictError, code: "REDIRECT_CONFLICT" },
  { error: RedirectLoopError, code: "REDIRECT_LOOP_DETECTED" },
];

/**
 * C-004: batch-create reusing the same chokepoint, no bypass (REQ-26). Each
 * item is processed independently through `createRedirect` — NOT one shared
 * transaction across items (EC-08); a per-item failure does not abort
 * already-written prior items.
 */
export async function importRedirects(
  required: ImportRedirectsRequired,
  _optional: Record<string, never> = {},
): Promise<{ created: RedirectRecord[]; failed: ImportRedirectsFailure[] }> {
  const { deps, input } = required;

  if (input.rules.length < 1 || input.rules.length > MAX_IMPORT_BATCH_SIZE) {
    throw new RedirectValidationError(
      `import batch size must be 1-${MAX_IMPORT_BATCH_SIZE} (got ${input.rules.length})`
    );
  }

  const created: RedirectRecord[] = [];
  const failed: ImportRedirectsFailure[] = [];

  for (const [index, rule] of input.rules.entries()) {
    try {
      const { record } = await createRedirect({
        deps,
        input: { ...rule, workspaceId: input.workspaceId, actorId: input.actorId },
        source: "import",
      });
      created.push(record);
    } catch (err) {
      failed.push({
        index,
        code: IMPORT_FAILURE_SAFE_RULES.find(rule => err instanceof rule.error)?.code ?? "INTERNAL_ERROR",
        message: callerSafeErrorMessage({ err, rules: IMPORT_FAILURE_SAFE_RULES, fallback: "an internal error occurred" }),
      });
    }
  }

  return { created, failed };
}
