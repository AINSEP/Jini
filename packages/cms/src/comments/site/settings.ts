import { toMsClock } from "../../core/clock.js";
import type { Clock as ClockPort, IdGenerator as IdGeneratorPort, JsonValue, UUID } from "@jini-ai/core/primitives";
import type { PrincipalRepoPort } from "@jini-ai/core/contracts/site/user-management";
import {
  type SettingsRepoPort,
  type SettingsPrincipalLookupPort,
  getEffective,
  ensureSettingDefinitions,
  type SettingDefinitionSpec,
  set,
  type AuthorizeFn,
} from "@jini-ai/core/settings";
import { CommentsSettingsValidationError } from "../errors.js";
import { MAX_DEPTH_CEILING, MAX_PER_IP_PER_HOUR_CEILING } from "../settings-limits.js";
import type { CommentsSettings } from "../types.js";

/**
 * @file `getCommentsSettings`/`setCommentsSettings`/`ensureCommentsSettingDefinitions` — the
 * ADR-028 Settings Layered Ledger wiring for `CommentsSettings` (ADR-031 §2's own doc on that
 * type: "Stored via the Settings Layered Ledger... under a `comments.*` namespace once that
 * wiring exists — NOT as a comment table"). Namespace is `site.comments` (not a bare `comments`)
 * — the ledger's namespace owner fence requires every `ownerKind: "site"` definition to start
 * with `site.` (see `COMMENTS_NAMESPACE`'s own comment below), mirroring `site.seo`. Mirrors
 * the host SEO settings module's exact shape — same idempotent-definitions / getEffective-read /
 * validate-then-set-write structure, applied to Comments' 6 scalar fields instead of SEO's 8.
 *
 * Every `CommentsSettings` field is a plain scalar (boolean/number/nullable-number) — none needs
 * the ledger's `{type:"json"}` escape hatch, which Code Review must keep to its one existing
 * `site.seo.robots_rules` use (see `Jini packages/core/src/settings/types.ts`'s own doc on that variant).
 */

// ADR-028's namespace owner fence (`Jini packages/core/src/settings/settings.ts`'s `NAMESPACE_FENCE`) requires
// `ownerKind: "site"` definitions to be namespaced under `site.` — mirrors `site.seo`'s identical
// constraint (`seo/settings.ts`'s own `SEO_NAMESPACE`). A bare `"comments"` namespace fails REQ-02
// validation at the write chokepoint (caught directly by this file's own test suite, not
// theoretical).
const COMMENTS_NAMESPACE = "site.comments";

/** Sentinel for `closeAfterDays: null` ("never closes") — every non-secret definition needs a
 * non-null `default_json` (ledger totality, `validateDefinitionInput`'s INV-02), so a literal
 * `null` default is rejected at registration. Mirrors `seo/settings.ts`'s own `""`-means-absent
 * sentinel for its nullable string fields, applied to a nullable NUMBER field instead: -1 is not
 * a valid `closeAfterDays` value (the patch validation rejects negative day counts), so it can't
 * collide with a real write. */
const CLOSE_AFTER_DAYS_NEVER_SENTINEL = -1;

/** Registration, fallback reads and patch writes use the same field-to-ledger mapping. */
const COMMENTS_DEFINITIONS = {
  enabled: { key: "enabled", schema: { type: "boolean" }, defaultValue: true },
  requireModeration: { key: "require_moderation", schema: { type: "boolean" }, defaultValue: true },
  maxDepth: { key: "max_depth", schema: { type: "number" }, defaultValue: 5 },
  closeAfterDays: { key: "close_after_days", schema: { type: "number", nullable: true }, defaultValue: CLOSE_AFTER_DAYS_NEVER_SENTINEL },
  spamAutoRejectScore: { key: "spam_auto_reject_score", schema: { type: "number" }, defaultValue: 0.5 },
  maxPerIpPerHour: { key: "max_per_ip_per_hour", schema: { type: "number" }, defaultValue: 20 },
} as const satisfies Record<keyof CommentsSettings, SettingDefinitionSpec>;
type CommentsSettingKey = (typeof COMMENTS_DEFINITIONS)[keyof CommentsSettings]["key"];

export interface EnsureCommentsSettingDefinitionsDeps {
  settingsRepo: SettingsRepoPort;
  clock: ClockPort | { nowIso(): string };
  ids: IdGeneratorPort;
  principals: PrincipalRepoPort;
  /** The host's membership/status policy binding for the settings principal lookup (injected: that policy is host-owned). */
  createPrincipalLookup: (required: { repo: PrincipalRepoPort }) => SettingsPrincipalLookupPort;
}

export interface EnsureCommentsSettingDefinitionsInput {
  workspaceId: UUID;
  /** The trusted boot-time actor these writes are attributed to (mirrors `seo/settings.ts`'s
   * identical `systemPrincipalId` convention — a fixed, well-known id, not required to resolve to
   * a real `identity` principal row; see that file's `EnsureSeoSettingDefinitionsInput` doc). */
  systemPrincipalId: UUID;
}

