import { nowIso as clockNowIso } from "@jini-ai/core/primitives";
/**
 * @file Widget-instance CRUD through the existing entries chokepoint.
 *
 * Purpose:
 * Same chokepoint discipline as `posts`/`menus`/`forms` — no parallel mutation path. A widget
 * instance is a `type='widget'` entries row; every write here composes
 * `packages/cms/src/entries/write-service.ts`'s real `createEntry`/`updateEntry` chokepoint (never
 * reimplemented) so revisions and slug-uniqueness come for free.
 *
 * Deleting (2026-09-21, generic Trash): `trashWidgetInstance` moves a widget to the Trash through
 * the injected `remove` and is UNCONDITIONAL (EC-07 — a trashed target degrades to the REQ-28
 * placeholder). The old second rung, `purgeWidgetInstance` (a `purged` payload status that never
 * removed the row, REQ-42/43), is retired: "delete permanently" is now the Trash's purge, and
 * `adoptLegacyTrashedWidgets` moves the widgets it left behind into the Trash, and
 * `restoreWidgetPriorStatus` makes one of them active again when it is restored.
 *
 * `entry_refs` extraction (INV-06) runs inside the same DB transaction as the triggering
 * `createEntry`/`updateEntry` call, via that chokepoint's optional `deps.onWritten` hook (added
 * 2026-07-21 — a narrow, additive extension to `packages/cms/src/entries/write-service.ts`, invoked after
 * `save`/`appendRevision` but before commit, so a failed extraction rolls back the whole write; see
 * the implementation report for why this was previously sequenced after instead).
 *
 * Architectural role:
 * `widgets` domain logic (implementation outline C-005).
 */
import type { Clock as ClockPort, JsonObject, UUID } from "@jini-ai/core/primitives";
import type { MutationActor, OutboxPort } from "@jini-ai/core/contracts/events";
import type { EntryRefsRepoPort } from "./ports.js";

import { SYSTEM_ACTOR_PRINCIPAL_ID } from "../trash/ports.js";
import type { ContentTypeRepoPort } from "../content-types/index.js";
import type { EntryListPort, EntryRecord, EntryRepoPort } from "../entries/index.js";
import {
  PRE_AUTHORIZED,
  requireWidgetPermission,
  type WidgetsAuthorizeFn,
} from "./authorize-helper.js";
import { withEntryLock, type EntryLockState } from "./concurrency.js";
import { trustedWidgetActor, type WidgetWriteActor } from "./authorize-helper.js";
import { validateWidgetConfig, type WidgetConfigFieldError } from "./config-validation.js";
import { ensureWidgetContentTypesRegistered, toWidgetInstanceEntry } from "./entry-payload.js";
import { buildWidgetInstanceFieldsJson, parseWidgetInstancePayload } from "./payload-fields.js";
import {
  WidgetConfigValidationError,
  WidgetInstanceNotFoundError,
  WidgetTypeUnregisteredError,
  WidgetVersionConflictError,
} from "./errors.js";
import { findWidgetTypeRegistration } from "./registry.js";
import { WIDGET_CONTENT_TYPE, WIDGET_FIELD_NAMESPACE } from "./types.js";
import type { RemoveWidgetFn } from "./ports.js";
import type { WidgetInstanceEntry, WidgetInstanceStatus, WidgetTypeKey, WidgetTypeRegistration } from "./types.js";
import type { WidgetHostPorts } from "./host-ports.js";

export interface WidgetWriteServiceDeps {
  /** One store-owned state shared by write, embed and region services; omission preserves compatibility. */
  entryLocks?: EntryLockState;
  host: Pick<WidgetHostPorts, "entries" | "contentTypes" | "entryRefs" | "slugify">;
  entryRepo: EntryRepoPort & EntryListPort;
  contentTypeRepo: ContentTypeRepoPort;
  entryRefsRepo: EntryRefsRepoPort;
  clock: ClockPort;
  ids: { newId: () => string };
  authorize: WidgetsAuthorizeFn;
  outbox: OutboxPort;
}

function slugify(title: string, host: Pick<WidgetHostPorts, "slugify">): string {
  const base = host.slugify(title);
  return base.length > 0 ? base : "widget";
}

