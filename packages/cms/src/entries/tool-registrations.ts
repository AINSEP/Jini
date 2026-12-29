import type { IdGenerator } from "@jini-ai/core/primitives";
import type { Clock } from "@jini-ai/core/primitives";
/**
 * @file Entries' half of the shared agent-tool-registration convention: maps `agent-tools.ts`'s
 * catalog entries onto `write-service.ts`'s create/update/publish/unpublish and `list.ts`'s read, as
 * `ToolRegistration`s. The entire catalog is wired — there is no delete/purge function to exclude
 * and no cleanup ceremony in this domain (see `agent-tools.ts`'s own header for the 3 deliberate
 * scope exclusions, none of which withhold a whole tool).
 *
 * Authorization shape, mixed and deliberately so: `createEntry`/`updateEntry`/`publishEntry`/
 * `unpublishEntry` each call `deps.authorize({ permission: 'admin.collections.manage', ... })` as
 * their own first line (confirmed directly against `write-service.ts`), so those four handlers must
 * NOT re-check (the "one evaluator" rule). The repository list read has no such call of its own —
 * its file header says so explicitly ("no authorization of its own; the caller route checks
 * `admin.collections.read` first") — so `collections_entry_list`'s handler performs that identical
 * inline check itself, mirroring `entries/list.ts`'s admin route.
 */
import type { AuthorizeFn, OutboxPort } from "@jini-ai/core/contracts/events";
import { AGENT_TOOL_PRINCIPAL_KIND, buildDomainRegistrations, fromResult, indexCatalogById, optionalOneOf, optionalString, requireInputRecord, requireNumber, requireString, withSchemaOnRejection } from "@jini-ai/core/registration-kit";
import type { AgentToolSideEffect, DerivedRiskByToolId, ToolHandler, ToolRegistration } from "@jini-ai/core";
import { ToolInputError } from "@jini-ai/core/tool-input-errors";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core/tool-permissions";
import { entriesAgentToolCatalog, entryVisibilityActions } from "./agent-tools.js";
import { EntryFieldValidationError } from "./errors.js";
import type { EntryListPort } from "./list.js";
import type { EntryRecord, EntryStatus } from "./types.js";
import { createEntry, publishEntry, unpublishEntry, updateEntry, type BeforeEntryWrite, type ContentTypeLookupPort, type EntryRepoPort } from "./write-service.js";
import { toKernelOutbox } from "../core/kernel-outbox.js";

const CATALOG_BY_ID = indexCatalogById({ catalog: entriesAgentToolCatalog });

/**
 * The exact slice of the route-deps bag Entries' tool handlers read. Declared structurally (rather
 * than importing `server/routes/types`'s `RouteDeps`) so this module carries no back-edge into the
 * composition root. `server/routes/*` satisfies this structurally by passing its existing
 * `RouteDeps` object with the kernel clock/ID contracts.
 *
 * `contentTypeRepo` is typed as `write-service.ts`'s own `ContentTypeLookupPort` — the narrow
 * lookup contract Entries itself declares, not content-types' full `ContentTypeRepoPort` — mirroring
 * `RouteDeps`'s own doc comment on this field ("satisfies entries' `ContentTypeLookupPort`
 * structurally").
 */
export interface EntriesToolDeps {
  authorize: AuthorizeFn;
  workspaceId: string;
  clock: Clock;
  idGen: IdGenerator;
  outbox: OutboxPort;
  entryRepo: EntryRepoPort & EntryListPort;
  contentTypeRepo: ContentTypeLookupPort;
  beforeWrite?: BeforeEntryWrite;
}

/**
 * This wiring layer's OWN risk classification, authored from what each handler below actually
 * calls. See `DerivedRiskByToolId` in the kit for why it is independent of the catalog's own
 * `sideEffects` declaration.
 */
export const entriesDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  // -> entryRepo.listByWorkspace only, no write.
  ["collections_entry_list", "none"],
  // -> createEntry (write-service.ts): entryRepo.save + appendRevision in one tx.
  ["collections_entry_create", "mutates-durable-state"],
  // -> updateEntry (write-service.ts): entryRepo.save + appendRevision in one tx.
  ["collections_entry_update", "mutates-durable-state"],
  // -> publishEntry (write-service.ts): status flip, save + appendRevision.
  ["collections_entry_publish", "mutates-durable-state"],
  // -> unpublishEntry (write-service.ts): status flip, save + appendRevision.
  ["collections_entry_unpublish", "mutates-durable-state"],
  // Dispatches one of the two versioned visibility transitions above.
  ["collection_entry_set_visibility", "mutates-durable-state"],
]);

/**
 * The Entries rejections worth decorating with the published schema: `fieldsJson` SHAPE problems
 * only. A not-found, a tombstoned-type rejection, or a version conflict is not a shape problem
 * retrying the SAME input would ever resolve.
 */
function isEntriesShapeRejection({ error }: { error: unknown }): boolean {
  return error instanceof EntryFieldValidationError;
}

/** Shared dependency bag for `write-service.ts` calls — every mutating handler here takes this
 * identical shape (a superset of what `updateEntry`/`publishEntry`/`unpublishEntry` individually
 * need; passing the extra `ids` field to those is harmless since none of them declare it). */
export function entriesDeps(routeDeps: EntriesToolDeps) {
  return {
    entryRepo: routeDeps.entryRepo,
    beforeWrite: routeDeps.beforeWrite,
    contentTypeRepo: routeDeps.contentTypeRepo,
    clock: routeDeps.clock,
    ids: routeDeps.idGen,
    authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }),
    outbox: toKernelOutbox(routeDeps),
  };
}