/** Idempotently registers the 6 `comments.*` definitions (skip if already registered, mirrors
 * `ensureSeoSettingDefinitions`'s identical pattern). Safe to call on every boot.
 * Boot-time infra work is trusted by construction; the shared registrar owns that shim.
 * @complexity O(1) time and auxiliary space — six sequential definition lookups/writes. */
export async function ensureCommentsSettingDefinitions(
  deps: EnsureCommentsSettingDefinitionsDeps,
  input: EnsureCommentsSettingDefinitionsInput
): Promise<void> {
  await ensureSettingDefinitions(
    { ...deps, clock: toMsClock({ clock: deps.clock }), principals: deps.createPrincipalLookup({ repo: deps.principals }) },
    { namespace: COMMENTS_NAMESPACE, definitions: Object.values(COMMENTS_DEFINITIONS), ownerKind: "site", ...input },
  );
}

async function readKey(
  { settingsRepo, workspaceId, key }: { settingsRepo: SettingsRepoPort; workspaceId: UUID; key: CommentsSettingKey },
  _optional = {},
): Promise<JsonValue | null> {
  const resolved = await getEffective(
    { deps: { repo: settingsRepo }, namespace: COMMENTS_NAMESPACE, key, scopeContext: { workspaceId } },
  );
  return resolved ? resolved.value : null;
}

export interface GetCommentsSettingsDeps {
  settingsRepo: SettingsRepoPort;
}

/** Reads all 6 `comments.*` values via `getEffective`. Falls back to the pre-ledger default for
 * any key that isn't set yet (e.g. `ensureCommentsSettingDefinitions` hasn't run in this
 * composition — mirrors `getSeoSettings`'s identical defensive-default shape). */
export async function getCommentsSettings(
  deps: GetCommentsSettingsDeps,
  input: { workspaceId: UUID }
): Promise<CommentsSettings> {
  const fields = COMMENTS_DEFINITIONS;
  const [enabled, requireModeration, maxDepth, closeAfterDays, spamAutoRejectScore, maxPerIpPerHour] = await Promise.all([
    readKey({ settingsRepo: deps.settingsRepo, workspaceId: input.workspaceId, key: fields.enabled.key }),
    readKey({ settingsRepo: deps.settingsRepo, workspaceId: input.workspaceId, key: fields.requireModeration.key }),
    readKey({ settingsRepo: deps.settingsRepo, workspaceId: input.workspaceId, key: fields.maxDepth.key }),
    readKey({ settingsRepo: deps.settingsRepo, workspaceId: input.workspaceId, key: fields.closeAfterDays.key }),
    readKey({ settingsRepo: deps.settingsRepo, workspaceId: input.workspaceId, key: fields.spamAutoRejectScore.key }),
    readKey({ settingsRepo: deps.settingsRepo, workspaceId: input.workspaceId, key: fields.maxPerIpPerHour.key }),
  ]);

  return {
    enabled: typeof enabled === "boolean" ? enabled : fields.enabled.defaultValue,
    requireModeration: typeof requireModeration === "boolean" ? requireModeration : fields.requireModeration.defaultValue,
    maxDepth: typeof maxDepth === "number" ? maxDepth : fields.maxDepth.defaultValue,
    // Unwraps this file's own sentinel (see `CLOSE_AFTER_DAYS_NEVER_SENTINEL`'s doc comment).
    closeAfterDays: typeof closeAfterDays === "number" && closeAfterDays !== CLOSE_AFTER_DAYS_NEVER_SENTINEL ? closeAfterDays : null,
    spamAutoRejectScore: typeof spamAutoRejectScore === "number" ? spamAutoRejectScore : fields.spamAutoRejectScore.defaultValue,
    maxPerIpPerHour: typeof maxPerIpPerHour === "number" ? maxPerIpPerHour : fields.maxPerIpPerHour.defaultValue,
  };
}

export interface SetCommentsSettingsDeps extends GetCommentsSettingsDeps {
  clock: ClockPort | { nowIso(): string };
  ids: IdGeneratorPort;
  authorize: AuthorizeFn;
  principals: PrincipalRepoPort;
  /** The host's membership/status policy binding for the settings principal lookup (injected: that policy is host-owned). */
  createPrincipalLookup: (required: { repo: PrincipalRepoPort }) => SettingsPrincipalLookupPort;
}

export interface SetCommentsSettingsInput {
  workspaceId: UUID;
  patch: Partial<CommentsSettings>;
  callerPrincipalId: UUID;
}

/**
 * Runtime guards for the six `comments.*` fields. Each takes `unknown` rather
 * than its declared type on purpose: `Partial<CommentsSettings>` describes what a well-behaved
 * caller sends, but the real caller is `put-settings.ts` handing over a parsed request body, so
 * the `typeof` checks are load-bearing runtime gates rather than redundant restatements of the
 * type. Each throws `CommentsSettingsValidationError`, which the route maps 1:1 onto a 400.
 */