async function extractAndStoreInstanceRefs(deps: WidgetWriteServiceDeps, workspaceId: string, entry: EntryRecord): Promise<void> {
  const payload = parseWidgetInstancePayload({ fieldsJson: entry.fieldsJson });
  const refs = deps.host.entryRefs.extract({
    workspaceId,
    sourceEntryId: entry.id,
    sourceEntryType: WIDGET_CONTENT_TYPE,
    bodyJson: entry.bodyJson,
    fieldsExt: { [WIDGET_FIELD_NAMESPACE]: { widgetType: payload.widgetType, config: payload.config } },
  });
  await deps.entryRefsRepo.replaceForSource({ workspaceId, sourceEntryId: entry.id, refs });
}

/**
 * The one shared shape every `createEntry`/`updateEntry` call in this file needs — mirrors
 * `region-area-service.ts`'s identical `entriesWriteDeps` helper. Bridges `deps.outbox` (the raw,
 * full-`DomainEvent` infra port — see `WidgetWriteServiceDeps.outbox`) through `toEntryOutbox` into
 * the narrower `{enqueue({name,payload})}` shape `createEntry`/`updateEntry` declare locally.
 * Previously each of the four call sites below passed `deps.outbox` straight through unwrapped —
 * compiled fine (`packages/cms/src/entries/write-service.ts`'s own narrow `OutboxPort` accepted it via a
 * structural/bivariance loophole), but threw `NOT NULL constraint failed: outbox_events.id` against
 * the real SQLite outbox in production on every widget create/update/trash/purge, invisible against
 * the in-memory test double (which accepts any shape). One composer means the bridge can't be
 * missed at a fifth call site later — see `ADS-memory/.local-artifacts/agent-reports/
 * 20260803-widget-delete-outbox-bug.md` and `20260803-jini-outbox-contract.md` for the full
 * investigation. `onWritten` is deliberately NOT included — it differs per call site (or is absent
 * entirely, as in `trashWidgetInstance`), so each caller still supplies its own.
 */
function entriesWriteDeps(deps: WidgetWriteServiceDeps, workspaceId: UUID) {
  return {
    entryRepo: deps.entryRepo,
    contentTypeRepo: deps.contentTypeRepo,
    clock: deps.clock,
    ids: deps.ids,
    authorize: PRE_AUTHORIZED,
    outbox: deps.host.entries.toEntryOutbox({ outbox: deps.outbox, clock: deps.clock, idGen: deps.ids, workspaceId }),
  };
}

/** Adds instance reference extraction to the shared entry write dependencies. */
function instanceEntriesWriteDeps(
  { deps, workspaceId }: { deps: WidgetWriteServiceDeps; workspaceId: UUID },
  _optional: Record<string, never> = {},
) {
  return { ...entriesWriteDeps(deps, workspaceId), onWritten: (entry: EntryRecord) => extractAndStoreInstanceRefs(deps, workspaceId, entry) };
}

/**
 * Keep every write's rejection actionable when the tool only describes a generic config bag.
 * The registration owns the expected keys; fieldErrors also stay structured for admin HTTP.
 * @complexity O(f + k) time and space for field errors and declared config keys; no I/O.
 */
function widgetConfigValidationError(
  required: { registration: WidgetTypeRegistration; fieldErrors: WidgetConfigFieldError[] },
  _optional: Record<string, never> = {},
): WidgetConfigValidationError {
  const { registration, fieldErrors } = required;
  const requiredKeys = new Set(registration.configSchema.required as readonly string[] | undefined);
  // Every registration's configSchema declares `properties` (pinned by `registry.unit.test.ts`), so
  // the former `?? {}` fallback was unreachable — the registry is a static table, not caller input.
  const configKeys = new Set([...requiredKeys, ...Object.keys(registration.configSchema.properties as JsonObject)]);
  const expectedKeys = [...configKeys].map((key) => requiredKeys.has(key) ? `${key} (required)` : key).join(", ");
  const reasons = fieldErrors.map((e) => `${e.field}: ${e.reason}`).join("; ");
  return new WidgetConfigValidationError({
    message: `config for widget type '${registration.typeKey}' failed schema validation: ${reasons}. Expected config keys: ${expectedKeys}`,
    fieldErrors,
  });
}

/** Rejects an unregistered widget type or a config that does not match its schema. */
function assertValidWidgetConfig(
  { widgetType, config }: { widgetType: string; config: Record<string, unknown> },
  _optional: Record<string, never> = {},
): void {
  const registration = findWidgetTypeRegistration({ raw: widgetType });
  if (!registration) throw new WidgetTypeUnregisteredError({ message: `widget type '${widgetType}' is not registered`, widgetType });
  const validation = validateWidgetConfig({ schema: registration.configSchema, config });
  if (!validation.valid) throw widgetConfigValidationError({ registration, fieldErrors: validation.fieldErrors });
}