/** What an Entries tool returns to the model — see {@link toEntryToolView}. */
interface EntryToolView {
  id: string;
  type: string;
  slug: string;
  status: EntryStatus;
  title: string;
  fieldsJson: unknown;
  bodyJson: unknown | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** Projects an `EntryRecord` into the explicit model-facing shape — `workspaceId` is dropped: the
 * agent is already scoped to one workspace it did not choose and cannot change. */
function toEntryToolView(entry: EntryRecord): EntryToolView {
  return {
    id: entry.id,
    type: entry.type,
    slug: entry.slug,
    status: entry.status,
    title: entry.title,
    fieldsJson: entry.fieldsJson,
    bodyJson: entry.bodyJson,
    publishedAt: entry.publishedAt,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    version: entry.version,
  };
}

function fromEntryResult(fn: () => ReturnType<typeof createEntry>): Promise<{ entry: EntryToolView }> {
  return fromResult({ fn: fn }).then(({ entry }) => ({ entry: toEntryToolView(entry) }));
}

/** Builds the common tool handler for publishing or unpublishing an entry. */
function entryStatusHandler(
  { routeDeps, transition }: { routeDeps: EntriesToolDeps; transition: typeof publishEntry },
  _optional: Record<string, never> = {},
): ToolHandler {
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input });
    return fromEntryResult(() => transition({
      deps: entriesDeps(routeDeps),
      input: {
        actorId: ctx.principal.id, actor: { id: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND },
        workspaceId: routeDeps.workspaceId, id: requireString({ input, key: "id" }),
        expectedVersion: requireNumber({ input, key: "expectedVersion" }),
      },
    }));
  };
}

function entryVisibilityHandlers(routeDeps: EntriesToolDeps): Record<string, ToolHandler> {
  const transitions = {
    publish: entryStatusHandler({ routeDeps, transition: publishEntry }),
    unpublish: entryStatusHandler({ routeDeps, transition: unpublishEntry }),
  };
  return {
    collections_entry_publish: transitions.publish,
    collections_entry_unpublish: transitions.unpublish,
    collection_entry_set_visibility: async ctx => {
      const action = optionalOneOf({ input: requireInputRecord({ input: ctx.input }), key: "action", values: entryVisibilityActions });
      // A direct caller can bypass schema validation, and this operation has no safe default.
      if (action === undefined) throw new ToolInputError({ message: "Choose publish or unpublish for action." });
      return transitions[action](ctx);
    },
  };
}

function createEntryCreationHandler(routeDeps: EntriesToolDeps): ToolHandler {
  return async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      return withSchemaOnRejection({ toolId: "collections_entry_create", catalog: CATALOG_BY_ID, isShapeRejection: isEntriesShapeRejection, fn: () =>
        fromEntryResult(() =>
          createEntry({
            deps: entriesDeps(routeDeps),
            input: {
              actorId: ctx.principal.id,
              actor: { id: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND },
              workspaceId: routeDeps.workspaceId,
              type: requireString({ input, key: "type" }),
              slug: requireString({ input, key: "slug" }),
              title: requireString({ input, key: "title" }),
              fieldsJson: input.fieldsJson ?? { ext: { site: {} } },
              bodyJson: input.bodyJson,
            },
          }),
        ) });
    };
}

function guardEntryPublishing(registration: ToolRegistration): ToolRegistration {
  const { descriptor } = registration;
  if (descriptor.id === 'collections_entry_publish') {
    return { ...registration, descriptor: { ...descriptor, requiresConfirmation: true } };
  }
  if (descriptor.id === 'collection_entry_set_visibility') {
    return { ...registration, descriptor: { ...descriptor, confirmationFor: { inputKey: 'action', values: ['publish'] } } };
  }
  return registration;
}

export function buildEntriesRegistrations(routeDeps: EntriesToolDeps): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    collections_entry_list: async (ctx) => {
      const input = ctx.input !== undefined ? requireInputRecord({ input: ctx.input }) : {};
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "admin.collections.read" }, { entityType: "entry" });

      const items = await routeDeps.entryRepo.listByWorkspace({ workspaceId: routeDeps.workspaceId }, { type: optionalString({ input, key: "type" }) });
      return { items: items.map(toEntryToolView) };
    },

    collections_entry_create: createEntryCreationHandler(routeDeps),

    collections_entry_update: async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      return withSchemaOnRejection({ toolId: "collections_entry_update", catalog: CATALOG_BY_ID, isShapeRejection: isEntriesShapeRejection, fn: () =>
        fromEntryResult(() =>
          updateEntry({
            deps: entriesDeps(routeDeps),
            input: {
              actorId: ctx.principal.id,
              actor: { id: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND },
              workspaceId: routeDeps.workspaceId,
              id: requireString({ input, key: "id" }),
              title: typeof input.title === "string" ? input.title : undefined,
              fieldsJson: input.fieldsJson,
              expectedVersion: requireNumber({ input, key: "expectedVersion" }),
            },
          }, { signal: ctx.signal }),
        ) });
    },

    ...entryVisibilityHandlers(routeDeps),
  };

  // No `unwiredToolIds`: Entries wires its ENTIRE catalog, same tripwire discipline as Widgets/Forms.
  return buildDomainRegistrations({
    domain: "entries",
    catalogModule: "features/entries/agent-tools.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: entriesDerivedRisk,
  }).map(guardEntryPublishing);
}