/** @complexity O(1). */
function assertBoolean({ value, field }: { value: unknown; field: string }, _optional = {}): void {
  if (typeof value !== "boolean") {
    throw new CommentsSettingsValidationError(`${field} must be a boolean`);
  }
}

/**
 * A whole-number field with an inclusive lower bound and an optional inclusive ceiling.
 *
 * `shapeMessage` is supplied rather than derived because the three callers describe the same
 * check in field-specific words the admin UI shows verbatim ("non-negative integer", "positive
 * integer", "non-negative integer or null"). The shape is checked BEFORE the ceiling so a value
 * that is both malformed and oversized is told it is malformed — the actionable problem.
 *
 * @complexity O(1).
 */
function assertBoundedInteger(
  { value, spec }: { value: unknown; spec: { field: string; minimum: number; maximum?: number; shapeMessage: string } },
  _optional = {},
): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < spec.minimum) {
    throw new CommentsSettingsValidationError(spec.shapeMessage);
  }
  if (spec.maximum !== undefined && value > spec.maximum) {
    throw new CommentsSettingsValidationError(`${spec.field} must be at most ${spec.maximum}`);
  }
}

/** Domain-owned field mapping and validation in observable first-error/write order.
 * Each rule accepts unknown because parsed request bodies must be checked at runtime.
 * The staging pass uses these same keys and converts only the close-window sentinel. */
const COMMENTS_PATCH_FIELDS: ReadonlyArray<{
  field: keyof CommentsSettings;
  validate: (required: { value: unknown }, optional?: Record<string, never>) => void;
}> = [
  { field: "enabled", validate: ({ value }, _optional = {}) => assertBoolean({ value, field: "enabled" }) },
  { field: "requireModeration", validate: ({ value }, _optional = {}) => assertBoolean({ value, field: "requireModeration" }) },
  { field: "maxDepth", validate: ({ value }, _optional = {}) => assertBoundedInteger({ value, spec: {
    field: "maxDepth", minimum: 0, maximum: MAX_DEPTH_CEILING, shapeMessage: "maxDepth must be a non-negative integer",
  } }) },
  // `null` is legal ("never closes"), so it skips the number rules entirely.
  // Stage the sentinel for ledger writes once this field has passed validation.
  { field: "closeAfterDays", validate: ({ value }, _optional = {}) => {
    if (value !== null) assertBoundedInteger({ value, spec: {
      field: "closeAfterDays", minimum: 0, shapeMessage: "closeAfterDays must be a non-negative integer or null",
    } });
  } },
  { field: "spamAutoRejectScore", validate: ({ value }, _optional = {}) => {
    if (typeof value !== "number" || value < 0 || value > 1) throw new CommentsSettingsValidationError("spamAutoRejectScore must be a number in [0,1]");
  } },
  { field: "maxPerIpPerHour", validate: ({ value }, _optional = {}) => assertBoundedInteger({ value, spec: {
    field: "maxPerIpPerHour", minimum: 1, maximum: MAX_PER_IP_PER_HOUR_CEILING, shapeMessage: "maxPerIpPerHour must be a positive integer",
  } }) },
];

/** Validate ALL fields (all-or-nothing) -> N ledger `set()` calls (mirrors `setSeoSettings`). */
export async function setCommentsSettings(
  deps: SetCommentsSettingsDeps,
  input: SetCommentsSettingsInput
): Promise<CommentsSettings> {
  const writes: Array<{ key: CommentsSettingKey; value: JsonValue }> = [];
  for (const { field, validate } of COMMENTS_PATCH_FIELDS) {
    const value = input.patch[field];
    if (value === undefined) continue;
    validate({ value });
    writes.push({ key: COMMENTS_DEFINITIONS[field].key, value: field === "closeAfterDays" ? value ?? CLOSE_AFTER_DAYS_NEVER_SENTINEL : value });
  }

  for (const write of writes) {
    await set({
      deps: { repo: deps.settingsRepo, clock: toMsClock({ clock: deps.clock }), ids: deps.ids, authorize: deps.authorize, principals: deps.createPrincipalLookup({ repo: deps.principals }) },
      input: {
        namespace: COMMENTS_NAMESPACE,
        key: write.key,
        scope: "workspace",
        value: write.value,
        workspaceId: input.workspaceId,
        authWorkspaceId: input.workspaceId,
        callerPrincipalId: input.callerPrincipalId,
        // Round-1 external audit (2026-07-16, TM-adr046-phase3-comments-audit-001, codex
        // codex-r1-B-001, independently verified): the PUT route already authorizes
        // "comments.configure" before calling this function -- that IS the permission the admin
        // UI advertises as sufficient to change Comments settings. Without this override, the
        // chokepoint's default scope-derived "settings.workspace.write" check ran a SECOND,
        // unrelated authz check that a comments.configure-only principal would fail, surfacing as
        // a masked 500 rather than either success or a clear 403.
        requiredPermissionOverride: "comments.configure",
      },
    });
  }

  return getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: input.workspaceId });
}