export interface CreateWidgetInstanceInput {
  readonly workspaceId: UUID;
  readonly actor: WidgetWriteActor;
  readonly widgetType: WidgetTypeKey;
  readonly title: string;
  readonly config: Record<string, unknown>;
  readonly slug?: string;
}

export interface CreateWidgetInstanceRequired {
  deps: WidgetWriteServiceDeps;
  input: CreateWidgetInstanceInput;
}

/** REQ-01/02/03: authorize → validate config against the type's registered schema → create via the chokepoint. */
export async function createWidgetInstance(required: CreateWidgetInstanceRequired, _optional: Record<string, never> = {}): Promise<{ instance: WidgetInstanceEntry }> {
  const { deps, input } = required;

  await requireWidgetPermission({
    authorize: deps.authorize,
    actor: input.actor,
    workspaceId: input.workspaceId,
    permission: "widgets.create",
  });

  // `input.widgetType` is typed `WidgetTypeKey` but only ASSERTED to be one — HTTP routes
  // (the host app's `src/server/inbound/admin-http/routes/widgets/create.ts`/`agent-tools.ts`) cast an unvalidated request-body
  // string to it. `findWidgetTypeRegistration` is the correct accessor here: `undefined` is
  // genuinely reachable, and this check is what catches an unregistered type at this boundary.
  assertValidWidgetConfig({ widgetType: input.widgetType, config: input.config });

  await ensureWidgetContentTypesRegistered({ deps, workspaceId: input.workspaceId });

  const slug = input.slug ?? `${slugify(input.title, deps.host)}-${deps.ids.newId().slice(0, 8)}`;

  const created = await deps.host.entries.createEntry({
    deps: instanceEntriesWriteDeps({ deps, workspaceId: input.workspaceId }),
    input: {
      actorId: input.actor.principalId,
      actor: trustedWidgetActor({ actor: input.actor }),
      workspaceId: input.workspaceId,
      type: WIDGET_CONTENT_TYPE,
      slug,
      title: input.title,
      fieldsJson: buildWidgetInstanceFieldsJson({ payload: { widgetType: input.widgetType, config: input.config, status: "active" } }),
    },
  });
  if (!created.ok) throw created.error;

  return { instance: toWidgetInstanceEntry({ entry: created.value.entry }) };
}

export interface UpdateWidgetInstanceInput {
  readonly workspaceId: UUID;
  readonly actor: WidgetWriteActor;
  readonly widgetInstanceId: UUID;
  readonly baseVersion: number;
  readonly config: Record<string, unknown>;
  /** Optional: omitted keeps the current title, forwarded to
   *  `updateEntry`'s own `title` field (`input.title ?? current.title`) the same way create's
   *  `title` reaches the entry row — never folded into `fieldsJson`, which only carries
   *  widget-domain payload (`widgetType`/`config`/`status`). */
  readonly title?: string;
}

export interface UpdateWidgetInstanceRequired {
  deps: WidgetWriteServiceDeps;
  input: UpdateWidgetInstanceInput;
}

/** REQ-05/06: update via the chokepoint, rejecting a stale `baseVersion` with a typed conflict. */
export async function updateWidgetInstance(required: UpdateWidgetInstanceRequired, _optional: Record<string, never> = {}): Promise<{ instance: WidgetInstanceEntry }> {
  const { deps, input } = required;

  await requireWidgetPermission({
    authorize: deps.authorize,
    actor: input.actor,
    workspaceId: input.workspaceId,
    permission: "widgets.update",
  });

  return withEntryLock({
    key: `${input.workspaceId}::${input.widgetInstanceId}`, fn: async () => {
      const current = await deps.entryRepo.findById({ workspaceId: input.workspaceId, id: input.widgetInstanceId });
      if (!current || current.type !== WIDGET_CONTENT_TYPE) {
        throw new WidgetInstanceNotFoundError({ message: `widget instance '${input.widgetInstanceId}' was not found` });
      }

      const currentPayload = parseWidgetInstancePayload({ fieldsJson: current.fieldsJson });
      // `currentPayload.widgetType` is typed `WidgetTypeKey` but only ASSERTED to be one —
      // `parseWidgetInstancePayload` casts decoded, stored JSON (`entry-payload.ts`), so
      // `findWidgetTypeRegistration` is the correct, honestly-partial accessor here too.
      assertValidWidgetConfig({ widgetType: currentPayload.widgetType, config: input.config });

      const result = await deps.host.entries.updateEntry({
        deps: instanceEntriesWriteDeps({ deps, workspaceId: input.workspaceId }),
        input: {
          actorId: input.actor.principalId,
          actor: trustedWidgetActor({ actor: input.actor }),
          workspaceId: input.workspaceId,
          id: input.widgetInstanceId,
          title: input.title,
          fieldsJson: buildWidgetInstanceFieldsJson({ payload: { widgetType: currentPayload.widgetType, config: input.config, status: currentPayload.status } }),
          expectedVersion: input.baseVersion,
        },
      });

      if (!result.ok) {
        if (deps.host.entries.isVersionConflict(result.error)) {
          const latest = await deps.entryRepo.findById({ workspaceId: input.workspaceId, id: input.widgetInstanceId });
          throw new WidgetVersionConflictError({ message: result.error.message, currentVersion: latest?.version ?? current.version });
        }
        throw result.error;
      }

      return { instance: toWidgetInstanceEntry({ entry: result.value.entry }) };
    }
  }, deps.entryLocks ? { locks: deps.entryLocks } : {});
}

export interface ImportWidgetInstanceInput {
  readonly workspaceId: UUID;
  readonly actor: WidgetWriteActor;
  /** The source's own id, kept so a publish round trip lands on the same row (and placements that
   *  name it still resolve). */
  readonly id: UUID;
  readonly slug: string;
  readonly title: string;
  readonly widgetType: WidgetTypeKey;
  readonly config: Record<string, unknown>;
  /** `undefined` = the row must not exist yet; a number = it must exist at exactly this version. */
  readonly expectedVersion: number | undefined;
}

export interface ImportWidgetInstanceRequired {
  deps: WidgetWriteServiceDeps;
  input: ImportWidgetInstanceInput;
}

/**
 * Publish-content's widget write: create-or-update at a caller-given id, with the same permission,
 * type-registration and config checks as {@link createWidgetInstance}/{@link updateWidgetInstance},
 * through Jini's `importEntry` (the id-keeping chokepoint). Always writes an `active` instance.
 */
export async function importWidgetInstance(required: ImportWidgetInstanceRequired, _optional: Record<string, never> = {}): Promise<{ instance: WidgetInstanceEntry }> {
  const { deps, input } = required;

  await requireWidgetPermission({
    authorize: deps.authorize,
    actor: input.actor,
    workspaceId: input.workspaceId,
    permission: input.expectedVersion === undefined ? "widgets.create" : "widgets.update",
  });

  assertValidWidgetConfig({ widgetType: input.widgetType, config: input.config });

  await ensureWidgetContentTypesRegistered({ deps, workspaceId: input.workspaceId });

  return withEntryLock({
    key: `${input.workspaceId}::${input.id}`, fn: async () => {
      const current = await deps.entryRepo.findById({ workspaceId: input.workspaceId, id: input.id });
      const result = await deps.host.entries.importEntry({
        deps: instanceEntriesWriteDeps({ deps, workspaceId: input.workspaceId }),
        input: {
          actorId: input.actor.principalId,
          actor: trustedWidgetActor({ actor: input.actor }),
          workspaceId: input.workspaceId,
          id: input.id,
          type: WIDGET_CONTENT_TYPE,
          slug: input.slug,
          title: input.title,
          status: current?.status ?? "draft",
          fieldsJson: buildWidgetInstanceFieldsJson({ payload: { widgetType: input.widgetType, config: input.config, status: "active" } }),
          publishedAt: current?.publishedAt ?? null,
          expectedVersion: input.expectedVersion,
        },
      });
      if (!result.ok) throw result.error;
      return { instance: toWidgetInstanceEntry({ entry: result.value.entry }) };
    }
  }, deps.entryLocks ? { locks: deps.entryLocks } : {});
}

export interface TrashWidgetInstanceInput {
  readonly workspaceId: UUID;
  readonly actor: {
    readonly principalId: UUID;
    /** The assistant's AI marker on the Trash row's `actor.pluginId` (2026-09-21, trash T4c) —
     *  unset by every non-assistant caller, so a human's own trash from the admin screen stays
     *  human-only. See {@link RemoveWidgetFn}'s `actor.pluginId`. */
    readonly pluginId?: UUID | null;
  };
  readonly widgetInstanceId: UUID;
}

/** {@link WidgetWriteServiceDeps} plus the Trash, injected: `remove` (bound to `"widget"` at the
 *  composition root). */
export interface WidgetTrashDeps extends WidgetWriteServiceDeps {
  remove: RemoveWidgetFn;
}

export interface TrashWidgetInstanceRequired {
  deps: Pick<WidgetTrashDeps, "entryRepo" | "clock" | "authorize" | "remove" | "entryLocks">;
  input: TrashWidgetInstanceInput;
}

/**
 * Deleting a widget = moving it to the Trash (the injected `remove`). UNCONDITIONAL,
 * per feature.spec.md: a widget still placed somewhere can be trashed, and every placement
 * then renders the REQ-28 placeholder until it is restored. Only a purge from the Trash removes it
 * for good.
 *
 * Never parses the payload, so a widget whose `fields_json` is corrupt can still be deleted, and
 * never touches its outgoing `entry_refs` (a restore needs them).
 *
 * @throws WidgetInstanceNotFoundError when the widget is missing, already trashed, or not a widget.
 * @throws WidgetVersionConflictError when the row changed between the read and the move.
 * @complexity O(1): one read, one `remove` call (and one more read only on a version conflict).
 */
export async function trashWidgetInstance(
  required: TrashWidgetInstanceRequired, _optional: Record<string, never> = {}
): Promise<{ widgetInstanceId: UUID; version: number | null }> {
  const { deps, input } = required;

  await requireWidgetPermission({
    authorize: deps.authorize,
    actor: input.actor,
    workspaceId: input.workspaceId,
    permission: "widgets.delete",
  });

  return withEntryLock({
    key: `${input.workspaceId}::${input.widgetInstanceId}`, fn: async () => {
      const notFound = () => new WidgetInstanceNotFoundError({ message: `widget instance '${input.widgetInstanceId}' was not found` });
      const current = await deps.entryRepo.findById({ workspaceId: input.workspaceId, id: input.widgetInstanceId });
      if (!current || current.type !== WIDGET_CONTENT_TYPE) throw notFound();

      const removed = await deps.remove({
        workspaceId: input.workspaceId,
        id: current.id,
        display: { title: current.title, subtitle: current.slug },
        at: clockNowIso({ clock: deps.clock }),
        expectedVersion: current.version,
        actor: { principalId: input.actor.principalId, pluginId: input.actor.pluginId ?? null },
      });
      if (removed.ok) return { widgetInstanceId: current.id, version: removed.version };
      if (removed.reason === "not-found") throw notFound();

      const fresh = await deps.entryRepo.findById({ workspaceId: input.workspaceId, id: input.widgetInstanceId });
      if (!fresh) throw notFound();
      throw new WidgetVersionConflictError({ message: `widget instance '${input.widgetInstanceId}' changed while it was being deleted — reload and try again`, currentVersion: fresh.version }
      );
    }
  }, deps.entryLocks ? { locks: deps.entryLocks } : {});
}

/** The payload statuses the old delete ladder left behind: `trash` (step 1) and `purged` (its
 *  "delete permanently", which never removed the row). */
const LEGACY_DELETED_STATUSES: ReadonlySet<string> = new Set(["trash", "purged"]);

/** Who the Trash records as having moved an adopted widget there. */
const ADOPTION_ACTOR = { principalId: SYSTEM_ACTOR_PRINCIPAL_ID } as const;

/** The same named actor as recorded on the adoption's entry event: a system write, stamped as one by
 *  this writer because it knows it acts for nobody — not because the id happens to read "system". */
const ADOPTION_MUTATION_ACTOR: MutationActor = { id: ADOPTION_ACTOR.principalId, kind: "system" };

/** The status a restore brings an adopted widget back to — recorded as its Trash row's prior marker. */
const ADOPTED_WIDGET_PRIOR_STATUS = "active" satisfies WidgetInstanceStatus;

export interface AdoptLegacyTrashedWidgetsRequired {
  deps: Pick<WidgetTrashDeps, "entryRepo" | "clock" | "remove">;
  input: { readonly workspaceId: UUID };
}

/**
 * One-time, idempotent boot step (owner decision 6): every widget the old delete ladder left with
 * payload status `trash` or `purged` goes into the Trash, so it gets the same 60 days as anything
 * else deleted today.
 *
 * The payload is NOT touched: while the widget is in the Trash it keeps saying `trash`/`purged`,
 * because an older site build that knows nothing about `entries.deleted_at` may still read it and
 * would otherwise show the widget as live. The Trash row records `"active"` as its prior marker;
 * restoring it runs {@link restoreWidgetPriorStatus}, which applies that status to the payload.
 *
 * A second run finds nothing: an adopted widget is in the Trash, so the entries reads no longer
 * return it. A widget whose payload does not parse is skipped; nothing about it says it was deleted.
 *
 * @returns the id and title of each widget it moved to the Trash (the boot step logs them).
 * @throws when the Trash refuses a widget (it changed under the adoption) — boot logs it and the
 *         next boot retries the rest.
 * @complexity O(w) over the workspace's live widgets: one list, then one `remove` per adopted widget.
 */
export async function adoptLegacyTrashedWidgets(
  required: AdoptLegacyTrashedWidgetsRequired, _optional: Record<string, never> = {}
): Promise<{ adopted: Array<{ id: UUID; title: string }> }> {
  const { deps, input } = required;
  const widgets = await deps.entryRepo.listByWorkspace({ workspaceId: input.workspaceId }, { type: WIDGET_CONTENT_TYPE });
  const adopted: Array<{ id: UUID; title: string }> = [];

  for (const widget of widgets) {
    let status: string;
    try {
      status = parseWidgetInstancePayload({ fieldsJson: widget.fieldsJson }).status;
    } catch {
      continue;
    }
    if (LEGACY_DELETED_STATUSES.has(status)) {
      const removed = await deps.remove({
        workspaceId: input.workspaceId,
        id: widget.id,
        display: { title: widget.title, subtitle: widget.slug },
        at: clockNowIso({ clock: deps.clock }),
        expectedVersion: widget.version,
        actor: ADOPTION_ACTOR,
        priorMarker: ADOPTED_WIDGET_PRIOR_STATUS,
      });
      if (!removed.ok) throw new Error(`widget '${widget.id}' could not be moved to the Trash: ${removed.reason}`);
      adopted.push({ id: widget.id, title: widget.title });
    }
  }

  return { adopted };
}

export interface RestoreWidgetPriorStatusRequired {
  deps: WidgetWriteServiceDeps;
  input: { readonly workspaceId: UUID; readonly widgetInstanceId: UUID; readonly priorStatus: string };
}

/**
 * Runs as a widget comes back from the Trash with a recorded prior status — only an adopted legacy
 * widget has one (see {@link adoptLegacyTrashedWidgets}). Sets the payload's `trash`/`purged` status
 * back to `active` and re-derives the widget's outgoing refs (the old purge had retracted them), in
 * the restore's own transaction.
 *
 * Leaves the widget alone when there is nothing to fix: a prior status other than `active`, a
 * payload that does not parse (a restore must still bring a corrupt widget back byte-identical), or
 * a payload already live.
 *
 * @throws WidgetInstanceNotFoundError when the widget does not read back (the restore just cleared
 *         its marker, so this means the row is not a widget) — the restore rolls back with it.
 * @complexity O(1): one read and at most one `updateEntry`.
 */
export async function restoreWidgetPriorStatus(required: RestoreWidgetPriorStatusRequired, _optional: Record<string, never> = {}): Promise<void> {
  const { deps, input } = required;
  if (input.priorStatus !== ADOPTED_WIDGET_PRIOR_STATUS) return;

  const widget = await deps.entryRepo.findById({ workspaceId: input.workspaceId, id: input.widgetInstanceId });
  if (!widget || widget.type !== WIDGET_CONTENT_TYPE) {
    throw new WidgetInstanceNotFoundError({ message: `widget instance '${input.widgetInstanceId}' was not found` });
  }
  let payload: ReturnType<typeof parseWidgetInstancePayload>;
  try {
    payload = parseWidgetInstancePayload({ fieldsJson: widget.fieldsJson });
  } catch {
    return;
  }
  if (!LEGACY_DELETED_STATUSES.has(payload.status)) return;

  const updated = await deps.host.entries.updateEntry({
    deps: {
      ...entriesWriteDeps(deps, input.workspaceId),
      onWritten: (entry) => extractAndStoreInstanceRefs(deps, input.workspaceId, entry),
    },
    input: {
      actorId: ADOPTION_ACTOR.principalId,
      actor: ADOPTION_MUTATION_ACTOR,
      workspaceId: input.workspaceId,
      id: widget.id,
      fieldsJson: buildWidgetInstanceFieldsJson({ payload: { ...payload, status: ADOPTED_WIDGET_PRIOR_STATUS } }),
      expectedVersion: widget.version,
    },
  });
  if (!updated.ok) throw updated.error;
}
